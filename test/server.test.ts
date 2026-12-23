import { describe, expect, it, vi } from "vitest";

import { createFeedbackHandler, escapeSlack, imageType, type Feedback } from "../src/server";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const SLACK = { token: "xoxb-test", channel: "C123" };

/** A fake Slack: records every call and answers like Slack would. Nothing leaves the test. */
/** `fail`: the method that answers `error`, the first `times` times (default always). */
function fakeSlack(fail?: string, error = "channel_not_found", times = Infinity) {
  let failed = 0;
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.startsWith("https://files.slack.test/")) return new Response("OK");
    if (fail && u.endsWith(fail) && failed < times) {
      failed++;
      return Response.json({ ok: false, error });
    }
    if (u.endsWith("files.getUploadURLExternal")) {
      return Response.json({ ok: true, upload_url: "https://files.slack.test/up/1", file_id: "F1" });
    }
    return Response.json({ ok: true });
  });
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch };
}

function post(fields: Record<string, string | Blob>, headers: Record<string, string> = {}) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request("http://site.test/api/feedback", { method: "POST", body, headers });
}

const page = { page: "https://site.test/pricing", title: "Pricing", userAgent: "UA", viewport: "1280x800" };

describe("createFeedbackHandler", () => {
  it("posts text-only feedback with chat.postMessage, escaped", async () => {
    const slack = fakeSlack();
    const handle = createFeedbackHandler({ slack: SLACK, fetch: slack.fetch });
    const res = await handle(post({ message: "Button broken <!channel> & <http://x|y>", ...page }));
    expect(res.status).toBe(200);
    expect(slack.calls.map((c) => c.url)).toEqual(["https://slack.com/api/chat.postMessage"]);
    const sent = JSON.parse(String(slack.calls[0]!.init.body));
    expect(sent.channel).toBe("C123");
    expect(sent.text).toContain("> Button broken &lt;!channel&gt; &amp; &lt;http://x|y&gt;");
    expect(sent.text).toContain("*Page:* Pricing (https://site.test/pricing)");
    expect((slack.calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer xoxb-test");
  });

  it("uploads a screenshot in three steps, with the message as its comment", async () => {
    const slack = fakeSlack();
    const handle = createFeedbackHandler({ slack: SLACK, fetch: slack.fetch });
    const shot = new Blob([PNG], { type: "image/png" });
    const res = await handle(post({ message: "See this", screenshot: shot, ...page }));
    expect(res.status).toBe(200);
    expect(slack.calls.map((c) => c.url)).toEqual([
      "https://slack.com/api/files.getUploadURLExternal",
      "https://files.slack.test/up/1",
      "https://slack.com/api/files.completeUploadExternal",
    ]);
    const ticket = slack.calls[0]!.init.body as URLSearchParams;
    expect(ticket.get("length")).toBe(String(PNG.byteLength));
    expect(ticket.get("filename")).toMatch(/^feedback-.*\.png$/);
    const done = JSON.parse(String(slack.calls[2]!.init.body));
    expect(done).toMatchObject({ channel_id: "C123", files: [{ id: "F1" }] });
    expect(JSON.stringify(done.blocks)).toContain("> See this");
    expect(done.initial_comment).toBeUndefined(); // Slack would ignore the blocks
  });

  it("falls back to the plain comment when Slack refuses the layout", async () => {
    const slack = fakeSlack("files.completeUploadExternal", "invalid_blocks", 1);
    const handle = createFeedbackHandler({ slack: SLACK, fetch: slack.fetch });
    const res = await handle(post({ message: "See this", screenshot: new Blob([PNG], { type: "image/png" }), ...page }));
    expect(res.status).toBe(200);
    const done = slack.calls.filter((c) => c.url.endsWith("completeUploadExternal"));
    expect(done).toHaveLength(2);
    const last = JSON.parse(String(done[1]!.init.body));
    expect(last.blocks).toBeUndefined();
    expect(last.initial_comment).toContain("> See this");
  });

  it("lays the message out with the type, the name and the email", async () => {
    const slack = fakeSlack();
    const handle = createFeedbackHandler({ slack: SLACK, fetch: slack.fetch });
    await handle(
      post({ message: "Login <!here>", type: "Bug", name: "Tina <T>", email: "tina@school.org", ...page }),
    );
    const sent = JSON.parse(String(slack.calls[0]!.init.body));
    expect(sent.text).toContain("*New bug*");
    expect(sent.text).toContain("*From:* Tina &lt;T&gt; (tina@school.org)");
    const [head, who, small] = sent.blocks;
    expect(head.text.text).toBe(":bug: *New bug*\n> Login &lt;!here&gt;");
    expect(who.fields[0].text).toBe("*From*\nTina &lt;T&gt; (tina@school.org)");
    expect(who.fields[1].text).toBe("*Page*\nPricing\nhttps://site.test/pricing");
    expect(small.type).toBe("context");
  });

  it("your own formatSlackText turns the layout off", async () => {
    const slack = fakeSlack();
    const handle = createFeedbackHandler({ slack: SLACK, fetch: slack.fetch, formatSlackText: () => "mine" });
    await handle(post({ message: "x" }));
    const sent = JSON.parse(String(slack.calls[0]!.init.body));
    expect(sent).toMatchObject({ text: "mine" });
    expect(sent.blocks).toBeUndefined();
  });

  it("refuses bad input before anything is sent", async () => {
    const slack = fakeSlack();
    const handle = createFeedbackHandler({ slack: SLACK, fetch: slack.fetch, rateLimit: false });
    const cases: [Request, number][] = [
      [new Request("http://site.test/api/feedback"), 405],
      [post({ message: "   " }), 400],
      [post({ message: "x".repeat(5001) }), 400],
      [post({ message: "hi", email: "not-an-email" }), 400],
      [post({ message: "hi", screenshot: new Blob(["<svg onload=alert(1)>"], { type: "image/png" }) }), 400],
    ];
    for (const [req, status] of cases) expect((await handle(req)).status).toBe(status);
    expect(slack.calls).toEqual([]);
  });

  it("limits how often one client can send", async () => {
    const slack = fakeSlack();
    const handle = createFeedbackHandler({
      slack: SLACK,
      fetch: slack.fetch,
      rateLimit: { max: 2, windowMs: 60_000 },
    });
    const from = (ip: string) => post({ message: "hi" }, { "x-forwarded-for": ip });
    expect((await handle(from("1.1.1.1"))).status).toBe(200);
    expect((await handle(from("1.1.1.1"))).status).toBe(200);
    expect((await handle(from("1.1.1.1"))).status).toBe(429);
    expect((await handle(from("2.2.2.2"))).status).toBe(200);
    expect(slack.calls).toHaveLength(3);
  });

  it("only takes posts from allowed sites, with CORS for them", async () => {
    const slack = fakeSlack();
    const handle = createFeedbackHandler({
      slack: SLACK,
      fetch: slack.fetch,
      allowedOrigins: ["https://app.test"],
    });
    const other = await handle(post({ message: "hi" }, { origin: "https://evil.test" }));
    expect(other.status).toBe(403);
    const ok = await handle(post({ message: "hi" }, { origin: "https://app.test" }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://app.test");
    const preflight = await handle(
      new Request("http://site.test/api/feedback", { method: "OPTIONS", headers: { origin: "https://app.test" } }),
    );
    expect(preflight.status).toBe(204);
    expect(slack.calls).toHaveLength(1);
  });

  it("says so when Slack refuses, without leaking Slack's error", async () => {
    const slack = fakeSlack("chat.postMessage");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const handle = createFeedbackHandler({ slack: SLACK, fetch: slack.fetch });
    const res = await handle(post({ message: "hi" }));
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("channel_not_found");
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it("hands the checked feedback to onFeedback, with no Slack needed", async () => {
    const got: Feedback[] = [];
    const handle = createFeedbackHandler({ onFeedback: (f) => void got.push(f) });
    const res = await handle(
      post({ message: " hi ", email: "a@b.co", extra: '{"user":7}', ...page }),
    );
    expect(res.status).toBe(200);
    expect(got[0]).toMatchObject({ message: "hi", email: "a@b.co", extra: { user: 7 }, viewport: "1280x800" });
  });

  it("reads Slack from SLACK_BOT_TOKEN and SLACK_CHANNEL_ID, and says so when they are missing", async () => {
    const slack = fakeSlack();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("SLACK_BOT_TOKEN", "");
    vi.stubEnv("SLACK_CHANNEL_ID", "");
    const handle = createFeedbackHandler({ fetch: slack.fetch, rateLimit: false });
    const missing = await handle(post({ message: "hi" }));
    expect(missing.status).toBe(503);
    expect(errors.mock.calls[0]?.[0]).toMatch(/feedback-widget init/);
    vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-env");
    vi.stubEnv("SLACK_CHANNEL_ID", "CENV");
    expect((await handle(post({ message: "hi" }))).status).toBe(200);
    expect(JSON.parse(String(slack.calls[0]!.init.body)).channel).toBe("CENV");
    vi.unstubAllEnvs();
    errors.mockRestore();
  });
});

describe("helpers", () => {
  it("tells images by their bytes", () => {
    expect(imageType(PNG)).toBe("image/png");
    expect(imageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(imageType(new TextEncoder().encode("RIFF1234WEBPVP8 "))).toBe("image/webp");
    expect(imageType(new TextEncoder().encode("<svg>"))).toBeNull();
  });

  it("escapes Slack control characters", () => {
    expect(escapeSlack("<@U1> & <!here>")).toBe("&lt;@U1&gt; &amp; &lt;!here&gt;");
  });
});
