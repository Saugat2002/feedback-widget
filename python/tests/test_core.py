import io
import json
from datetime import datetime, timezone

import pytest

from feedback_widget import (
    Feedback,
    FeedbackError,
    Screenshot,
    SlackError,
    apply_sender,
    escape_slack,
    feedback_json,
    image_type,
    parse_feedback,
    post_to_slack,
    slack_blocks,
    slack_from_env,
    slack_text,
)
from feedback_widget.core import RateLimit

from .conftest import PNG


def test_reads_a_full_form():
    f = parse_feedback(
        {
            "message": "  The save button does nothing  ",
            "type": "Bug",
            "name": "Tina",
            "email": "tina@school.org",
            "page": "https://app.example.com/students",
            "title": "Students",
            "userAgent": "Mozilla/5.0",
            "viewport": "1440x900",
            "extra": '{"plan": "pro", "id": 7}',
        },
        {"screenshot": PNG},
    )
    assert f.message == "The save button does nothing"
    assert (f.type, f.name, f.email) == ("Bug", "Tina", "tina@school.org")
    assert (f.page, f.title, f.user_agent, f.viewport) == (
        "https://app.example.com/students",
        "Students",
        "Mozilla/5.0",
        "1440x900",
    )
    assert f.extra == {"plan": "pro", "id": 7}
    assert f.screenshot.type == "image/png" and f.screenshot.extension == "png"
    assert f.screenshot_url is None


def test_empty_fields_are_none():
    f = parse_feedback({"message": "hi", "type": " ", "name": "", "email": ""})
    assert (f.type, f.name, f.email, f.extra, f.screenshot) == (None, None, None, None, None)


@pytest.mark.parametrize(
    "fields,status,text",
    [
        ({}, 400, "Write a few words first."),
        ({"message": "   "}, 400, "Write a few words first."),
        ({"message": "x" * 5001}, 400, "Keep it under 5000 characters."),
        ({"message": "hi", "email": "not an email"}, 400, "That email doesn't look right."),
    ],
)
def test_refuses_bad_forms(fields, status, text):
    with pytest.raises(FeedbackError) as err:
        parse_feedback(fields)
    assert (err.value.status, err.value.message) == (status, text)


def test_screenshot_checked_by_its_bytes():
    with pytest.raises(FeedbackError) as err:
        parse_feedback({"message": "hi"}, {"screenshot": b"GIF89a" + b"\0" * 20})
    assert err.value.status == 400 and "PNG, JPEG or WebP" in err.value.message
    assert image_type(b"\xff\xd8\xff\xe0") == "image/jpeg"
    assert image_type(b"RIFF\0\0\0\0WEBPVP8 ") == "image/webp"
    assert image_type(b"<svg") is None


def test_screenshot_too_big():
    big = PNG + b"\0" * 100
    with pytest.raises(FeedbackError) as err:
        parse_feedback({"message": "hi"}, {"screenshot": big}, max_screenshot_bytes=50)
    assert err.value.status == 413
    # A file object with a size is refused before it is read.
    upload = io.BytesIO(big)
    upload.size = len(big)
    with pytest.raises(FeedbackError):
        parse_feedback({"message": "hi"}, {"screenshot": upload}, max_screenshot_bytes=50)
    assert upload.tell() == 0


def test_extra_must_be_a_json_object():
    assert parse_feedback({"message": "hi", "extra": "not json"}).extra is None
    assert parse_feedback({"message": "hi", "extra": "[1, 2]"}).extra is None


def test_fields_are_clipped():
    f = parse_feedback({"message": "hi", "type": "T" * 100, "viewport": "9" * 50})
    assert len(f.type) == 40 and len(f.viewport) == 20


