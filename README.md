# feedback-widget

A feedback button for any website. Visitors write a note, add a screenshot of the page,
**snip** it to the part that matters and **draw** on it (pen, box, arrow, highlight), and
it arrives in your **Slack** channel.

- Works on any site: a `<feedback-widget>` web component, a one-line `<script>` tag, or React.
- The screenshot is drawn from the page itself, so there is no screen-share prompt.
- The widget's styles live in a shadow root, so it never clashes with your CSS.
- A small server handler keeps your Slack token on the server. It works with Next.js,
  Express, Hono, Bun, Deno and Workers.

## How it fits together

```
browser: <feedback-widget>  --POST multipart-->  your route (feedback-widget/server)  -->  Slack
```

The widget never talks to Slack. Your server does, with a bot token that stays private.

## 1. Make a Slack app

1. Go to https://api.slack.com/apps and choose **Create New App**, then **From scratch**.
2. Under **OAuth & Permissions**, add the bot scopes `chat:write` and `files:write`.
3. Choose **Install to Workspace** and copy the **Bot User OAuth Token** (`xoxb-…`).
4. In Slack, open the channel and invite the app with `/invite @YourApp`. Copy the
   channel ID from the channel's details (it starts with `C`).

Then set these on your server:

```
SLACK_BOT_TOKEN=xoxb-...
SLACK_CHANNEL_ID=C0123456789
```

## 2. Add the server route

```sh
npm install feedback-widget
```

**Next.js** (`app/api/feedback/route.ts`):

```ts
import { createFeedbackHandler } from "feedback-widget/server";

export const POST = createFeedbackHandler({
  slack: { token: process.env.SLACK_BOT_TOKEN!, channel: process.env.SLACK_CHANNEL_ID! },
});
```

**Express** (mount it before any body parser):

```ts
import express from "express";
import { createFeedbackHandler, toNodeHandler } from "feedback-widget/server";

const app = express();
app.post(
  "/api/feedback",
  toNodeHandler(
    createFeedbackHandler({
      slack: { token: process.env.SLACK_BOT_TOKEN!, channel: process.env.SLACK_CHANNEL_ID! },
    }),
  ),
);
```

**Hono, Bun, Deno, Cloudflare Workers**: the handler is `(Request) => Promise<Response>`.
Pass it the request.

## 3. Add the widget

**Script tag** (any site):

```html
<script src="https://unpkg.com/feedback-widget" data-endpoint="/api/feedback" async></script>
```

You can add `data-label="Report a bug"`, `data-title="..."`, `data-position="bottom-left"`
and `data-ask-email`.

**ES module**:

```ts
import { mount } from "feedback-widget";

mount({ endpoint: "/api/feedback", askEmail: true, extra: { userId: "42", version: "1.3.0" } });
```

or the element directly, after `import "feedback-widget"`:

```html
<feedback-widget endpoint="/api/feedback" label="Feedback" ask-email></feedback-widget>
```

**React / Next.js**:

```tsx
import { FeedbackWidget } from "feedback-widget/react";

<FeedbackWidget
  endpoint="/api/feedback"
  askEmail
  extra={{ userId: user.id }}
  onSent={() => console.log("thanks!")}
/>;
```

## Widget options

| Option (`mount` / React) | Attribute | |
| --- | --- | --- |
| `endpoint` | `endpoint` | Your server route. Required. |
| `label` | `label` | The button's text. Default "Feedback". |
| `title` | `title-text` | The form's heading. Default "Send feedback". |
| `position` | `position` | `bottom-right` (default) or `bottom-left`. |
| `askEmail` | `ask-email` | Show an optional email field. |
| `extra` | `el.extra = {...}` | Sent with each message, shown in Slack (user id, app version, …). |
| `headers` | `el.headers = {...}` | Added to the POST, e.g. an auth header. |

Events: `feedback-sent` (`detail: { message, screenshot }`) and `feedback-error`.
Methods: `el.open()`, `el.close()`.

**Styling.** Set these CSS custom properties on `feedback-widget`: `--fw-accent`,
`--fw-accent-text`, `--fw-font`, `--fw-radius` and `--fw-z` (z-index).

## Server options

```ts
createFeedbackHandler({
  slack: { token, channel },          // post to Slack
  onFeedback: async (feedback, req) => {}, // and/or handle it yourself (save it, email it…)
  allowedOrigins: ["https://app.example.com"], // when the widget is on another site (adds CORS)
  rateLimit: { max: 5, windowMs: 60_000 },     // per client, in memory; false to turn off
  maxMessageLength: 5000,
  maxScreenshotBytes: 5 * 1024 * 1024,
  formatSlackText: (feedback) => "...",        // your own message text (use escapeSlack)
});
```

What the server checks:
- the message is required and has a maximum length;
- the email must look valid;
- the screenshot must really be a PNG, JPEG or WebP (it checks the bytes, not the
  name);
- size and rate limits apply;
- visitor text is escaped, so nobody can `@channel` your team or hide links.

When Slack fails, the visitor sees a generic error and the details go to your server log.

The rate limit lives in memory. On serverless hosts with many instances, put your own
limiter in front if you need a strict one.

## Privacy

- A screenshot is taken only when the visitor presses **Add a screenshot**, and they see
  and edit it before sending.
- The page address is sent without its query string or hash.
- The screenshot shows what is on the screen, so anything visible there (names, emails)
  can end up in it. Visitors can snip around it, or skip the screenshot.

Things the screenshot can't show:
- images from other sites that don't allow it (CORS) are left blank;
- cross-origin iframes, video frames and some canvases may come out empty.

## Try it locally

```sh
npm install
npm run demo   # http://localhost:5179, saves each feedback to demo/out/, no Slack
```

To try Slack for real, start it with `SLACK_BOT_TOKEN` and `SLACK_CHANNEL_ID` set.

## License

MIT
