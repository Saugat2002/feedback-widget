"""The framework-free part: read the widget's form, check it, and post it to Slack.

The same rules and Slack layout as the npm package's server
(`@saugat2002/feedback-widget/server`). Only the standard library is used.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

logger = logging.getLogger("feedback_widget")

SLACK = "https://slack.com/api"
MAX_MESSAGE_LENGTH = 5000
MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024
EMAIL = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
TYPE_EMOJI = {"bug": ":bug:", "idea": ":bulb:", "question": ":question:"}
EXTENSIONS = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}


class FeedbackError(Exception):
    """A problem to show the user, with the HTTP status to answer with."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


@dataclass
class Screenshot:
    bytes: bytes
    #: "image/png", "image/jpeg" or "image/webp", from the bytes, not the browser.
    type: str

    @property
    def extension(self) -> str:
        return EXTENSIONS[self.type]


@dataclass
class Feedback:
    message: str
    #: The chip the user picked ("Bug", "Idea", "Question", or your own types); None if none.
    type: str | None = None
    #: Typed by the user, or the signed-in account's name.
    name: str | None = None
    email: str | None = None
    page: str = ""
    title: str = ""
    user_agent: str = ""
    viewport: str = ""
    #: The widget's `extra`, parsed; None when absent or not a JSON object.
    extra: dict[str, Any] | None = None
    screenshot: Screenshot | None = None
    #: Where the screenshot was saved (a storage name, a link or an s3:// location).
    screenshot_url: str | None = None
    received_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))
    #: A link for the team, e.g. to the saved row in your admin; shown as a button in Slack.
    link: str | None = None
    link_text: str = "Open"

    def as_json(self) -> dict[str, Any]:
        """The same as `feedback_json(self)`."""
        return feedback_json(self)


@dataclass
class SlackTarget:
    #: A Slack app's bot token (xoxb-…) with chat:write and files:write.
    token: str
    #: The channel's ID (C…); the app must be in the channel.
    channel: str


def image_type(head: bytes) -> str | None:
    """PNG, JPEG or WebP from the first bytes; None for anything else."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return None


def _read_file(value: Any, max_bytes: int) -> bytes | None:
    """Bytes from bytes, or from an uploaded file (anything with .read())."""
    if value is None or isinstance(value, str):
        return None
    if isinstance(value, (bytes, bytearray)):
        data = bytes(value)
    else:
        size = getattr(value, "size", None)
        if isinstance(size, int) and size > max_bytes:
            raise FeedbackError("The screenshot is too big.", 413)
        data = value.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise FeedbackError("The screenshot is too big.", 413)
    return data or None


def parse_feedback(
    fields: Mapping[str, Any],
    files: Mapping[str, Any] | None = None,
    *,
    max_message_length: int = MAX_MESSAGE_LENGTH,
    max_screenshot_bytes: int = MAX_SCREENSHOT_BYTES,
) -> Feedback:
    """The widget's form, checked. Raises FeedbackError (400/413) for a bad one.

    `fields` maps names to text (a dict, Django's request.POST, Starlette's form);
    `files` maps "screenshot" to bytes or an uploaded file."""

    def text(name: str, limit: int) -> str:
        value = fields.get(name)
        return value.strip()[:limit] if isinstance(value, str) else ""

    raw = fields.get("message")
    message = raw.strip() if isinstance(raw, str) else ""
    if not message:
        raise FeedbackError("Write a few words first.", 400)
    if len(message) > max_message_length:
        raise FeedbackError(f"Keep it under {max_message_length} characters.", 400)
    email = text("email", 254)
    if email and not EMAIL.match(email):
        raise FeedbackError("That email doesn't look right.", 400)

    screenshot = None
    data = _read_file((files or {}).get("screenshot"), max_screenshot_bytes)
    if data:
        kind = image_type(data[:12])  # what the bytes are, not what the browser says
        if not kind:
            raise FeedbackError("The screenshot must be a PNG, JPEG or WebP image.", 400)
        screenshot = Screenshot(bytes=data, type=kind)

    extra = None
    extra_text = text("extra", 10_000)
    if extra_text:
        try:
            parsed = json.loads(extra_text)
        except ValueError:
            parsed = None  # not JSON: left out
        if isinstance(parsed, dict):
            extra = parsed

    return Feedback(
        message=message,
        type=text("type", 40) or None,
        name=text("name", 100) or None,
        email=email or None,
        page=text("page", 2000),
        title=text("title", 300),
        user_agent=text("userAgent", 500),
        viewport=text("viewport", 20),
        extra=extra,
        screenshot=screenshot,
    )


def feedback_json(f: Feedback) -> dict[str, Any]:
    """The feedback as plain JSON for a database or an API: everything but the
    screenshot's bytes (its type and `screenshotUrl` are kept). The same keys as the
    npm package's `feedbackJson`."""
    return {
        "message": f.message,
        "type": f.type,
        "name": f.name,
        "email": f.email,
        "page": f.page,
        "title": f.title,
        "userAgent": f.user_agent,
        "viewport": f.viewport,
        "extra": f.extra,
        "screenshotUrl": f.screenshot_url,
        "screenshotType": f.screenshot.type if f.screenshot else None,
        "receivedAt": _iso(f.received_at),
    }


