import json
import urllib.request

import pytest

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


class FakeSlack:
    """Stands in for urllib.request.urlopen: records each call and answers like Slack."""

    def __init__(self, fail=None, error="channel_not_found", times=None):
        self.calls = []
        self.fail = fail  # the Slack method that fails
        self.error = error
        self.times = times  # how many of its calls fail (None = all)

    def __call__(self, request: urllib.request.Request, timeout=None):
        url = request.full_url
        method = url.rsplit("/", 1)[-1]
        body = request.data
        content_type = request.get_header("Content-type")
        if content_type and content_type.startswith("application/json"):
            body = json.loads(body)
        self.calls.append(
            {"method": method, "url": url, "body": body, "headers": dict(request.header_items())}
        )
        if url.startswith("https://files.slack.com/"):
            return _Res(200, b"OK")
        if method == self.fail and (self.times is None or self.times > 0):
            if self.times is not None:
                self.times -= 1
            return _Res(200, json.dumps({"ok": False, "error": self.error}).encode())
        if method == "files.getUploadURLExternal":
            data = {
                "ok": True,
                "upload_url": "https://files.slack.com/upload/v1/abc",
                "file_id": "F1",
            }
        else:
            data = {"ok": True}
        return _Res(200, json.dumps(data).encode())

    @property
    def methods(self):
        return [c["method"] for c in self.calls]


class _Res:
    def __init__(self, status, body):
        self.status = status
        self._body = body

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


@pytest.fixture
def fake_slack(monkeypatch):
    def install(**kwargs):
        fake = FakeSlack(**kwargs)
        monkeypatch.setattr("feedback_widget.core.urllib.request.urlopen", fake)
        return fake

    return install


@pytest.fixture(autouse=True)
def no_slack_env(monkeypatch):
    monkeypatch.delenv("SLACK_BOT_TOKEN", raising=False)
    monkeypatch.delenv("SLACK_CHANNEL_ID", raising=False)
