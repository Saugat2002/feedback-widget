/** The server side: receives the widget's POST, checks it, and passes it on: to a Slack
 * channel (a Slack app's bot token stays here, never in the browser) and/or your own
 * `onFeedback`. A Fetch-API handler, `(Request) => Promise<Response>`, for Next.js route
 * handlers, Hono, Bun, Deno, Cloudflare Workers; `toNodeHandler` adapts it to Express and
 * node:http. Nothing is sent anywhere unless `slack`, `saveScreenshot`, `saveFeedback` or
 * `onFeedback` is given. Screenshots can also be kept in your own storage:
 * `s3Screenshots()` from "@saugat2002/feedback-widget/s3" (S3, R2, MinIO); and each feedback
 * in your database: `postgresFeedback()` from "@saugat2002/feedback-widget/postgres".
 *
 * Order: check → saveScreenshot → onFeedback → saveFeedback → Slack. */

export type Feedback = {
  message: string;
  /** The chip the user picked ("Bug", "Idea", "Question", or your own `types`); null if none. */
  type: string | null;
  /** Typed by the user (`askName`), or set by your `check` from your session. */
  name: string | null;
  email: string | null;
  page: string;
  title: string;
  userAgent: string;
  viewport: string;
  /** The widget's `extra`, parsed; null when absent or not JSON. */
  extra: Record<string, unknown> | null;
  screenshot: { bytes: Uint8Array<ArrayBuffer>; type: "image/png" | "image/jpeg" | "image/webp" } | null;
  /** Where `saveScreenshot` put the screenshot (a link or an s3:// location); null otherwise. */
  screenshotUrl: string | null;
  /** When the server received it. */
  receivedAt: Date;
};

export type SlackOptions = {
  /** A Slack app's bot token (xoxb-…) with `chat:write` and `files:write`. */
  token: string;
  /** The channel's ID (C…); the app must be in the channel. */
  channel: string;
};

export type FeedbackHandlerOptions = {
  /** Post each feedback to this Slack channel. Default: SLACK_BOT_TOKEN and
   * SLACK_CHANNEL_ID from the environment (what `npx @saugat2002/feedback-widget init` writes). */
  slack?: SlackOptions;
  /** Runs first, before anything is stored: refuse a sender (throw
   * `new FeedbackError("Please sign in.", 401)`) or fill in fields, e.g. `email` from your
   * session rather than the form. */
  check?: (feedback: Feedback, request: Request) => void | Promise<void>;
  /** Keep each screenshot in your own storage, e.g. `s3Screenshots()` from
   * "@saugat2002/feedback-widget/s3". Return where it went (shown in Slack as
   * `screenshotUrl`). Runs first; if it throws, nothing else happens and the user is told. */
  saveScreenshot?: (
    screenshot: NonNullable<Feedback["screenshot"]>,
    feedback: Feedback,
  ) => Promise<string | void> | string | void;
  /** Keep each feedback in your database, e.g. `postgresFeedback()` from
   * "@saugat2002/feedback-widget/postgres" (one JSON row each, see `feedbackJson`). Runs
   * after onFeedback, before Slack; if it throws, nothing is posted and the user is told. */
  saveFeedback?: (feedback: Feedback) => void | Promise<void>;
  /** Also (or instead) do your own thing with it: save it, email it, … Runs before Slack. */
  onFeedback?: (feedback: Feedback, request: Request) => void | Promise<void>;
  /** Sites allowed to send (e.g. ["https://app.example.com"]); others get 403. CORS
   * headers are added for these. Leave out to accept same-site posts only (no CORS). */
  allowedOrigins?: string[];
  /** Per client, in memory: at most `max` posts per `windowMs`. Default 5 a minute;
   * false turns it off (use your own limiter on serverless hosts with many instances). */
  rateLimit?: { max: number; windowMs: number } | false;
  /** Who a request is from, for the rate limit. Default: x-forwarded-for, else x-real-ip. */
  clientKey?: (request: Request) => string;
  maxMessageLength?: number;
  maxScreenshotBytes?: number;
  /** The Slack text: the notification, and the whole message when `slackBlocks` is off.
   * Default `defaultSlackText`. Escape what you add with `escapeSlack`. */
  formatSlackText?: (feedback: Feedback) => string;
  /** The Slack message's layout (Block Kit). Default `defaultSlackBlocks`; false for plain
   * text. Off by default when you pass your own `formatSlackText`. */
  slackBlocks?: ((feedback: Feedback) => unknown[]) | false;
  /** For tests. */
  fetch?: typeof fetch;
};

export class FeedbackError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const SLACK = "https://slack.com/api";