def feedback_from_json(data: Mapping[str, Any], screenshot: bytes | None = None) -> Feedback:
    """Back from `feedback_json` (plus `link`/`linkText`), e.g. in a background job.
    Pass the screenshot's bytes to attach it again; its type comes from the bytes."""
    shot = None
    if screenshot:
        kind = image_type(screenshot[:16])
        shot = Screenshot(screenshot, kind) if kind else None
    received = data.get("receivedAt")
    return Feedback(
        message=data.get("message") or "",
        type=data.get("type"),
        name=data.get("name"),
        email=data.get("email"),
        page=data.get("page") or "",
        title=data.get("title") or "",
        user_agent=data.get("userAgent") or "",
        viewport=data.get("viewport") or "",
        extra=data.get("extra"),
        screenshot=shot,
        screenshot_url=data.get("screenshotUrl"),
        received_at=(
            datetime.fromisoformat(received.replace("Z", "+00:00"))
            if received
            else datetime.now(timezone.utc)
        ),
        link=data.get("link"),
        link_text=data.get("linkText") or "Open",
    )


def _safe_link(url: str | None) -> str | None:
    """Only plain http(s) links, so a link can't break out of Slack's <url|text> syntax."""
    if url and re.fullmatch(r"https?://[^\s<>|]+", url):
        return url
    return None


def _iso(when: datetime) -> str:
    when = when.astimezone(timezone.utc)
    return when.strftime("%Y-%m-%dT%H:%M:%S.") + f"{when.microsecond // 1000:03d}Z"


def apply_sender(f: Feedback, user: Any) -> None:
    """Name and email from the signed-in account, in place of anything typed (a visitor
    could type someone else's). `user` is a Django user, an object with `name`/`email`
    attributes, or a dict with those keys."""
    if isinstance(user, Mapping):
        name = user.get("name") or user.get("full_name")
        email = user.get("email")
    else:
        full = getattr(user, "get_full_name", None)
        name = (
            full()
            if callable(full)
            else getattr(user, "name", None) or getattr(user, "full_name", None)
        )
        email = getattr(user, "email", None)
    f.name = (str(name).strip()[:100] or None) if name else None
    f.email = (str(email).strip()[:254] or None) if email else None


# Slack ----------------------------------------------------------------------------------


