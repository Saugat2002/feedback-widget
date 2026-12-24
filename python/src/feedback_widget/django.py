"""The widget's endpoint for Django.

    # urls.py
    from feedback_widget.django import FeedbackView

    urlpatterns = [path("api/feedback", FeedbackView.as_view())]

Order: sign-in check → read the form → check → save the screenshot (default storage)
→ save → Slack. With Django's own login, the CSRF middleware applies: send the token from
the widget (`headers` = {"X-CSRFToken": …}). With `authenticate="drf"`, REST framework's
authentication classes decide, CSRF included, as in a DRF view.
"""

from __future__ import annotations

import logging
import os
import uuid
from collections.abc import Callable
from typing import Any

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.db import transaction
from django.http import HttpRequest, JsonResponse
from django.urls import NoReverseMatch, reverse
from django.views import View
from django.views.decorators.csrf import csrf_exempt

from .core import (
    FAILED,
    NOT_SET_UP,
    SIGN_IN,
    Feedback,
    FeedbackError,
    RateLimit,
    Screenshot,
    SlackOption,
    SlackTarget,
    apply_sender,
    parse_feedback,
    post_to_slack,
    rate_limit_of,
    slack_blocks,
    slack_from_env,
    slack_target,
    slack_text,
)

logger = logging.getLogger("feedback_widget")

FORM_TYPES = ("multipart/form-data", "application/x-www-form-urlencoded")


def slack_from_settings() -> SlackTarget | None:
    """settings.SLACK_BOT_TOKEN and SLACK_CHANNEL_ID, else the same names in the env."""
    token = (getattr(settings, "SLACK_BOT_TOKEN", "") or "").strip()
    channel = (getattr(settings, "SLACK_CHANNEL_ID", "") or "").strip()
    return SlackTarget(token, channel) if token and channel else slack_from_env()


def storage_screenshot(prefix: str = "feedback/", storage: Any = None):
    """A save_screenshot that keeps each screenshot in Django storage (S3 with
    django-storages) as <prefix><yyyy>/<mm>/<uuid>.<ext>, and returns its storage name."""

    def save(screenshot: Screenshot, feedback: Feedback) -> str:
        store = storage or default_storage
        when = feedback.received_at
        name = f"{prefix}{when:%Y}/{when:%m}/{uuid.uuid4().hex}.{screenshot.extension}"
        return store.save(name, ContentFile(screenshot.bytes))

    return save


