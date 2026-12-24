"""The widget's endpoint for Django.

    # urls.py
    from feedback_widget.django import FeedbackView

    urlpatterns = [path("api/feedback", FeedbackView.as_view())]

Order: sign-in check → read the form → check → save the screenshot (default storage)
→ save → Slack. Django's CSRF middleware still applies: send the token from the widget
(`headers` = {"X-CSRFToken": …}) or wrap the view in `csrf_exempt` for token auth.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Callable
from typing import Any

from django.conf import settings
from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.http import HttpRequest, JsonResponse
from django.views import View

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

    @classmethod
    def as_view(cls, **initkwargs):
        # One counter per mounted view, kept across requests (an instance lives one request).
        initkwargs["rate_limit"] = rate_limit_of(initkwargs.get("rate_limit", cls.rate_limit))
        return super().as_view(**initkwargs)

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
        user = getattr(request, "user", None)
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
        if self.save:
            self.save(feedback, request)
        if target:
            try:
                self.post_to_slack(feedback, target)
            except Exception:
                if not self.save:
                    raise
                logger.exception("[feedback-widget] saved, but Slack failed")
        return feedback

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


def feedback_view(**options: Any):
    """`path("api/feedback", feedback_view(save=…))`: the same as FeedbackView.as_view(...)."""
    return FeedbackView.as_view(**options)