def test_feedback_json_matches_the_npm_keys():
    f = parse_feedback({"message": "hi", "userAgent": "UA"}, {"screenshot": PNG})
    f.received_at = datetime(2026, 12, 24, 9, 30, 1, 250000, tzinfo=timezone.utc)
    f.screenshot_url = "feedback/2026/12/a.png"
    data = feedback_json(f)
    assert data["userAgent"] == "UA"
    assert data["screenshotType"] == "image/png"
    assert data["screenshotUrl"] == "feedback/2026/12/a.png"
    assert data["receivedAt"] == "2026-12-24T09:30:01.250Z"
    assert "screenshot" not in data


def test_signed_in_user_replaces_typed_sender():
    class User:
        email = "tina@school.org"

        def get_full_name(self):
            return "Tina Teacher"

    f = Feedback(message="hi", name="Boss", email="boss@evil.test")
    apply_sender(f, User())
    assert (f.name, f.email) == ("Tina Teacher", "tina@school.org")
    apply_sender(f, {"name": "", "email": "x@y.z"})
    assert (f.name, f.email) == (None, "x@y.z")


# Slack layout ---------------------------------------------------------------------------


def make(**kw) -> Feedback:
    base = dict(
        message="It <broke> & @channel\nline two",
        type="Bug",
        name="Tina",
        email="tina@school.org",
        page="https://app.example.com/students",
        title="Students",
        user_agent="Mozilla/5.0",
        viewport="1440x900",
        extra={"plan": "pro"},
    )
    return Feedback(**{**base, **kw})


def test_escape_slack():
    assert escape_slack("<!channel> & <http://x|y>") == "&lt;!channel&gt; &amp; &lt;http://x|y&gt;"


def test_slack_text_layout():
    text = slack_text(make(screenshot_url="s3://b/k.png"))
    assert text.split("\n")[:3] == ["*New bug*", "> It &lt;broke&gt; &amp; @channel", "> line two"]
    assert "*From:* Tina (tina@school.org)" in text
    assert "*Page:* Students (https://app.example.com/students)" in text
    assert "*Screen:* 1440x900" in text
    assert '*Extra:* `{"plan":"pro"}`' in text
    assert "*Saved at:* s3://b/k.png" in text


def test_slack_blocks_layout():
    blocks = slack_blocks(make(screenshot_url="feedback/a.png"))
    assert [b["type"] for b in blocks] == ["section", "section", "context"]
    assert blocks[0]["text"]["text"].startswith(":bug: *New bug*\n> It &lt;broke&gt;")
    assert blocks[1]["fields"][0]["text"] == "*From*\nTina (tina@school.org)"
    assert blocks[1]["fields"][1]["text"] == "*Page*\nStudents\nhttps://app.example.com/students"
    small = [e["text"] for e in blocks[2]["elements"]]
    assert small == [
        "Screen 1440x900",
        "Mozilla/5.0",
        'Extra `{"plan":"pro"}`',
        "Saved at feedback/a.png",
    ]


def test_slack_blocks_minimal():
    blocks = slack_blocks(Feedback(message="hi"))
    assert blocks == [
        {
            "type": "section",
            "text": {"type": "mrkdwn", "text": ":speech_balloon: *New feedback*\n> hi"},
        }
    ]
    assert slack_blocks(Feedback(message="hi", type="Idea"))[0]["text"]["text"].startswith(
        ":bulb: *New idea*"
    )
    assert slack_text(Feedback(message="hi")) == "*New feedback*\n> hi"


def test_slack_from_env(monkeypatch):
    assert slack_from_env() is None
    monkeypatch.setenv("SLACK_BOT_TOKEN", " xoxb-1 ")
    monkeypatch.setenv("SLACK_CHANNEL_ID", "C1")
    target = slack_from_env()
    assert (target.token, target.channel) == ("xoxb-1", "C1")


# Posting --------------------------------------------------------------------------------


def test_posts_a_message_without_screenshot(fake_slack):
    slack = fake_slack()
    post_to_slack(make(), "xoxb-1", "C1")
    assert slack.methods == ["chat.postMessage"]
    call = slack.calls[0]
    assert call["headers"]["Authorization"] == "Bearer xoxb-1"
    assert call["body"]["channel"] == "C1"
    assert call["body"]["text"].startswith("*New bug*")
    assert call["body"]["blocks"][0]["type"] == "section"
    assert call["body"]["unfurl_links"] is False