class FeedbackView(View):
    """Every option can be set with `FeedbackView.as_view(option=…)` or in a subclass."""

    http_method_names = ["post", "options"]

    #: Only signed-in users may send; others get 401. Their account's name and email
    #: replace anything typed.
    require_login: bool = True
    #: Where Slack messages go: None = settings/env SLACK_BOT_TOKEN + SLACK_CHANNEL_ID,
    #: False = no Slack, or SlackTarget(token, channel) / {"token": …, "channel": …}.
    slack: SlackOption = None
    #: `check(feedback, request)`: runs before anything is stored; raise FeedbackError to refuse.
    check: Callable[[Feedback, HttpRequest], None] | None = None
    #: `save_screenshot(screenshot, feedback) -> str | None`; default: Django storage under
    #: `screenshot_prefix`. False keeps screenshots only in Slack.
    save_screenshot: Callable[[Screenshot, Feedback], str | None] | bool | None = None
    screenshot_prefix: str = "feedback/"
    #: `save(feedback, request)`: keep it, e.g. create a model row. Once it has run, a Slack
    #: failure is logged, not shown (a retry would save it twice).
    save: Callable[[Feedback, HttpRequest], Any] | None = None
    #: (max, seconds) per user or IP, in memory; None turns it off.
    rate_limit: tuple[int, float] | RateLimit | None = (5, 60)
    max_message_length: int = 5000
    max_screenshot_bytes: int = 5 * 1024 * 1024
    #: Your own Slack text / layout (callables taking the Feedback); slack_blocks=False
    #: sends plain text. Your own slack_text turns the default layout off.
    slack_text: Callable[[Feedback], str] | None = None
    slack_blocks: Callable[[Feedback], list] | bool | None = None
    #: Who is signed in. None: Django's login (`request.user`). "drf": REST framework's
    #: DEFAULT_AUTHENTICATION_CLASSES (JWT, tokens…), which also do their own CSRF
    #: checks, as in a DRF view. Or `authenticate(request) -> user or None`.
    authenticate: str | Callable[[HttpRequest], Any] | None = None
    #: Post to Slack from a background task once the transaction commits (django.tasks,
    #: Django 6+), so a slow Slack never holds the request. The task reads Slack from
    #: settings and uses the default layout; a screenshot in Django storage is attached.
    slack_in_background: bool = False
    #: `link(saved, feedback) -> url or None`: a button in Slack. By default, when `save`
    #: returns a model instance and settings.FEEDBACK_ADMIN_URL is set (the site's origin,
    #: e.g. https://api.example.com), its page in Django admin.
    link: Callable[[Any, Feedback], str | None] | None = None
    link_text: str = "Open in admin"

    @classmethod
    def as_view(cls, **initkwargs):
        # One counter per mounted view, kept across requests (an instance lives one request).
        initkwargs["rate_limit"] = rate_limit_of(initkwargs.get("rate_limit", cls.rate_limit))
        slack = initkwargs.get("slack", cls.slack)
        if initkwargs.get("slack_in_background", cls.slack_in_background) and slack not in (
            None,
            True,
        ):
            raise ImproperlyConfigured(
                "feedback_widget: slack_in_background reads Slack from settings "
                "(SLACK_BOT_TOKEN, SLACK_CHANNEL_ID); don't pass `slack` with it."
            )
        view = super().as_view(**initkwargs)
        if initkwargs.get("authenticate", cls.authenticate) is not None:
            view = csrf_exempt(view)  # the authentication decides, as in a DRF view
        return view

    def http_method_not_allowed(self, request, *args, **kwargs):
        return JsonResponse({"error": "Use POST."}, status=405)

    def post(self, request: HttpRequest, *args, **kwargs) -> JsonResponse:
        try:
            self.handle(request)
            return JsonResponse({"ok": True}, status=201)
        except FeedbackError as err:
            return JsonResponse({"error": err.message}, status=err.status)
        except Exception:
            logger.exception("[feedback-widget] couldn't pass feedback on")
            return JsonResponse({"error": FAILED}, status=502)

    def handle(self, request: HttpRequest) -> Feedback:
        user = self.get_user(request)
        signed_in = bool(user is not None and user.is_authenticated)
        if self.require_login and not signed_in:
            raise FeedbackError(SIGN_IN, 401)
        limiter = self.rate_limit
        if isinstance(limiter, RateLimit) and limiter.hit(self.client_key(request)):
            raise FeedbackError("Too many messages. Please wait a minute and try again.", 429)
        target = slack_target(self.slack, slack_from_settings)
        if not target and not self.save:
            logger.error("[feedback-widget] %s", NOT_SET_UP)
            raise FeedbackError("Feedback isn't set up on this site yet.", 503)
        if request.content_type not in FORM_TYPES:
            raise FeedbackError("Send the feedback as a form.", 400)
        if int(request.META.get("CONTENT_LENGTH") or 0) > self.max_screenshot_bytes + 64 * 1024:
            raise FeedbackError("That's too big to send.", 413)

        feedback = parse_feedback(
            request.POST,
            request.FILES,
            max_message_length=self.max_message_length,
            max_screenshot_bytes=self.max_screenshot_bytes,
        )
        if signed_in:
            apply_sender(feedback, user)
        if self.check:
            self.check(feedback, request)
        saver = self._screenshot_saver()
        if saver and feedback.screenshot:
            feedback.screenshot_url = saver(feedback.screenshot, feedback) or None
        saved = self.save(feedback, request) if self.save else None
        feedback.link = self.make_link(saved, feedback)
        feedback.link_text = self.link_text
        if target and self.slack_in_background:
            self.enqueue_slack(feedback)
        elif target:
            try:
                self.post_to_slack(feedback, target)
            except Exception:
                if not self.save:
                    raise
                logger.exception("[feedback-widget] saved, but Slack failed")
        return feedback

    def get_user(self, request: HttpRequest) -> Any:
        """The signed-in user, or None; also set as `request.user` for `save`."""
        how = self.authenticate
        if how is None:
            return getattr(request, "user", None)
        if how == "drf":
            user = _drf_user(request)
        elif callable(how):
            user = how(request)
        else:
            raise ImproperlyConfigured(f"feedback_widget: unknown authenticate={how!r}")
        if user is not None:
            request.user = user
        return user

    def make_link(self, saved: Any, feedback: Feedback) -> str | None:
        if self.link:
            return self.link(saved, feedback)
        base = (
            (
                getattr(settings, "FEEDBACK_ADMIN_URL", "")
                or os.environ.get("FEEDBACK_ADMIN_URL", "")
            )
            .strip()
            .rstrip("/")
        )
        meta = getattr(saved, "_meta", None)
        if not base or meta is None or getattr(saved, "pk", None) is None:
            return None
        try:
            path = reverse(f"admin:{meta.app_label}_{meta.model_name}_change", args=[saved.pk])
        except NoReverseMatch:
            return None  # not in admin
        return base + path

    def enqueue_slack(self, feedback: Feedback) -> None:
        """Hands Slack to the background task once the transaction commits."""
        try:
            from .django_tasks import post_feedback_to_slack
        except ImportError as err:  # django.tasks is new in Django 6.0
            raise ImproperlyConfigured(
                "feedback_widget: slack_in_background needs Django 6.0+ (django.tasks)."
            ) from err
        data = {**feedback.as_json(), "link": feedback.link, "linkText": feedback.link_text}
        # Only a screenshot in Django storage can be found again by the task.
        name = feedback.screenshot_url if self.save_screenshot in (None, True) else None
        transaction.on_commit(
            lambda: post_feedback_to_slack.enqueue(data, name),
            robust=True,  # a queue that's down is logged; the feedback is already saved
        )

    def post_to_slack(self, feedback: Feedback, target: SlackTarget) -> None:
        """Override to post in the background (e.g. a Celery task)."""
        text = (self.slack_text or slack_text)(feedback)
        layout = self.slack_blocks
        if layout is None:
            layout = False if self.slack_text else slack_blocks
        blocks = layout(feedback) if callable(layout) else bool(layout)
        post_to_slack(feedback, target.token, target.channel, text=text, blocks=blocks)

    def client_key(self, request: HttpRequest) -> str:
        user = getattr(request, "user", None)
        if user is not None and user.is_authenticated:
            return f"user:{user.pk}"
        forwarded = request.META.get("HTTP_X_FORWARDED_FOR", "").split(",")[0].strip()
        return forwarded or request.META.get("REMOTE_ADDR") or "unknown"

    def _screenshot_saver(self):
        if self.save_screenshot is False:
            return None
        if callable(self.save_screenshot):
            return self.save_screenshot
        return storage_screenshot(self.screenshot_prefix)


def _drf_user(request: HttpRequest) -> Any:
    """The user REST framework's DEFAULT_AUTHENTICATION_CLASSES find, or None. Their
    refusals (a bad token, a missing header) are answered like in a DRF view."""
    from rest_framework import exceptions
    from rest_framework.request import Request
    from rest_framework.settings import api_settings

    drf = Request(
        request, authenticators=[a() for a in api_settings.DEFAULT_AUTHENTICATION_CLASSES]
    )
    try:
        user = drf.user
    except exceptions.APIException as err:
        raise FeedbackError(str(err.detail), err.status_code) from err
    return user if user is not None and user.is_authenticated else None


def feedback_view(**options: Any):
    """`path("api/feedback", feedback_view(save=…))`: the same as FeedbackView.as_view(...)."""
    return FeedbackView.as_view(**options)
