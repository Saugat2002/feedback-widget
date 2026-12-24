import os

import pytest
from django.conf import settings
from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client

from . import django_urls
from .conftest import PNG

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def reset():
    django_urls.SAVED.clear()


@pytest.fixture
def user():
    return User.objects.create_user(
        "tina", email="tina@school.org", password="pw", first_name="Tina", last_name="Teacher"
    )


@pytest.fixture
def client(user):
    c = Client()
    c.force_login(user)
    return c


def shot():
    return SimpleUploadedFile("shot.png", PNG, content_type="image/png")


def test_needs_sign_in(fake_slack):
    slack = fake_slack()
    res = Client().post("/saved", {"message": "hi"})
    assert res.status_code == 401
    assert res.json() == {"error": "Please sign in to send feedback."}
    assert slack.calls == [] and django_urls.SAVED == []


def test_saves_screenshot_then_saves_then_slack(client, fake_slack):
    slack = fake_slack()
    res = client.post(
        "/saved",
        {
            "message": "Broken",
            "type": "Bug",
            "name": "Someone else",
            "email": "boss@evil.test",
            "page": "http://testserver/students",
            "screenshot": shot(),
        },
    )
    assert res.status_code == 201, res.content
    assert res.json() == {"ok": True}
    [(feedback, username)] = django_urls.SAVED
    assert username == "tina"
    # The account, not what was typed.
    assert (feedback.name, feedback.email) == ("Tina Teacher", "tina@school.org")
    name = feedback.screenshot_url
    assert name.startswith(f"feedback/{feedback.received_at:%Y}/{feedback.received_at:%m}/")
    assert name.endswith(".png")
    with open(os.path.join(settings.MEDIA_ROOT, name), "rb") as fh:
        assert fh.read() == PNG
    assert slack.methods == ["files.getUploadURLExternal", "abc", "files.completeUploadExternal"]
    context = slack.calls[2]["body"]["blocks"][-1]["elements"]
    assert context[-1]["text"] == f"Saved at {name}"


def test_slack_failure_after_save_still_succeeds(client, fake_slack):
    fake_slack(fail="chat.postMessage", error="not_in_channel")
    res = client.post("/saved", {"message": "hi"})
    assert res.status_code == 201
    assert len(django_urls.SAVED) == 1


def test_slack_failure_without_save_is_shown(client, fake_slack):
    fake_slack(fail="chat.postMessage", error="not_in_channel")
    res = client.post("/slack-only", {"message": "hi"})
    assert res.status_code == 502
    assert res.json() == {"error": "Couldn't send your feedback. Please try again later."}


def test_nothing_set_up_is_503(client):
    res = client.post("/nothing", {"message": "hi"})
    assert res.status_code == 503


def test_bad_form_is_400(client, fake_slack):
    slack = fake_slack()
    res = client.post("/saved", {"message": " "})
    assert res.status_code == 400 and res.json() == {"error": "Write a few words first."}
    res = client.post(
        "/saved", {"message": "hi", "screenshot": SimpleUploadedFile("x.png", b"GIF89a...")}
    )
    assert res.status_code == 400 and "PNG" in res.json()["error"]
    res = client.post("/saved", data='{"message": "hi"}', content_type="application/json")
    assert res.json() == {"error": "Send the feedback as a form."}
    assert slack.calls == [] and django_urls.SAVED == []


def test_get_is_405(client):
    res = client.get("/saved")
    assert res.status_code == 405 and res.json() == {"error": "Use POST."}


def test_open_endpoint_keeps_typed_sender(fake_slack):
    slack = fake_slack()
    res = Client().post("/open", {"message": "hi", "name": "Visitor", "email": "v@x.io"})
    assert res.status_code == 201
    assert slack.calls[0]["body"]["blocks"][1]["fields"][0]["text"] == "*From*\nVisitor (v@x.io)"


def test_rate_limit_per_user(client):
    codes = [client.post("/limited", {"message": "hi"}).status_code for _ in range(3)]
    assert codes == [201, 201, 429]


def test_slack_from_settings(client, fake_slack, settings):
    settings.SLACK_BOT_TOKEN = "xoxb-settings"
    settings.SLACK_CHANNEL_ID = "C9"
    slack = fake_slack()
    assert client.post("/from-settings", {"message": "hi"}).status_code == 201
    assert slack.calls[0]["headers"]["Authorization"] == "Bearer xoxb-settings"
    assert slack.calls[0]["body"]["channel"] == "C9"


def test_csrf_still_enforced(user, fake_slack):
    fake_slack()
    c = Client(enforce_csrf_checks=True)
    c.force_login(user)
    assert c.post("/saved", {"message": "hi"}).status_code == 403
    c.get("/saved")  # no token cookie from a 405; make one directly
    from django.middleware.csrf import _get_new_csrf_string

    token = _get_new_csrf_string()
    c.cookies["csrftoken"] = token
    res = c.post("/saved", {"message": "hi"}, headers={"X-CSRFToken": token})
    assert res.status_code == 201
