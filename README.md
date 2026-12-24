# @saugat2002/feedback-widget

A feedback button for any website. Visitors write a note, add a screenshot of the page,
**snip** it to the part that matters and **draw** on it (pen, box, arrow, highlight), and
it arrives in your **Slack** channel, your **S3** bucket, your **database**, or your own
backend.

- Works on any site: a `<feedback-widget>` web component, a one-line `<script>` tag, or React.
- The screenshot is drawn from the page itself, so there is no screen-share prompt.
- The widget's styles live in a shadow root, so it never clashes with your CSS.
- Private data (names, emails) can be blurred in screenshots automatically.
- Two ways to receive feedback:
  - **this package's server handler** (Next.js, Express, Hono, Bun, Deno, Workers): Slack
    in one command, plus optional S3 and Postgres;
  - **your own backend** in any language: point the widget at your endpoint, and your
    backend stores it and posts to Slack itself.

## Quick start (Next.js)

```sh
npm install @saugat2002/feedback-widget
npx @saugat2002/feedback-widget init
```

`init` opens **Add to Slack** in your browser. Pick the channel and press **Allow**, and it
does the rest:
- the bot joins the channel;
- `SLACK_BOT_TOKEN` and `SLACK_CHANNEL_ID` go into `.env.local`, which is kept out of git;
- it asks whether to keep screenshots in your S3 bucket, and, when the project uses
  Postgres, MySQL or MongoDB, whether to save each feedback there too;
- it adds `app/api/feedback/route.ts` with what you chose, and tells you which settings
  and packages are still missing.

Not on Next.js? `init` sees Express, Fastify, Koa, NestJS or Hono in your `package.json`,
writes `feedback.ts` (or `.js`) and prints the one line to add to your server.

Then put the widget in your layout:

```tsx
import { FeedbackWidget } from "@saugat2002/feedback-widget/react";

<FeedbackWidget />;
```

That's it. Feedback, with the screenshot, now lands in your channel.

**Private channel?** A bot can't add itself to a private channel. `init` tells you when this
happens: open the channel in Slack and send `/invite @Feedback` once.

## How it fits together

```
browser: <feedback-widget>  --POST (form + PNG)-->  your server  -->  Slack / S3 / database
```

The widget never talks to Slack, S3 or a database. It sends the note and the screenshot,
as a file, to one endpoint. Your server stores it and posts it on, with keys that stay
private: anything in the browser can be read by every visitor.

That server can be this package's handler (below) or [your own backend](#your-own-backend-any-language).

## Other Node servers

`init` writes this file for you. By hand, it's one line per framework:

```ts
import {
  createFeedbackHandler,
  fastifyFeedback,
  toKoaMiddleware,
  toNodeHandler,
} from "@saugat2002/feedback-widget/server";

const handler = createFeedbackHandler(); // options: see "Server options"

// Express (also node:http): mount it before any body parser that reads multipart
app.post("/api/feedback", toNodeHandler(handler));

// Fastify: a plugin with the route; its multipart parser stays inside the plugin
app.register(fastifyFeedback(handler)); // or fastifyFeedback(handler, "/feedback")

// Koa
router.post("/api/feedback", toKoaMiddleware(handler));

// Hono, Bun, Deno, Cloudflare Workers: it takes a Request and returns a Response
app.post("/api/feedback", (c) => handler(c.req.raw));
```

**NestJS** (Express adapter), in a controller:

```ts
const feedback = toNodeHandler(createFeedbackHandler());

@Post("api/feedback")
send(@Req() req: Request, @Res() res: Response) {
  return feedback(req, res);
}
```

Load your `.env` in the server (`node --env-file=.env`, or `dotenv`).

By default it reads `SLACK_BOT_TOKEN` and `SLACK_CHANNEL_ID`. You can also pass them yourself:
`createFeedbackHandler({ slack: { token, channel } })`.

## Your own backend (any language)

The widget doesn't need this package's server. Point it at any endpoint, such as Django,
Rails, Laravel, Go or FastAPI. Your backend then saves the feedback (and the screenshot,
for example in S3) wherever you like, and posts it to Slack if you want:

```tsx
<FeedbackWidget
  endpoint="https://api.example.com/feedback" // or "/api/feedback" behind your proxy
  credentials="include" // send your sign-in cookies to another domain
  headers={{ "X-Requested-With": "XMLHttpRequest" }} // whatever your API expects
/>
```

The widget sends `POST <endpoint>` as `multipart/form-data`:

