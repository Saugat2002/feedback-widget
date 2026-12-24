"""The background task behind `FeedbackView(slack_in_background=True)` (django.tasks,
Django 6+). Your TASKS backend runs it, e.g. on Celery or a database queue."""

from __future__ import annotations

import logging
from typing import Any

from django.core.files.storage import default_storage
from django.tasks import task

from .core import feedback_from_json, post_to_slack, slack_blocks, slack_text

logger = logging.getLogger("feedback_widget")


@task()
def post_feedback_to_slack(data: dict[str, Any], screenshot_name: str | None = None) -> None:
    """Posts one saved feedback to Slack. Failures are logged, not retried: the feedback
    is already saved, and a second post would show up twice."""
    from .django import slack_from_settings

    target = slack_from_settings()
    if target is None:
        logger.warning("[feedback-widget] Slack isn't set up; not posting the feedback.")
        return
    image = None
    if screenshot_name:
        try:
            with default_storage.open(screenshot_name, "rb") as fh:
                image = fh.read()
        except Exception:
            logger.exception("[feedback-widget] couldn't read the screenshot %s", screenshot_name)
    feedback = feedback_from_json(data, image)
    try:
        post_to_slack(
            feedback,
            target.token,
            target.channel,
            text=slack_text(feedback),
            blocks=slack_blocks(feedback),
        )
    except Exception:
        logger.exception("[feedback-widget] Slack failed for a saved feedback")
