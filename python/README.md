# feedback-widget (Python)

The server side of the [`@saugat2002/feedback-widget`](https://www.npmjs.com/package/@saugat2002/feedback-widget) button, for Django and FastAPI.

The widget in your frontend posts a form. This package gives you the endpoint that takes it. It checks the form, keeps the screenshot, saves the feedback, and posts it to Slack. It follows the same rules and Slack layout as the npm package's own server.

It has no required dependencies. Slack is called with the standard library.

## Install

```bash
pip install "feedback-widget[django]"    # Django
pip install "feedback-widget[fastapi]"   # FastAPI (adds python-multipart)
```

## Slack

Run this once in your project:

```bash
npx @saugat2002/feedback-widget init
```

It asks Slack for a bot token and a channel. Then it writes `SLACK_BOT_TOKEN` and `SLACK_CHANNEL_ID` to `.env`. Load them into the environment, or into Django settings with the same names. Both endpoints read them by default.

The token stays on your server. It is never sent to the browser.

## Django

```python
# urls.py
from django.urls import path
from feedback_widget.django import FeedbackView

urlpatterns = [
    path("api/feedback", FeedbackView.as_view()),
]
```

That's all you need for Slack. By default:

- Only signed-in users can send. Others get a 401 `{"error": "Please sign in to send feedback."}`, which the widget shows as is.
- The account's name and email are used. What the user typed in the form is ignored.
- Each screenshot goes to `default_storage` as `feedback/<yyyy>/<mm>/<uuid>.png`. The storage name shows in Slack as "Saved at".
- Each user or IP can send 5 messages a minute.

### CSRF

Django's CSRF middleware still checks the POST. Send the token from the widget:

```tsx
<FeedbackWidget endpoint="/api/feedback" headers={{ "X-CSRFToken": getCookie("csrftoken") }} />
```

With token auth and no cookies, wrap the view instead: `csrf_exempt(FeedbackView.as_view())`.

### Saving to your database

Pass `save`. It gets the feedback and the request.

```python
from feedback_widget import feedback_json
from feedback_widget.django import FeedbackView

from .models import Feedback


def save_feedback(feedback, request):
    Feedback.objects.create(
        user=request.user,
        message=feedback.message,
        type=feedback.type or "",
        screenshot=feedback.screenshot_url or "",  # a FileField: the storage name
        data=feedback_json(feedback),  # everything else, as JSON
    )


urlpatterns = [path("api/feedback", FeedbackView.as_view(save=save_feedback))]
```

Once `save` has run, a Slack failure is only logged. The user still sees success, so they don't send it twice.

To post to Slack later (for example from a Celery task), turn Slack off here with `slack=False`. Then call `post_to_slack` in your task.

### Screenshots in S3

Use [django-storages](https://django-storages.readthedocs.io/). The default storage becomes your bucket, and screenshots go there.

```python
# settings.py
STORAGES = {
    "default": {"BACKEND": "storages.backends.s3.S3Storage"},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
}
AWS_STORAGE_BUCKET_NAME = "my-app-uploads"
AWS_S3_REGION_NAME = "us-east-1"
AWS_DEFAULT_ACL = None  # keep the bucket private
AWS_QUERYSTRING_AUTH = True  # links you make are signed and expire
```

Keep the bucket private, and serve screenshots through a view that checks who is asking. To use another storage, pass `save_screenshot=storage_screenshot(prefix="feedback/", storage=my_storage)`. To keep screenshots only in Slack, pass `save_screenshot=False`.

### Options

Pass them to `as_view(...)`, or set them on a subclass. `feedback_view(**options)` does the same as `FeedbackView.as_view(**options)`.

| Option | Default | What it does |
| --- | --- | --- |
| `require_login` | `True` | Refuse senders who aren't signed in (401). |
| `slack` | settings, then env | `SlackTarget(token, channel)`, a dict with `token` and `channel`, or `False` for no Slack. |
| `check` | none | `check(feedback, request)` runs before anything is stored. Raise `FeedbackError("…", 403)` to refuse. |
| `save_screenshot` | Django storage | `save_screenshot(screenshot, feedback)` returns where it went. `False` keeps nothing. |
| `screenshot_prefix` | `"feedback/"` | Folder for the default storage. |
| `save` | none | `save(feedback, request)` keeps the feedback. |
| `rate_limit` | `(5, 60)` | Posts per user or IP per number of seconds, in memory. `None` turns it off. |
| `max_message_length` | `5000` | Longer messages get a 400. |
| `max_screenshot_bytes` | 5 MB | Bigger screenshots get a 413. |
| `slack_text` | `slack_text` | Your own Slack text. It also turns the default layout off. |
| `slack_blocks` | `slack_blocks` | Your own Block Kit layout, or `False` for plain text. |
| `authenticate` | Django login | `"drf"`: REST framework's `DEFAULT_AUTHENTICATION_CLASSES` (JWT, tokens), see below. Or `authenticate(request) -> user or None`. |
| `slack_in_background` | `False` | Post to Slack from a background task after the save commits (Django 6+ `django.tasks`), see below. |
| `link` | the admin page | `link(saved, feedback) -> url`: a button in Slack. By default, when `save` returns a model instance and `FEEDBACK_ADMIN_URL` is set (your API's origin, e.g. `https://api.example.com`), its Django admin page. |
| `link_text` | `"Open in admin"` | The button's text. |

### Signing in with REST framework (JWT, tokens)

If your API signs users in through Django REST framework (for example JWT cookies) rather
than Django's own login, let its authentication classes decide:

```python
path("api/feedback", FeedbackView.as_view(save=save_feedback, authenticate="drf"))
```

Their refusals answer as they would in a DRF view (a bad token is 401, a missing header your
class requires is 403), and they handle CSRF, so the widget doesn't need Django's CSRF
token. Send whatever header your classes expect with the widget's `headers`.

### Posting to Slack in the background

```python
FeedbackView.as_view(save=save_feedback, slack_in_background=True)
```

The request saves the feedback and answers at once. When the transaction commits, a
`django.tasks` task (`feedback_widget.django_tasks.post_feedback_to_slack`) posts it, on
whatever `TASKS` backend you run (Celery, a database queue…). The task:
- reads `SLACK_BOT_TOKEN` and `SLACK_CHANNEL_ID` from settings, so the token is never put in
  the queue;
- attaches the screenshot from Django storage;
- uses the default layout and the `link` button;
- logs a Slack failure without retrying (the feedback is already saved).

If there's no Slack and no `save`, the endpoint answers 503 and logs why.

## FastAPI

```python
from fastapi import FastAPI
from feedback_widget.fastapi import feedback_router

app = FastAPI()
app.include_router(feedback_router(get_user=current_user, save=save_feedback))
```

- `path` is `/api/feedback` by default.
- `get_user` is a normal FastAPI dependency. It returns the signed-in user, or `None`. The user can be an object or a dict with `name` and `email`. When you pass it, sign-in is required. Change that with `require_login=False`.
- `check`, `save_screenshot` and `save` can be plain functions or `async def`. Plain functions run in a thread.
- Slack comes from `SLACK_BOT_TOKEN` and `SLACK_CHANNEL_ID` in the environment.
- `format_slack_text` and `format_slack_blocks` change the message. The other options are the same as Django's.

There's no default screenshot storage. Here is one with boto3:

```python
import uuid
import boto3

s3 = boto3.client("s3")


def save_screenshot(screenshot, feedback):
    key = f"feedback/{feedback.received_at:%Y/%m}/{uuid.uuid4().hex}.{screenshot.extension}"
    s3.put_object(
        Bucket="my-app-uploads", Key=key, Body=screenshot.bytes, ContentType=screenshot.type
    )
    return f"s3://my-app-uploads/{key}"
```

## Cross-site

If the widget runs on another site than your API, allow it with your framework's CORS setup: `django-cors-headers`, or FastAPI's `CORSMiddleware`. Allow the `POST` method and any headers you send, such as `X-CSRFToken`.

## What you get

`feedback` is a `Feedback` with these fields:

- `message`, `type`, `name`, `email`
- `page`, `title`, `user_agent`, `viewport`
- `extra` (your app's JSON, or `None`)
- `screenshot` (`bytes`, `type`, `extension`)
- `screenshot_url`, `received_at`

`feedback_json(feedback)` gives the same keys as the npm package's `feedbackJson`, without the image bytes.

## Without a framework

`parse_feedback(fields, files)` checks a form. `post_to_slack(feedback, token, channel)` posts it. Both raise errors you can show: `FeedbackError` has a `status`, and `SlackError` says what Slack answered.

## License

MIT
