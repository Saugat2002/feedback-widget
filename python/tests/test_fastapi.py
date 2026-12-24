import asyncio

import pytest
from fastapi import FastAPI, Header
from fastapi.testclient import TestClient

from feedback_widget.core import SlackTarget
from feedback_widget.fastapi import feedback_router

from .conftest import PNG

SLACK = SlackTarget("xoxb-test", "C123")


def current_user(authorization: str | None = Header(default=None)):
    if authorization == "Bearer tina":
        return {"id": 1, "name": "Tina Teacher", "email": "tina@school.org"}
    return None


def make_client(**options):
    app = FastAPI()
    app.include_router(feedback_router(**options))
    return TestClient(app)


TINA = {"Authorization": "Bearer tina"}


def test_needs_sign_in_when_get_user_given(fake_slack):
    slack = fake_slack()
    client = make_client(get_user=current_user, slack=SLACK)
    res = client.post("/api/feedback", data={"message": "hi"})
    assert res.status_code == 401
    assert res.json() == {"error": "Please sign in to send feedback."}
    assert slack.calls == []


def test_full_flow(fake_slack):
    slack = fake_slack()
    saved = []

    async def save_screenshot(screenshot, feedback):
        await asyncio.sleep(0)
        return f"s3://bucket/feedback/x.{screenshot.extension}"

    def save(feedback, request):  # plain function: runs in a thread
        saved.append(feedback)

    client = make_client(
        get_user=current_user, slack=SLACK, save=save, save_screenshot=save_screenshot
    )
    res = client.post(
        "/api/feedback",
        headers=TINA,
        data={"message": "Broken", "type": "Idea", "name": "Someone", "extra": '{"a":1}'},
        files={"screenshot": ("shot.png", PNG, "image/png")},
    )
    assert res.status_code == 201, res.text
    assert res.json() == {"ok": True}
    [f] = saved
    assert (f.name, f.email, f.type, f.extra) == (
        "Tina Teacher",
        "tina@school.org",
        "Idea",
        {"a": 1},
    )
    assert f.screenshot_url == "s3://bucket/feedback/x.png"
    assert slack.methods == ["files.getUploadURLExternal", "abc", "files.completeUploadExternal"]
    assert slack.calls[1]["body"] == PNG
    assert slack.calls[2]["body"]["blocks"][0]["text"]["text"].startswith(":bulb: *New idea*")


def test_slack_failure_after_save_still_succeeds(fake_slack):
    fake_slack(fail="chat.postMessage")
    saved = []
    client = make_client(slack=SLACK, save=lambda f, r: saved.append(f))
    assert client.post("/api/feedback", data={"message": "hi"}).status_code == 201
    assert len(saved) == 1


def test_slack_failure_without_save_is_502(fake_slack):
    fake_slack(fail="chat.postMessage")
    client = make_client(slack=SLACK)
    res = client.post("/api/feedback", data={"message": "hi"})
    assert res.status_code == 502


def test_bad_forms(fake_slack):
    fake_slack()
    client = make_client(slack=SLACK, rate_limit=None)
    assert client.post("/api/feedback", data={"message": ""}).json() == {
        "error": "Write a few words first."
    }
    res = client.post(
        "/api/feedback",
        data={"message": "hi"},
        files={"screenshot": ("x.gif", b"GIF89a....", "image/gif")},
    )
    assert res.status_code == 400
    res = client.post("/api/feedback", json={"message": "hi"})
    assert res.json() == {"error": "Send the feedback as a form."}
    res = client.post(
        "/api/feedback",
        data={"message": "hi"},
        files={"screenshot": ("x.png", PNG + b"\0" * 100, "image/png")},
    )
    assert res.status_code == 201  # under the default 5 MB
    small = make_client(slack=SLACK, rate_limit=None, max_screenshot_bytes=50)
    res = small.post(
        "/api/feedback",
        data={"message": "hi"},
        files={"screenshot": ("x.png", PNG + b"\0" * 100, "image/png")},
    )
    assert res.status_code == 413


def test_check_can_refuse(fake_slack):
    from feedback_widget import FeedbackError

    slack = fake_slack()

    def check(feedback, request):
        raise FeedbackError("Not today.", 403)

    client = make_client(slack=SLACK, check=check)
    res = client.post("/api/feedback", data={"message": "hi"})
    assert (res.status_code, res.json()) == (403, {"error": "Not today."})
    assert slack.calls == []


def test_nothing_set_up_is_503():
    assert make_client().post("/api/feedback", data={"message": "hi"}).status_code == 503


def test_slack_from_env(fake_slack, monkeypatch):
    monkeypatch.setenv("SLACK_BOT_TOKEN", "xoxb-env")
    monkeypatch.setenv("SLACK_CHANNEL_ID", "C7")
    slack = fake_slack()
    client = make_client(path="/feedback")
    assert client.post("/feedback", data={"message": "hi", "name": "V"}).status_code == 201
    assert slack.calls[0]["body"]["channel"] == "C7"
    assert slack.calls[0]["body"]["blocks"][1]["fields"][0]["text"] == "*From*\nV"


def test_rate_limit(fake_slack):
    fake_slack()
    client = make_client(slack=SLACK, get_user=current_user, rate_limit=(1, 60))
    codes = [
        client.post("/api/feedback", headers=TINA, data={"message": "hi"}).status_code
        for _ in range(2)
    ]
    assert codes == [201, 429]


def test_require_login_needs_get_user():
    with pytest.raises(ValueError):
        feedback_router(require_login=True)
