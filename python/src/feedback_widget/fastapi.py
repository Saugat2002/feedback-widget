"""The widget's endpoint for FastAPI (or Starlette's router).

    from feedback_widget.fastapi import feedback_router

    app.include_router(feedback_router(get_user=current_user, save=save_feedback))

Order: sign-in check → read the form → check → save the screenshot → save → Slack.
Callbacks may be plain functions (run in a thread) or `async def`.
"""

from __future__ import annotations

import inspect
import logging
from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from .core import (
    FAILED,
    NOT_SET_UP,
    SIGN_IN,
    Feedback,
    FeedbackError,
    RateLimit,
    Screenshot,
    SlackOption,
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


async def _run(fn: Callable[..., Any], *args: Any) -> Any:
    if inspect.iscoroutinefunction(fn):
        return await fn(*args)
    result = await run_in_threadpool(fn, *args)
    return await result if inspect.isawaitable(result) else result


def feedback_router(
    path: str = "/api/feedback",
    *,
    get_user: Callable[..., Any] | None = None,
    require_login: bool | None = None,
    slack: SlackOption = None,
    check: Callable[[Feedback, Request], Any] | None = None,
    save_screenshot: Callable[[Screenshot, Feedback], Any] | None = None,
    save: Callable[[Feedback, Request], Any] | None = None,
    rate_limit: tuple[int, float] | RateLimit | None = (5, 60),
    max_message_length: int = 5000,
    max_screenshot_bytes: int = 5 * 1024 * 1024,
    format_slack_text: Callable[[Feedback], str] | None = None,
    format_slack_blocks: Callable[[Feedback], list] | bool | None = None,
) -> APIRouter:
    """An APIRouter with `POST <path>`.

    - `get_user`: a FastAPI dependency returning the signed-in user (an object or dict with
      `name`/`email`) or None. Their name and email replace anything typed.
    - `require_login`: refuse senders without a user (401). Default: on when `get_user`
      is given.
    - `slack`: None = SLACK_BOT_TOKEN + SLACK_CHANNEL_ID from the env, False = no Slack, or
      SlackTarget / {"token": …, "channel": …}.
    - `check(feedback, request)`: raise FeedbackError to refuse, or fill in fields.
    - `save_screenshot(screenshot, feedback) -> str | None`: keep the image (S3, disk);
      return where it went.
    - `save(feedback, request)`: keep the feedback. Once it has run, a Slack failure is
      logged, not shown (a retry would save it twice).
    - `rate_limit`: (max, seconds) per user or IP, in memory; None turns it off.
    """
    if require_login is None:
        require_login = get_user is not None
    if require_login and get_user is None:
        raise ValueError("require_login needs get_user, to know who is signed in.")
    limiter = rate_limit_of(rate_limit)
    router = APIRouter()

    async def handle(request: Request, user: Any) -> Feedback:
        if require_login and not user:
            raise FeedbackError(SIGN_IN, 401)
        key = _client_key(request, user)
        if limiter and limiter.hit(key):
            raise FeedbackError("Too many messages. Please wait a minute and try again.", 429)
        target = slack_target(slack, slack_from_env)
        if not target and not save:
            logger.error("[feedback-widget] %s", NOT_SET_UP)
            raise FeedbackError("Feedback isn't set up on this site yet.", 503)
        content_type = request.headers.get("content-type", "")
        if not content_type.startswith(
            ("multipart/form-data", "application/x-www-form-urlencoded")
        ):
            raise FeedbackError("Send the feedback as a form.", 400)
        if int(request.headers.get("content-length") or 0) > max_screenshot_bytes + 64 * 1024:
            raise FeedbackError("That's too big to send.", 413)
        try:
            form = await request.form()
        except Exception as err:
            raise FeedbackError("Send the feedback as a form.", 400) from err
        fields = {k: v for k, v in form.items() if isinstance(v, str)}
        upload = form.get("screenshot")
        files: dict[str, bytes] = {}
        if upload is not None and not isinstance(upload, str):
            size = getattr(upload, "size", None)
            if isinstance(size, int) and size > max_screenshot_bytes:
                raise FeedbackError("The screenshot is too big.", 413)
            files["screenshot"] = await upload.read()
        feedback = parse_feedback(
            fields,
            files,
            max_message_length=max_message_length,
            max_screenshot_bytes=max_screenshot_bytes,
        )
        if user:
            apply_sender(feedback, user)
        if check:
            await _run(check, feedback, request)
        if save_screenshot and feedback.screenshot:
            feedback.screenshot_url = (
                await _run(save_screenshot, feedback.screenshot, feedback)
            ) or None
        if save:
            await _run(save, feedback, request)
        if target:
            text = (format_slack_text or slack_text)(feedback)
            layout = format_slack_blocks
            if layout is None:
                layout = False if format_slack_text else slack_blocks
            blocks = layout(feedback) if callable(layout) else bool(layout)
            try:
                await run_in_threadpool(
                    lambda: post_to_slack(
                        feedback, target.token, target.channel, text=text, blocks=blocks
                    )
                )
            except Exception:
                if not save:
                    raise
                logger.exception("[feedback-widget] saved, but Slack failed")
        return feedback

    async def reply(request: Request, user: Any) -> JSONResponse:
        try:
            await handle(request, user)
            return JSONResponse({"ok": True}, status_code=201)
        except FeedbackError as err:
            return JSONResponse({"error": err.message}, status_code=err.status)
        except Exception:
            logger.exception("[feedback-widget] couldn't pass feedback on")
            return JSONResponse({"error": FAILED}, status_code=502)

    if get_user is not None:

        async def endpoint(request: Request, user: Any = Depends(get_user)) -> JSONResponse:  # noqa: B008
            return await reply(request, user)

    else:

        async def endpoint(request: Request) -> JSONResponse:
            return await reply(request, None)

    router.add_api_route(
        path,
        endpoint,
        methods=["POST"],
        status_code=201,
        include_in_schema=True,
        name="feedback_widget",
    )
    return router


def _client_key(request: Request, user: Any) -> str:
    uid = user.get("id") if isinstance(user, dict) else getattr(user, "id", None)
    if uid is not None:
        return f"user:{uid}"
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    if forwarded:
        return forwarded
    return request.client.host if request.client else "unknown"