| Field | Always | What it is |
| --- | --- | --- |
| `message` | yes | what the user wrote |
| `type` | no | the chip they picked (`Bug`, `Idea`, `Question`, or your own `types`) |
| `name` | no | only with `askName`; typed by the user |
| `page` | yes | the page's address, without the query or hash |
| `title` | yes | the page's title |
| `userAgent` | yes | the browser |
| `viewport` | yes | the window size, e.g. `1280x800` |
| `email` | no | only with `askEmail`; typed by the user, so don't trust it for identity |
| `extra` | no | your `extra` option, as a JSON string |
| `screenshot` | no | the snipped, marked-up image (PNG); check its bytes, not its name |

**Success:** any 2xx answer. The widget closes and says thanks.

**Failure:** any other status. The widget shows a message from the JSON body: `error`,
`detail`, `message`, or the first `{ field: ["…"] }` message (Django REST framework's
shape). A 401 or 403 that only says "not signed in" becomes "Please sign in to send
feedback." A 429 becomes "Too many messages…".

**Sending it your own way (`onSubmit`):** if your app already has an API client (one that
refreshes an expired sign-in, adds a tenant header or a base URL), hand the form to it
instead of the widget's own POST. The widget builds the same `FormData` (the fields above)
and calls your function; `endpoint`, `headers` and `credentials` are then not used:

```tsx
<FeedbackWidget onSubmit={(form) => api("/api/feedback", { method: "POST", body: form })} />
```