def test_plain_text_when_blocks_off(fake_slack):
    slack = fake_slack()
    post_to_slack(make(), "xoxb-1", "C1", blocks=False, text="hello")
    assert "blocks" not in slack.calls[0]["body"]
    assert slack.calls[0]["body"]["text"] == "hello"


def test_uploads_the_screenshot_with_blocks(fake_slack):
    slack = fake_slack()
    f = make(screenshot=Screenshot(PNG, "image/png"))
    f.received_at = datetime(2026, 12, 24, 9, 30, 1, tzinfo=timezone.utc)
    post_to_slack(f, "xoxb-1", "C1")
    assert slack.methods == ["files.getUploadURLExternal", "abc", "files.completeUploadExternal"]
    ticket = slack.calls[0]["body"].decode()
    assert "filename=feedback-2026-12-24T09-30-01-000Z.png" in ticket
    assert f"length={len(PNG)}" in ticket
    assert slack.calls[1]["body"] == PNG
    assert slack.calls[1]["headers"]["Content-type"] == "image/png"
    done = slack.calls[2]["body"]
    assert done["files"] == [{"id": "F1", "title": "Screenshot"}]
    assert done["channel_id"] == "C1"
    assert "blocks" in done and "initial_comment" not in done


def test_falls_back_to_text_when_blocks_refused(fake_slack):
    slack = fake_slack(fail="files.completeUploadExternal", error="invalid_blocks", times=1)
    post_to_slack(make(screenshot=Screenshot(PNG, "image/png")), "xoxb-1", "C1")
    assert slack.methods[-2:] == ["files.completeUploadExternal", "files.completeUploadExternal"]
    assert slack.calls[-1]["body"]["initial_comment"].startswith("*New bug*")
    assert "blocks" not in slack.calls[-1]["body"]


def test_other_slack_errors_raise_with_a_hint(fake_slack):
    fake_slack(fail="chat.postMessage", error="not_in_channel")
    with pytest.raises(SlackError) as err:
        post_to_slack(make(), "xoxb-1", "C1")
    assert "not_in_channel" in str(err.value) and "/invite" in str(err.value)


def test_rate_limit():
    limit = RateLimit(2, 60)
    assert [limit.hit("a"), limit.hit("a"), limit.hit("a"), limit.hit("b")] == [
        False,
        False,
        True,
        False,
    ]


def test_feedback_round_trips_through_json_for_a_background_job():
    from feedback_widget.core import feedback_from_json

    f = parse_feedback(
        {"message": "hi", "type": "Bug", "page": "https://a.test/x", "extra": '{"v":1}'},
        {"screenshot": PNG},
    )
    f.screenshot_url = "feedback/2026/12/a.png"
    f.link, f.link_text = "https://api.test/admin/x/1/change/", "Open in admin"
    data = {**f.as_json(), "link": f.link, "linkText": f.link_text}
    back = feedback_from_json(json.loads(json.dumps(data)), PNG)
    assert (back.message, back.type, back.page, back.extra) == (
        "hi",
        "Bug",
        "https://a.test/x",
        {"v": 1},
    )
    assert back.screenshot is not None and back.screenshot.type == "image/png"
    assert back.received_at == f.received_at.replace(
        microsecond=f.received_at.microsecond // 1000 * 1000
    )
    assert slack_blocks(back)[-1]["elements"][0]["url"] == f.link


def test_only_plain_web_links_become_buttons():
    f = parse_feedback({"message": "hi"}, {})
    for bad in ["javascript:alert(1)", "https://a.test/|<!channel>", "ftp://x"]:
        f.link = bad
        assert "actions" not in json.dumps(slack_blocks(f))
        assert bad not in slack_text(f)