export function createFeedbackHandler(options: FeedbackHandlerOptions = {}) {
  const {
    slack,
    check,
    saveScreenshot,
    saveFeedback,
    onFeedback,
    allowedOrigins,
    rateLimit = { max: 5, windowMs: 60_000 },
    clientKey = defaultClientKey,
    maxMessageLength = 5000,
    maxScreenshotBytes = 5 * 1024 * 1024,
    formatSlackText = defaultSlackText,
    slackBlocks = options.formatSlackText ? false : defaultSlackBlocks,
    fetch: send = globalThis.fetch,
  } = options;
  const hits = new Map<string, number[]>();

  return async function handleFeedback(request: Request): Promise<Response> {
    const origin = request.headers.get("origin");
    const cors = corsHeaders(origin, allowedOrigins);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: cors ? 204 : 403, headers: cors ?? {} });
    }
    const reply = (status: number, body: object) =>
      Response.json(body, { status, headers: cors ?? {} });
    try {
      if (request.method !== "POST") throw new FeedbackError("Use POST.", 405);
      if (allowedOrigins && origin && !cors) throw new FeedbackError("Not allowed from this site.", 403);
      if (rateLimit && limited(hits, clientKey(request), rateLimit)) {
        throw new FeedbackError("Too many messages. Please wait a minute and try again.", 429);
      }
      // Read per request: env is only filled in at run time on some hosts.
      const target = slack ?? slackFromEnv();
      if (!target && !onFeedback && !saveScreenshot && !saveFeedback) {
        console.error(
          "[feedback-widget] Slack isn't set up: set SLACK_BOT_TOKEN and SLACK_CHANNEL_ID " +
            "(run `npx @saugat2002/feedback-widget init`), or pass `slack`, `saveFeedback` or `onFeedback`.",
        );
        throw new FeedbackError("Feedback isn't set up on this site yet.", 503);
      }
      const feedback = await readFeedback(request, { maxMessageLength, maxScreenshotBytes });
      await check?.(feedback, request);
      if (saveScreenshot && feedback.screenshot) {
        feedback.screenshotUrl = (await saveScreenshot(feedback.screenshot, feedback)) || null;
      }
      await onFeedback?.(feedback, request);
      await saveFeedback?.(feedback);
      if (target) {
        const blocks = slackBlocks ? slackBlocks(feedback) : undefined;
        const posting = postToSlack(feedback, target, formatSlackText(feedback), send, blocks);
        // Once it's saved, a Slack outage is logged, not shown: a retry would save it twice.
        if (saveFeedback || onFeedback) {
          await posting.catch((err) => console.error("[feedback-widget] saved, but Slack failed:", err));
        } else {
          await posting;
        }
      }
      return reply(200, { ok: true });
    } catch (err) {
      if (err instanceof FeedbackError) return reply(err.status, { error: err.message });
      console.error("[feedback-widget] couldn't pass feedback on", err);
      return reply(502, { error: "Couldn't send your feedback. Please try again later." });
    }
  };
}

/** The widget's form, checked. Throws a FeedbackError (400/413) for a bad one. */
export async function readFeedback(
  request: Request,
  limits: { maxMessageLength: number; maxScreenshotBytes: number },
): Promise<Feedback> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > limits.maxScreenshotBytes + 64 * 1024) {
    throw new FeedbackError("That's too big to send.", 413);
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new FeedbackError("Send the feedback as a form.", 400);
  }
  const text = (name: string, max: number) => {
    const v = form.get(name);
    return typeof v === "string" ? v.trim().slice(0, max) : "";
  };
  const raw = form.get("message");
  const message = typeof raw === "string" ? raw.trim() : "";
  if (!message) throw new FeedbackError("Write a few words first.", 400);
  if (message.length > limits.maxMessageLength) {
    throw new FeedbackError(`Keep it under ${limits.maxMessageLength} characters.`, 400);
  }
  const email = text("email", 254);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new FeedbackError("That email doesn't look right.", 400);
  }

  let screenshot: Feedback["screenshot"] = null;
  const file = form.get("screenshot");
  if (file && typeof file !== "string" && file.size > 0) {
    if (file.size > limits.maxScreenshotBytes) {
      throw new FeedbackError("The screenshot is too big.", 413);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = imageType(bytes); // what the bytes are, not what the browser says
    if (!type) throw new FeedbackError("The screenshot must be a PNG, JPEG or WebP image.", 400);
    screenshot = { bytes, type };
  }

  let extra: Feedback["extra"] = null;
  const extraText = text("extra", 10_000);
  if (extraText) {
    try {
      const parsed: unknown = JSON.parse(extraText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        extra = parsed as Record<string, unknown>;
      }
    } catch {
      // not JSON: left out
    }
  }

  return {
    message,
    type: text("type", 40) || null,
    name: text("name", 100) || null,
    email: email || null,
    page: text("page", 2000),
    title: text("title", 300),
    userAgent: text("userAgent", 500),
    viewport: text("viewport", 20),
    extra,
    screenshot,
    screenshotUrl: null,
    receivedAt: new Date(),
  };
}