Resolve when it was sent: the widget closes and says thanks. Throw to fail: the form stays
open with what the user typed, and shows your error's message. An error with a numeric
`status` (most API clients' errors) is read like a server answer, so a 401 says "Please sign
in to send feedback." `onSent` and `onError` (`feedback-sent`, `feedback-error`) fire as
usual, with your own error in `onError`. On a plain page, use `data-manual` and
`FeedbackWidget.mount({ onSubmit })`.

**Another domain:** with `credentials: "include"`, your API must answer CORS with
`Access-Control-Allow-Origin: <your site>` (not `*`) and
`Access-Control-Allow-Credentials: true`.

**Who sent it:** take the sender from your own sign-in (session, token), not from the
`name` and `email` fields, which anyone can type.

**Python (Django, FastAPI):** the [`feedback-widget` package on PyPI](python/README.md)
does all of this for you (`pip install "feedback-widget[django]"`, then
`path("api/feedback", FeedbackView.as_view())`). The example below shows the steps by hand.

**Example: Django** with [django-storages](https://django-storages.readthedocs.io/), so
uploads go to your S3 bucket:

```python
# views.py
import uuid
from django.core.files.storage import default_storage
from django.http import JsonResponse
from django.views.decorators.http import require_POST

PNG = b"\x89PNG\r\n\x1a\n"

@require_POST
def feedback(request):
    if not request.user.is_authenticated:
        return JsonResponse({"error": "Please sign in to send feedback."}, status=401)
    message = request.POST.get("message", "").strip()
    if not message:
        return JsonResponse({"error": "Write a few words first."}, status=400)
    key = ""
    if shot := request.FILES.get("screenshot"):
        if shot.size > 5 * 1024 * 1024 or shot.read(8) != PNG:  # the bytes, not the name
            return JsonResponse({"error": "The screenshot must be a PNG under 5 MB."}, status=400)
        shot.seek(0)
        key = default_storage.save(f"feedback/{uuid.uuid4().hex}.png", shot)  # private S3
    Feedback.objects.create(  # your model, with a FileField for the screenshot
        user=request.user,
        message=message,
        type=request.POST.get("type", "")[:40],
        page=request.POST.get("page", "")[:500],
        screenshot=key,
    )
    # Post to Slack from a background job here if you like (see "Setting up Slack by hand").
    return JsonResponse({"ok": True}, status=201)
```

With Django's session sign-in, send the CSRF token with the widget:
`headers={{ "X-CSRFToken": csrftoken }}`. Keep the bucket private, and open screenshots
through a view that checks staff access and redirects to a short-lived signed URL.

Any other backend follows the same steps:
1. check who is signed in;
2. read the form;
3. check the screenshot's first bytes;
4. save it under a random name in private storage;
5. save the row;
6. answer 2xx.

## Setting up Slack by hand (no `init`)

1. At https://api.slack.com/apps choose **Create New App**, then **From an app manifest**,
   and paste `slack-app-manifest.json`. You can remove the `redirect_urls` line.
2. **Install to Workspace**, then copy the **Bot User OAuth Token** (`xoxb-…`).
3. In the channel, run `/invite @Feedback`. Copy the channel ID from the channel's details
   (it starts with `C`).
4. Set `SLACK_BOT_TOKEN` and `SLACK_CHANNEL_ID` on your server.

## Adding the widget

**Script tag** (any site):

```html
<script src="https://unpkg.com/@saugat2002/feedback-widget" async></script>
```

It posts to `/api/feedback`. You can set `data-endpoint="https://..."`,
`data-label="Report a bug"`, `data-title="..."`, `data-position="bottom-left"`,
`data-ask-email`, `data-ask-name`, `data-types="Bug,Idea"` (empty hides them),
`data-private-selector=".pii"` and `data-credentials="include"`. Add `data-manual` to call
`FeedbackWidget.mount({...})` yourself.

**ES module**:

```ts
import { mount } from "@saugat2002/feedback-widget";

mount({ askEmail: true, extra: { userId: "42", version: "1.3.0" } });
```

or the element directly, after `import "@saugat2002/feedback-widget"`:

```html
<feedback-widget label="Feedback" ask-email></feedback-widget>
```

**React**: `<FeedbackWidget askEmail extra={{ userId: user.id }} onSent={() => {}} />`.

## Widget options

| Option (`mount` / React) | Attribute | |
| --- | --- | --- |
| `endpoint` | `endpoint` | Your server route, or any backend URL ([Your own backend](#your-own-backend-any-language)). Default `/api/feedback`. |
| `label` | `label` | The button's text. Default "Feedback". |
| `title` | `title-text` | The form's heading. Default "Send feedback". |
| `position` | `position` | `bottom-right` (default) or `bottom-left`. |
| `askEmail` | `ask-email` | Show an optional email field. |
| `askName` | `ask-name` | Show an optional name field. |
| `types` | `types="Bug,Idea,Question"` | The "What is it about?" chips (optional for the user). Default Bug, Idea, Question; `false` (or `types=""`) hides them. |
| `privateSelector` | `private-selector` | More parts of the page to blur in screenshots (CSS selectors). See [Privacy](#privacy). |
| `extra` | `el.extra = {...}` | Sent with each message, shown in Slack (user id, app version, …). |
| `headers` | `el.headers = {...}` | Added to the POST, e.g. an auth header. |
| `credentials` | `credentials` | `same-origin` (default), or `include` to send cookies to a backend on another domain. |
| `onSubmit` | `el.onSubmit = fn` | Sends the form your own way instead of the POST to `endpoint`: `(form: FormData) => Promise`. See [Sending it your own way](#your-own-backend-any-language). |

Events: `feedback-sent` (`detail: { message, screenshot }`) and `feedback-error`.
Methods: `el.open()`, `el.close()`.

**Styling.** Set these CSS custom properties on `feedback-widget`: `--fw-accent`,
`--fw-accent-text`, `--fw-font`, `--fw-radius` and `--fw-z` (z-index).

## Server options

```ts
createFeedbackHandler({
  slack: { token, channel },          // default: SLACK_BOT_TOKEN + SLACK_CHANNEL_ID
  check: async (feedback, req) => {},  // runs first: refuse (throw FeedbackError) or fill in fields
  saveScreenshot: s3Screenshots(),    // keep screenshots in S3 (see below)
  saveFeedback: postgresFeedback(),   // keep each feedback in Postgres as JSON (see below)
  onFeedback: async (feedback, req) => {}, // and/or handle it yourself (save it, email it…)
  allowedOrigins: ["https://app.example.com"], // when the widget is on another site (adds CORS)
  rateLimit: { max: 5, windowMs: 60_000 },     // per client, in memory; false to turn off
  maxMessageLength: 5000,
  maxScreenshotBytes: 5 * 1024 * 1024,
  formatSlackText: (feedback) => "...",        // your own text (use escapeSlack); turns the layout off
  slackBlocks: (feedback) => [/* Block Kit */], // your own layout; false for plain text
});
```

**The Slack message** has a heading with the type (🐛 New bug, 💡 New idea, ❓ New
question, or New feedback), the note, who sent it (name and email) and the page. The
screen size, browser and `extra` follow in small print, and the screenshot is attached.
If Slack refuses the layout, the same details are posted as plain text.

Steps run in this order: `check` → `saveScreenshot` → `onFeedback` → `saveFeedback` →
Slack. If any step before Slack throws, nothing after it runs and the visitor is asked to
try again.

What the server checks:
- the message is required and has a maximum length;
- the email must look valid;
- the screenshot must really be a PNG, JPEG or WebP (it checks the bytes, not the
  name);
- size and rate limits apply;
- visitor text is escaped, so nobody can `@channel` your team or hide links.

When Slack fails, the details go to your server log. If the feedback was already saved
(`saveFeedback` or `onFeedback`), the visitor is told it was sent, so they don't send it
twice. With Slack alone, they see a generic error and can try again.

The rate limit lives in memory. On serverless hosts with many instances, put your own
limiter in front if you need a strict one.

## Keeping screenshots in S3

Slack keeps a copy of each screenshot. To keep them in your own bucket too (S3, or an
S3-compatible store such as Cloudflare R2 or MinIO):

```bash
npm install @aws-sdk/client-s3
```

```ts
// app/api/feedback/route.ts
import { createFeedbackHandler } from "@saugat2002/feedback-widget/server";
import { s3Screenshots } from "@saugat2002/feedback-widget/s3";

export const POST = createFeedbackHandler({ saveScreenshot: s3Screenshots() });
```

| Setting | Option | Default |
| --- | --- | --- |
| `FEEDBACK_S3_BUCKET` | `bucket` | required |
| `AWS_REGION` | `region` | `us-east-1` (`auto` for R2) |
| `FEEDBACK_S3_PREFIX` | `prefix` | `feedback/` |
| `FEEDBACK_S3_ENDPOINT` | `endpoint` | AWS (set it for R2 or MinIO) |
| `FEEDBACK_S3_PUBLIC_URL` | `publicUrl` | none: the location is `s3://bucket/key` |

- **Credentials** come from the AWS SDK's usual sources: `AWS_ACCESS_KEY_ID` and
  `AWS_SECRET_ACCESS_KEY`, or an EC2, ECS or Lambda role. They stay on your server. The
  only permission needed is `s3:PutObject` on the prefix, for example an IAM user with:
  ```json
  {
    "Version": "2012-10-17",
    "Statement": [
      { "Effect": "Allow", "Action": "s3:PutObject", "Resource": "arn:aws:s3:::my-bucket/feedback/*" }
    ]
  }
  ```
- **Objects stay private** (no public ACL), so keep the bucket private too. Each one is
  saved as `feedback/<year>/<month>/<random id>.png`.
- **The Slack message shows where it went** on a "Saved at" line. Use `publicUrl` to get a
  clickable link instead, for example a CloudFront domain that requires sign-in.
- **If the upload fails**, the visitor is asked to try again and nothing is posted to Slack.
- **Somewhere else:** `saveScreenshot` is just a function,
  `(screenshot, feedback) => location`. Pass your own to use other storage.
- **Size on serverless hosts:** Vercel cuts request bodies at about 4.5 MB. A screenshot
  of one screen is usually well under 1 MB, and snipping makes it smaller. Lower
  `maxScreenshotBytes` to match your host if you need a clear error.
- **Apps with their own backend** that already stores uploads (for example Django with
  S3) don't need this. Point the widget straight at it
  ([Your own backend](#your-own-backend-any-language)), so the file lives next to its record.

## Keeping feedback in a database

Postgres, MySQL and MongoDB are built in; each feedback becomes one JSON row or document.
For anything else, see the end of this section.

### Postgres

Each feedback becomes one JSON row:

```bash
npm install pg
```

```ts
import { createFeedbackHandler } from "@saugat2002/feedback-widget/server";
import { postgresFeedback } from "@saugat2002/feedback-widget/postgres";
import { s3Screenshots } from "@saugat2002/feedback-widget/s3";

export const POST = createFeedbackHandler({
  saveScreenshot: s3Screenshots(), // optional; the row then says where the image is
  saveFeedback: postgresFeedback(), // FEEDBACK_DATABASE_URL, else DATABASE_URL
});
```

- **The table** (`feedback_widget` by default; `table` changes it) is made on first use:
  `id bigserial`, `created_at timestamptz`, `data jsonb`. Pass `createTable: false` if
  your migrations create it.
- **`data`** holds the message, email, page, title, browser, screen size, `extra`, the
  screenshot's type and `screenshotUrl`. It never holds the image itself.
- **To read it:**
  ```sql
  select id, created_at, data->>'message', data->>'email' from feedback_widget order by id desc;
  ```
- **If saving fails**, the visitor is asked to try again and nothing is posted to Slack.
  If saving works but Slack fails, the visitor is told it was sent (it was saved), and
  the Slack error goes to your server log. The same goes for `onFeedback`.
- **Your own sign-in:** `check` runs before anything is stored. Throw
  `new FeedbackError("Please sign in.", 401)` to refuse a sender, or set `feedback.email`
  from your session.
### MySQL or MariaDB

```bash
npm install mysql2
```

```ts
import { mysqlFeedback } from "@saugat2002/feedback-widget/mysql";

createFeedbackHandler({ saveFeedback: mysqlFeedback() }); // FEEDBACK_DATABASE_URL, else DATABASE_URL
```

- The URL looks like `mysql://user:password@host:3306/dbname`. Needs MySQL 5.7.8+ or
  MariaDB 10.2+ (JSON columns).
- **The table** `feedback_widget` (`id`, `created_at`, `data json`) is made on first use, as
  with Postgres; `table` and `createTable: false` work the same.
- **TLS or other connection settings:** make your own pool and pass it:
  `mysqlFeedback({ pool: mysql.createPool({ uri, ssl: {...} }) })`.
- **To read it:**
  ```sql
  select id, created_at, data->>'$.message', data->>'$.type' from feedback_widget order by id desc;
  ```

### MongoDB

```bash
npm install mongodb
```

```ts
import { mongoFeedback } from "@saugat2002/feedback-widget/mongodb";

createFeedbackHandler({ saveFeedback: mongoFeedback() }); // FEEDBACK_MONGODB_URL, else MONGODB_URI
```

- Each feedback is one document in the `feedback` collection (`collection` changes it), in
  the database named in the URL (`database` changes it), with a `createdAt` date.
- Already connected (for example through Mongoose)? Pass your client:
  `mongoFeedback({ client: mongoose.connection.getClient() })`.

### Any other database

`saveFeedback` is just a function, and `feedbackJson(feedback)` gives the same JSON:

```ts
import { feedbackJson } from "@saugat2002/feedback-widget/server";

createFeedbackHandler({
  saveFeedback: async (feedback) => {
    await db.feedback.create({ data: feedbackJson(feedback) }); // e.g. Prisma, Drizzle, SQLite
  },
});
```

## Privacy

- **Blurring private data.** Mark anything that shouldn't leave the page:
  ```html
  <td data-feedback-private>{student.name}</td>
  ```
  Those parts are pixelated in the screenshot before the visitor even sees it, so they
  can't forget to snip around them. Password fields are always blurred. To cover whole
  kinds of elements without touching each one, add CSS selectors:
  `<FeedbackWidget privateSelector=".patient-name, [data-pii]" />`. The blur is part of
  the image, so the original never leaves the browser.
- A screenshot is taken only when the visitor presses **Add a screenshot**, and they see
  and edit it before sending.
- The page address is sent without its query string or hash.
- Anything visible that you didn't mark (names, emails) can end up in the screenshot.
  Visitors can still snip around it, or skip the screenshot.

Things the screenshot can't show:
- images from other sites that don't allow it (CORS) are left blank;
- cross-origin iframes, video frames and some canvases may come out empty.

## How `init` connects Slack

Slack only gives a **bot** token to a sign-in that proves the app's secret. That secret
can't ship in a public package. So one small hosted **relay** (`@saugat2002/feedback-widget/relay`,
or `relay/server.mjs`) holds it:

1. `init` waits on `127.0.0.1` and opens Slack's **Add to Slack** page.
2. After **Allow**, Slack sends the browser to the relay. The relay passes the one-time code
   back to `init`, and only ever to `127.0.0.1`.
3. `init` sends the code to the relay, which swaps it with Slack for the token and returns
   it in the response body.

The token never appears in a URL. The relay stores and logs nothing.

**Running your own** (e.g. for your company's own Slack app):
1. Create the app from `slack-app-manifest.json`, with your relay's address in
   `redirect_urls`.
2. Turn on **Manage Distribution**, then **Activate Public Distribution**, if other
   workspaces will install it.
3. Run the relay. On Cloudflare Workers (free), from `relay/`, run `npx wrangler deploy`,
   then `npx wrangler secret put SLACK_CLIENT_ID` and `npx wrangler secret put
   SLACK_CLIENT_SECRET`. Its redirect URL is `https://<worker>/slack/callback`. To use
   any Node host instead, run `relay/server.mjs`.
4. Point `init` at it with `FEEDBACK_WIDGET_SLACK_CLIENT_ID` and
   `FEEDBACK_WIDGET_RELAY_URL`.

## Try it locally

```sh
npm install
npm run demo   # http://localhost:5179, saves each feedback to demo/out/, no Slack
```

To try Slack for real, start it with `SLACK_BOT_TOKEN` and `SLACK_CHANNEL_ID` set.

## License

MIT