def escape_slack(text: str) -> str:
    """Text safe to put in a Slack message: no @channel pings, links or formatting
    tricks from what a visitor typed."""
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _json(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def _quote(text: str) -> str:
    return "\n".join(f"> {line}" for line in escape_slack(text).split("\n"))


def sender_text(f: Feedback) -> str | None:
    """'Tina Teacher (tina@school.org)', the name or the email alone, or None."""
    if f.name and f.email:
        return f"{f.name} ({f.email})"
    return f.name or f.email


def slack_text(f: Feedback) -> str:
    """The plain text: Slack's notification, and the message where blocks aren't shown."""
    who = sender_text(f)
    kind = escape_slack(f.type.lower()) if f.type else "feedback"
    lines = [
        f"*New {kind}*",
        _quote(f.message),
        who and f"*From:* {escape_slack(who)}",
        f.page and f"*Page:* {escape_slack(f.title or f.page)} ({escape_slack(f.page)})",
        f.viewport and f"*Screen:* {escape_slack(f.viewport)}",
        f.user_agent and f"*Browser:* {escape_slack(f.user_agent)}",
        f.extra and f"*Extra:* `{escape_slack(_json(f.extra))}`",
        f.screenshot_url and f"*Saved at:* {escape_slack(f.screenshot_url)}",
        _safe_link(f.link) and f"<{f.link}|{escape_slack(f.link_text)}>",
    ]
    return "\n".join(line for line in lines if line)


def slack_blocks(f: Feedback) -> list[dict[str, Any]]:
    """The Slack layout: a heading with the type, the message, who and where, then the
    details in small print. Everything the visitor typed is escaped."""
    emoji = (f.type and TYPE_EMOJI.get(f.type.lower())) or ":speech_balloon:"
    heading = f"New {escape_slack(f.type.lower())}" if f.type else "New feedback"
    who = sender_text(f)
    fields = []
    if who:
        fields.append({"type": "mrkdwn", "text": f"*From*\n{escape_slack(_clip(who, 400))}"})
    if f.page:
        title = escape_slack(_clip(f.title or f.page, 200))
        fields.append(
            {"type": "mrkdwn", "text": f"*Page*\n{title}\n{escape_slack(_clip(f.page, 500))}"}
        )
    small = [
        f.viewport and f"Screen {escape_slack(f.viewport)}",
        f.user_agent and escape_slack(_clip(f.user_agent, 300)),
        f.extra and f"Extra `{escape_slack(_clip(_json(f.extra), 1000))}`",
        f.screenshot_url and f"Saved at {escape_slack(f.screenshot_url)}",
    ]
    blocks: list[dict[str, Any]] = [
        {
            "type": "section",
            "text": {
                "type": "mrkdwn",
                "text": f"{emoji} *{heading}*\n{_quote(_clip(f.message, 2800))}",
            },
        }
    ]
    if fields:
        blocks.append({"type": "section", "fields": fields})
    if any(small):
        blocks.append(
            {"type": "context", "elements": [{"type": "mrkdwn", "text": t} for t in small if t]}
        )
    if _safe_link(f.link):
        button = {"type": "plain_text", "text": _clip(f.link_text, 75)}
        blocks.append(
            {"type": "actions", "elements": [{"type": "button", "text": button, "url": f.link}]}
        )
    return blocks


def slack_from_env() -> SlackTarget | None:
    """SLACK_BOT_TOKEN and SLACK_CHANNEL_ID, when both are set (what
    `npx @saugat2002/feedback-widget init` writes)."""
    token = os.environ.get("SLACK_BOT_TOKEN", "").strip()
    channel = os.environ.get("SLACK_CHANNEL_ID", "").strip()
    return SlackTarget(token, channel) if token and channel else None


class SlackError(RuntimeError):
    pass


def _post(url: str, body: bytes, headers: dict[str, str], timeout: float) -> tuple[int, bytes]:
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as res:  # noqa: S310 (https only)
            return res.status, res.read()
    except urllib.error.HTTPError as err:
        return err.code, err.read()


def post_to_slack(
    f: Feedback,
    token: str,
    channel: str,
    *,
    text: str | None = None,
    blocks: bool | list[dict[str, Any]] = True,
    timeout: float = 20,
) -> None:
    """Post the feedback, with the screenshot uploaded to the channel when there is one
    (files.getUploadURLExternal → upload → files.completeUploadExternal).

    `text` is the notification (default `slack_text`); `blocks` is True for the default
    layout, your own list, or False for plain text. Raises SlackError on failure."""
    text = text if text is not None else slack_text(f)
    layout = slack_blocks(f) if blocks is True else (blocks or None)
    auth = {"Authorization": f"Bearer {token}"}

    def call(method: str, body: bytes, content_type: str) -> dict[str, Any]:
        status, raw = _post(
            f"{SLACK}/{method}", body, {**auth, "Content-Type": content_type}, timeout
        )
        try:
            data = json.loads(raw or b"{}")
        except ValueError:
            data = {}
        if not data.get("ok"):
            error = data.get("error") or status
            hint = (
                " (the bot isn't in that channel: for a private channel, type "
                "/invite @<bot name> in it)"
                if error in ("channel_not_found", "not_in_channel")
                else ""
            )
            raise SlackError(f"Slack {method}: {error}{hint}")
        return data

    def as_json(body: dict[str, Any]) -> bytes:
        return json.dumps(body).encode()

    json_type = "application/json; charset=utf-8"
    if not f.screenshot:
        message: dict[str, Any] = {
            "channel": channel,
            "text": text,
            "unfurl_links": False,
            "unfurl_media": False,
        }
        if layout:
            message["blocks"] = layout
        call("chat.postMessage", as_json(message), json_type)
        return

    stamp = _iso(f.received_at).replace(":", "-").replace(".", "-")
    filename = f"feedback-{stamp}.{f.screenshot.extension}"
    form = urllib.parse.urlencode({"filename": filename, "length": len(f.screenshot.bytes)})
    ticket = call("files.getUploadURLExternal", form.encode(), "application/x-www-form-urlencoded")
    status, _ = _post(
        str(ticket["upload_url"]), f.screenshot.bytes, {"Content-Type": f.screenshot.type}, 60
    )
    if not 200 <= status < 300:
        raise SlackError(f"Slack upload: {status}")
    share = {"files": [{"id": ticket["file_id"], "title": "Screenshot"}], "channel_id": channel}
    if layout:
        try:
            # Blocks with the file; Slack uses them instead of a plain comment.
            call("files.completeUploadExternal", as_json({**share, "blocks": layout}), json_type)
            return
        except SlackError as err:
            if "invalid_blocks" not in str(err) and "invalid_arguments" not in str(err):
                raise
            # Refused layout: fall back to the plain text, still with the screenshot.
    call("files.completeUploadExternal", as_json({**share, "initial_comment": text}), json_type)


# Shared by the Django and FastAPI endpoints ---------------------------------------------


class RateLimit:
    """At most `max` posts per `window` seconds per client, in this process's memory.
    With several workers each keeps its own count: use your own limiter for a hard cap."""

    def __init__(self, max: int = 5, window: float = 60):
        self.max = max
        self.window = window
        self._hits: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def hit(self, key: str) -> bool:
        """Count a post; True when the client is over the limit."""
        now = time.monotonic()
        with self._lock:
            recent = [t for t in self._hits.get(key, []) if now - t < self.window]
            over = len(recent) >= self.max
            if not over:
                recent.append(now)
            self._hits[key] = recent
            if len(self._hits) > 10_000:
                # A long-running server: forget clients whose window has passed.
                for k in [
                    k for k, ts in self._hits.items() if all(now - t >= self.window for t in ts)
                ]:
                    del self._hits[k]
            return over


def rate_limit_of(value: Any) -> RateLimit | None:
    """None/False → off; a RateLimit as is; (max, seconds) → a new one."""
    if not value:
        return None
    if isinstance(value, RateLimit):
        return value
    max_, window = value
    return RateLimit(max_, window)


SlackOption = SlackTarget | Mapping[str, str] | bool | None


def slack_target(
    value: SlackOption, default: Callable[[], SlackTarget | None]
) -> SlackTarget | None:
    """None → the default (settings or env); False → off; a dict → a SlackTarget."""
    if value is None or value is True:
        return default()
    if value is False:
        return None
    if isinstance(value, SlackTarget):
        return value
    return SlackTarget(value["token"], value["channel"])


NOT_SET_UP = (
    "Feedback isn't set up: set SLACK_BOT_TOKEN and SLACK_CHANNEL_ID "
    "(run `npx @saugat2002/feedback-widget init`), or pass `slack` or `save`."
)
SIGN_IN = "Please sign in to send feedback."
FAILED = "Couldn't send your feedback. Please try again later."
