from django.contrib import admin
from django.urls import path

from feedback_widget.core import SlackTarget
from feedback_widget.django import FeedbackView, feedback_view

SAVED = []
SLACK = SlackTarget("xoxb-test", "C123")


def save(feedback, request):
    SAVED.append((feedback, request.user.username))


def save_note(feedback, request):
    from .testapp.models import Note

    SAVED.append((feedback, request.user.username))
    return Note.objects.create(
        message=feedback.message,
        screenshot=feedback.screenshot_url or "",
        username=request.user.username,
    )


urlpatterns = [
    path("slack-only", FeedbackView.as_view(slack=SLACK, rate_limit=None)),
    path("saved", feedback_view(slack=SLACK, save=save, rate_limit=None)),
    path("nothing", FeedbackView.as_view(slack=False)),
    path("open", FeedbackView.as_view(require_login=False, slack=SLACK, rate_limit=None)),
    path("limited", FeedbackView.as_view(save=save, slack=False, rate_limit=(2, 60))),
    path("from-settings", FeedbackView.as_view(save=save, rate_limit=None)),
    path(
        "drf",
        FeedbackView.as_view(authenticate="drf", save=save_note, slack=SLACK, rate_limit=None),
    ),
    path(
        "background",
        FeedbackView.as_view(save=save_note, slack_in_background=True, rate_limit=None),
    ),
    path("admin/", admin.site.urls),
]