/** PNG, JPEG or WebP from the first bytes; null for anything else. */
export function imageType(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  const starts = (sig: number[], at = 0) => sig.every((b, i) => bytes[at + i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

/** The feedback as plain JSON, for a database or an API: everything but the screenshot's
 * bytes (its type and `screenshotUrl` are kept), `receivedAt` as an ISO string. */
export function feedbackJson(f: Feedback): FeedbackJson {
  const { screenshot, receivedAt, ...rest } = f;
  return { ...rest, screenshotType: screenshot?.type ?? null, receivedAt: receivedAt.toISOString() };
}

export type FeedbackJson = Omit<Feedback, "screenshot" | "receivedAt"> & {
  screenshotType: string | null;
  receivedAt: string;
};

/** Text safe to put in a Slack message: no @channel pings, links or formatting tricks
 * from what a visitor typed. */
export function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const TYPE_EMOJI: Record<string, string> = { bug: ":bug:", idea: ":bulb:", question: ":question:" };

/** "Tina Teacher (tina@school.org)", the name or the email alone, or null. */
export function senderText(f: Feedback): string | null {
  if (f.name && f.email) return `${f.name} (${f.email})`;
  return f.name || f.email;
}

/** The plain text: Slack's notification, and the message where blocks aren't shown. */
export function defaultSlackText(f: Feedback): string {
  const quote = escapeSlack(f.message)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const who = senderText(f);
  const lines = [
    `*New ${f.type ? escapeSlack(f.type.toLowerCase()) : "feedback"}*`,
    quote,
    who && `*From:* ${escapeSlack(who)}`,
    f.page && `*Page:* ${escapeSlack(f.title || f.page)} (${escapeSlack(f.page)})`,
    f.viewport && `*Screen:* ${escapeSlack(f.viewport)}`,
    f.userAgent && `*Browser:* ${escapeSlack(f.userAgent)}`,
    f.extra && `*Extra:* \`${escapeSlack(JSON.stringify(f.extra))}\``,
    f.screenshotUrl && `*Saved at:* ${escapeSlack(f.screenshotUrl)}`,
  ];
  return lines.filter(Boolean).join("\n");
}

/** The Slack layout: a heading with the type, the message, who and where, then the
 * details in small print. Everything the visitor typed is escaped. */
export function defaultSlackBlocks(f: Feedback): unknown[] {
  const emoji = (f.type && TYPE_EMOJI[f.type.toLowerCase()]) || ":speech_balloon:";
  const heading = f.type ? `New ${escapeSlack(f.type.toLowerCase())}` : "New feedback";
  const quote = escapeSlack(clip(f.message, 2800))
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const who = senderText(f);
  const fields = [
    who && { type: "mrkdwn", text: `*From*\n${escapeSlack(clip(who, 400))}` },
    f.page && { type: "mrkdwn", text: `*Page*\n${escapeSlack(clip(f.title || f.page, 200))}\n${escapeSlack(clip(f.page, 500))}` },
  ].filter(Boolean);
  const small = [
    f.viewport && `Screen ${escapeSlack(f.viewport)}`,
    f.userAgent && escapeSlack(clip(f.userAgent, 300)),
    f.extra && `Extra \`${escapeSlack(clip(JSON.stringify(f.extra), 1000))}\``,
    f.screenshotUrl && `Saved at ${escapeSlack(f.screenshotUrl)}`,
  ].filter(Boolean) as string[];
  return [
    { type: "section", text: { type: "mrkdwn", text: `${emoji} *${heading}*\n${quote}` } },
    ...(fields.length ? [{ type: "section", fields }] : []),
    ...(small.length ? [{ type: "context", elements: small.map((text) => ({ type: "mrkdwn", text })) }] : []),
  ];
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Posts the message, with the screenshot uploaded to the channel when there is one
 * (Slack's files.getUploadURLExternal → upload → files.completeUploadExternal). With
 * `blocks`, the message uses that layout; `text` is the notification. */
export async function postToSlack(
  f: Feedback,
  slack: SlackOptions,
  text: string,
  send: typeof fetch = globalThis.fetch,
  blocks?: unknown[],
): Promise<void> {
  const auth = { Authorization: `Bearer ${slack.token}` };
  const call = async (method: string, init: RequestInit) => {
    const res = await send(`${SLACK}/${method}`, { method: "POST", ...init, headers: { ...auth, ...init.headers } });
    const data = (await res.json()) as { ok: boolean; error?: string } & Record<string, unknown>;
    if (!data.ok) {
      const hint =
        data.error === "channel_not_found" || data.error === "not_in_channel"
          ? " (the bot isn't in that channel: for a private channel, type /invite @<bot name> in it)"
          : "";
      throw new Error(`Slack ${method}: ${data.error ?? res.status}${hint}`);
    }
    return data;
  };
  const json = (body: unknown) => ({
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  });

  if (!f.screenshot) {
    await call(
      "chat.postMessage",
      json({ channel: slack.channel, text, ...(blocks && { blocks }), unfurl_links: false, unfurl_media: false }),
    );
    return;
  }

  const ext = f.screenshot.type.split("/")[1];
  const filename = `feedback-${f.receivedAt.toISOString().replace(/[:.]/g, "-")}.${ext}`;
  const ticket = await call("files.getUploadURLExternal", {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ filename, length: String(f.screenshot.bytes.byteLength) }),
  });
  const upload = await send(String(ticket.upload_url), {
    method: "POST",
    headers: { "Content-Type": f.screenshot.type },
    body: f.screenshot.bytes,
  });
  if (!upload.ok) throw new Error(`Slack upload: ${upload.status}`);
  const share = { files: [{ id: ticket.file_id, title: "Screenshot" }], channel_id: slack.channel };
  if (blocks) {
    try {
      // Blocks with the file; Slack uses them instead of a plain comment.
      await call("files.completeUploadExternal", json({ ...share, blocks }));
      return;
    } catch (err) {
      if (!/invalid_blocks|invalid_arguments/.test(String(err))) throw err;
      // Refused layout: fall back to the plain text, still with the screenshot.
    }
  }
  await call("files.completeUploadExternal", json({ ...share, initial_comment: text }));
}

/** SLACK_BOT_TOKEN and SLACK_CHANNEL_ID, when both are set. */
export function slackFromEnv(): SlackOptions | undefined {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  const token = env?.SLACK_BOT_TOKEN?.trim();
  const channel = env?.SLACK_CHANNEL_ID?.trim();
  return token && channel ? { token, channel } : undefined;
}

function corsHeaders(origin: string | null, allowed?: string[]): Record<string, string> | null {
  if (!allowed || !origin || !allowed.includes(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function defaultClientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip") || "unknown";
}

function limited(hits: Map<string, number[]>, key: string, limit: { max: number; windowMs: number }) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < limit.windowMs);
  if (recent.length >= limit.max) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) {
    // A long-running server: forget clients whose window has passed.
    for (const [k, times] of hits) if (times.every((t) => now - t >= limit.windowMs)) hits.delete(k);
  }
  return false;
}

/** For Express or node:http: `app.post("/api/feedback", toNodeHandler(handler))`. Mount it
 * before any body parser (it reads the raw body itself). */
export function toNodeHandler(handler: (request: Request) => Promise<Response>) {
  return async (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ): Promise<void> => {
    const { Readable } = await import("node:stream");
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }
    if (!headers.has("x-forwarded-for") && req.socket.remoteAddress) {
      headers.set("x-forwarded-for", req.socket.remoteAddress);
    }
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const request = new Request(`http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`, {
      method: req.method,
      headers,
      body: hasBody ? (Readable.toWeb(req) as ReadableStream) : undefined,
      // @ts-expect-error: needed by Node for a streamed body, not in the DOM types
      duplex: "half",
    });
    const response = await handler(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  };
}

/** For Koa: `router.post("/api/feedback", toKoaMiddleware(createFeedbackHandler()))`.
 * Mount it before any body parser that reads multipart. */
export function toKoaMiddleware(handler: (request: Request) => Promise<Response>) {
  const node = toNodeHandler(handler);
  return async (ctx: {
    req: import("node:http").IncomingMessage;
    res: import("node:http").ServerResponse;
    respond?: boolean;
  }): Promise<void> => {
    ctx.respond = false; // the handler writes the response itself
    await node(ctx.req, ctx.res);
  };
}

type FastifyLike = {
  addContentTypeParser(type: string, parser: (req: unknown, payload: unknown, done: (err: null) => void) => void): void;
  route(options: {
    method: string[];
    url: string;
    handler: (
      request: { raw: import("node:http").IncomingMessage },
      reply: { raw: import("node:http").ServerResponse; hijack(): void },
    ) => Promise<void>;
  }): void;
};

/** For Fastify: `app.register(fastifyFeedback(createFeedbackHandler()))`. A plugin with the
 * route at `path`; its multipart parser stays inside the plugin, so your other routes keep theirs. */
export function fastifyFeedback(handler: (request: Request) => Promise<Response>, path = "/api/feedback") {
  const node = toNodeHandler(handler);
  return async (app: FastifyLike): Promise<void> => {
    // Leave the body unread: the handler reads the form from the raw request.
    app.addContentTypeParser("multipart/form-data", (_req, _payload, done) => done(null));
    app.route({
      method: ["POST", "OPTIONS"],
      url: path,
      handler: async (request, reply) => {
        reply.hijack();
        await node(request.raw, reply.raw);
      },
    });
  };
}
