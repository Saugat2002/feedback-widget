"""Server side for the @saugat2002/feedback-widget button.

Framework-free pieces live here; endpoints are in `feedback_widget.django` and
`feedback_widget.fastapi`.
"""

from .core import (
    Feedback,
    FeedbackError,
    RateLimit,
    Screenshot,
    SlackError,
    SlackTarget,
    apply_sender,
    escape_slack,
    feedback_from_json,
    feedback_json,
    image_type,
    parse_feedback,
    post_to_slack,
    sender_text,
    slack_blocks,
    slack_from_env,
    slack_text,
)

__version__ = "0.2.0"

__all__ = [
    "Feedback",
    "FeedbackError",
    "RateLimit",
    "Screenshot",
    "SlackError",
    "SlackTarget",
    "apply_sender",
    "escape_slack",
    "feedback_from_json",
    "feedback_json",
    "image_type",
    "parse_feedback",
    "post_to_slack",
    "sender_text",
    "slack_blocks",
    "slack_from_env",
    "slack_text",
]
