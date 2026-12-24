import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ensureIgnored, init, SCOPES, upsertEnv } from "../src/init";
import { createSlackRelay, parseState } from "../src/relay";

const RELAY = "https://relay.test/slack";
const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function project(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "fw-init-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(dir, name, ".."), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  return dir;
}

/** Slack faked end to end: the authorize screen, oauth.v2.access and the Web API.
 * The relay and the CLI's local server are the real code. */
function world(opts: { deny?: boolean; joinError?: string } = {}) {
  const slackCalls: { method: string; body: unknown; auth: string }[] = [];
  const slackApi = async (url: string, init: RequestInit) => {
    const method = url.split("/").pop()!;
    const auth = new Headers(init.headers).get("authorization") ?? "";
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : JSON.parse(String(init.body));
    slackCalls.push({ method, body, auth });
    if (method === "oauth.v2.access") {
      if (body.code !== "code-123") return Response.json({ ok: false, error: "invalid_code" });
      return Response.json({
        ok: true,
        access_token: "xoxb-new",
        bot_user_id: "UBOT",
        team: { id: "T1", name: "Acme" },
        incoming_webhook: { channel: "#feedback", channel_id: "CFEED" },
      });
    }
    if (method === "conversations.join" && opts.joinError) return Response.json({ ok: false, error: opts.joinError });
    if (method === "auth.test") return Response.json({ ok: true, user: "feedback" });
    return Response.json({ ok: true });
  };
  const relay = createSlackRelay({
    clientId: "111.222",
    clientSecret: "shh",
    redirectUri: `${RELAY}/callback`,
    fetch: ((u: string, i: RequestInit) => slackApi(u, i)) as typeof fetch,
  });
  const fetch = (async (u: string | URL | Request, i: RequestInit = {}) => {
    const url = String(u);
    if (url.startsWith(RELAY)) return relay(new Request(url, i));
    return slackApi(url, i);
  }) as typeof globalThis.fetch;

  let authorizeUrl = "";
  /** The user's browser: Slack's screen, "Allow", then the relay's redirect back home. */
  const openBrowser = (href: string) => {
    authorizeUrl = href;
    const u = new URL(href);
    const back = new URL(u.searchParams.get("redirect_uri")!);
    back.searchParams.set("state", u.searchParams.get("state")!);
    if (opts.deny) back.searchParams.set("error", "access_denied");
    else back.searchParams.set("code", "code-123");
    void relay(new Request(back)).then((r) => globalThis.fetch(r.headers.get("location")!));
  };
  return { fetch, openBrowser, slackCalls, authorizeUrl: () => authorizeUrl };
}

describe("npx @saugat2002/feedback-widget init", () => {
  it("connects a Next.js project in one go", async () => {
    const cwd = await project({
      "package.json": JSON.stringify({ dependencies: { next: "16.0.0" } }),
      "tsconfig.json": "{}",
      "app/page.tsx": "",
      ".env.local": "DATABASE_URL=postgres://x\nSLACK_CHANNEL_ID=COLD\n",
      ".gitignore": "node_modules\n",
    });
    const w = world();
    const lines: string[] = [];
    const asked: string[] = [];
    const result = await init({
      cwd,
      clientId: "111.222",
      relayUrl: RELAY,
      fetch: w.fetch,
      openBrowser: w.openBrowser,
      log: (l) => lines.push(l),
      confirm: async (q) => (asked.push(q), q.startsWith("Send a test")),
    });

    const auth = new URL(w.authorizeUrl());
    expect(auth.origin + auth.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(auth.searchParams.get("scope")).toBe(SCOPES.join(","));
    expect(auth.searchParams.get("redirect_uri")).toBe(`${RELAY}/callback`);
    expect(parseState(auth.searchParams.get("state")!)).not.toBeNull();

    expect(result).toMatchObject({ team: "Acme", channel: "#feedback", channelId: "CFEED" });
    expect(await readFile(join(cwd, ".env.local"), "utf8")).toBe(
      "DATABASE_URL=postgres://x\nSLACK_CHANNEL_ID=CFEED\nSLACK_BOT_TOKEN=xoxb-new\n",
    );
    expect((await stat(join(cwd, ".env.local"))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(cwd, ".gitignore"), "utf8")).toBe("node_modules\n.env.local\n");
    expect(await readFile(join(cwd, "app/api/feedback/route.ts"), "utf8")).toBe(
      'export { POST } from "@saugat2002/feedback-widget/next";\n',
    );

    const exchange = w.slackCalls.find((c) => c.method === "oauth.v2.access")!;
    expect(exchange.auth).toBe(`Basic ${btoa("111.222:shh")}`);
    expect(exchange.body).toEqual({ code: "code-123", redirect_uri: `${RELAY}/callback` });
    expect(w.slackCalls.map((c) => c.method)).toEqual(["oauth.v2.access", "conversations.join", "chat.postMessage"]);
    expect(w.slackCalls[1]).toMatchObject({ auth: "Bearer xoxb-new", body: { channel: "CFEED" } });
    expect(asked).toEqual([
      "Also keep screenshots in your own S3 bucket (or R2, MinIO)?",
      "Send a test message to #feedback?",
    ]); // no database question: the project has no database driver
    expect(lines.join("\n")).not.toContain("xoxb-new"); // the token is never printed
  });

  it("sends nothing to the channel unless the user says yes, and handles other servers", async () => {
    const cwd = await project({ "package.json": JSON.stringify({ dependencies: { express: "5" } }) });
    const w = world({ joinError: "method_not_supported_for_channel_type" });
    const lines: string[] = [];
    await init({
      cwd,
      clientId: "111.222",
      relayUrl: RELAY,
      fetch: w.fetch,
      openBrowser: w.openBrowser,
      log: (l) => lines.push(l),
      confirm: async () => false,
    });
    expect(w.slackCalls.map((c) => c.method)).toEqual(["oauth.v2.access", "conversations.join", "auth.test"]);
    expect(await readFile(join(cwd, ".env"), "utf8")).toBe("SLACK_BOT_TOKEN=xoxb-new\nSLACK_CHANNEL_ID=CFEED\n");
    expect(lines.join("\n")).toContain("/invite @feedback");
    // A CommonJS JavaScript project: an .mjs file, since the package is ES modules only.
    expect(await readFile(join(cwd, "feedback.mjs"), "utf8")).toContain(
      "export const feedback = toNodeHandler(createFeedbackHandler());",
    );
    expect(lines.join("\n")).toContain('import { feedback } from "./feedback.mjs";\n  app.post("/api/feedback", feedback);');
  });

  it("asks about S3 and the project's database, and writes them into the Next.js route", async () => {
    const cwd = await project({
      "package.json": JSON.stringify({ dependencies: { next: "16.0.0", pg: "8" } }),
      "tsconfig.json": "{}",
      "src/app/page.tsx": "",
      ".env.local": "DATABASE_URL=postgres://x\n",
    });
    const w = world();
    const lines: string[] = [];
    const asked: string[] = [];
    const result = await init({
      cwd,
      clientId: "1",
      relayUrl: RELAY,
      fetch: w.fetch,
      openBrowser: w.openBrowser,
      log: (l) => lines.push(l),
      confirm: async (q) => (asked.push(q), !q.startsWith("Send a test")),
    });
    expect(asked).toEqual([
      "Also keep screenshots in your own S3 bucket (or R2, MinIO)?",
      "Also save each feedback in your Postgres database?",
      "Send a test message to #feedback?",
    ]);
    expect(result.routeFile).toBe(join(cwd, "src/app/api/feedback/route.ts"));
    expect(await readFile(result.routeFile!, "utf8")).toBe(
      'import { createFeedbackHandler } from "@saugat2002/feedback-widget/server";\n' +
        'import { s3Screenshots } from "@saugat2002/feedback-widget/s3";\n' +
        'import { postgresFeedback } from "@saugat2002/feedback-widget/postgres";\n\n' +
        "// Slack: SLACK_BOT_TOKEN and SLACK_CHANNEL_ID. Options: see the package README.\n" +
        "export const POST = createFeedbackHandler({\n" +
        "  saveScreenshot: s3Screenshots(), // FEEDBACK_S3_BUCKET, AWS_REGION, AWS keys\n" +
        "  saveFeedback: postgresFeedback(), // DATABASE_URL\n" +
        "});\n",
    );
    // DATABASE_URL is already there; the S3 settings are left as comments to fill in.
    expect(await readFile(join(cwd, ".env.local"), "utf8")).toBe(
      "DATABASE_URL=postgres://x\nSLACK_BOT_TOKEN=xoxb-new\nSLACK_CHANNEL_ID=CFEED\n" +
        "# FEEDBACK_S3_BUCKET=my-bucket\n# AWS_REGION=us-east-1\n# AWS_ACCESS_KEY_ID=\n# AWS_SECRET_ACCESS_KEY=\n",
    );
    const out = lines.join("\n");
    expect(out).toContain("Fill in FEEDBACK_S3_BUCKET, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY in .env.local");
    expect(out).toContain("npm install @aws-sdk/client-s3"); // pg is installed already
    expect(out).not.toMatch(/install @aws-sdk\/client-s3 pg/);
  });

  it("writes a Fastify file with MongoDB, for the project's package manager", async () => {
    const cwd = await project({
      "package.json": JSON.stringify({ type: "module", dependencies: { fastify: "5", mongoose: "8" } }),
      "tsconfig.json": "{}",
      "src/index.ts": "",
      "pnpm-lock.yaml": "",
    });
    const w = world();
    const lines: string[] = [];
    await init({
      cwd,
      clientId: "1",
      relayUrl: RELAY,
      fetch: w.fetch,
      openBrowser: w.openBrowser,
      log: (l) => lines.push(l),
      confirm: async (q) => q.includes("database"),
    });
    expect(await readFile(join(cwd, "src/feedback.ts"), "utf8")).toContain(
      'import { createFeedbackHandler, fastifyFeedback } from "@saugat2002/feedback-widget/server";\n' +
        'import { mongoFeedback } from "@saugat2002/feedback-widget/mongodb";',
    );
    expect(await readFile(join(cwd, "src/feedback.ts"), "utf8")).toContain(
      "export const feedback = fastifyFeedback(createFeedbackHandler({\n  saveFeedback: mongoFeedback(), // MONGODB_URI\n}));",
    );
    expect(await readFile(join(cwd, ".env"), "utf8")).toContain("# MONGODB_URI=mongodb://localhost:27017/myapp\n");
    const out = lines.join("\n");
    expect(out).toContain("pnpm add mongodb"); // mongoose alone isn't the driver the saver imports
    expect(out).toContain('import { feedback } from "./feedback.js";\n  app.register(feedback);');
  });

  it("never overwrites a file that's already there", async () => {
    const cwd = await project({
      "package.json": JSON.stringify({ type: "module", dependencies: { koa: "3" } }),
      "feedback.js": "// mine\n",
    });
    const w = world();
    const lines: string[] = [];
    const result = await init({ cwd, clientId: "1", relayUrl: RELAY, fetch: w.fetch, openBrowser: w.openBrowser, log: (l) => lines.push(l) });
    expect(result.routeFile).toBeNull();
    expect(await readFile(join(cwd, "feedback.js"), "utf8")).toBe("// mine\n");
    expect(lines.join("\n")).toContain("feedback.js already exists; left it as it is.");
    expect(lines.join("\n")).toContain('router.post("/api/feedback", feedback);');
  });

  it("stops cleanly when the user cancels on Slack", async () => {
    const cwd = await project({ "package.json": "{}" });
    const w = world({ deny: true });
    await expect(
      init({ cwd, clientId: "1", relayUrl: RELAY, fetch: w.fetch, openBrowser: w.openBrowser, log: () => {} }),
    ).rejects.toThrow(/cancelled/);
    expect(w.slackCalls).toEqual([]);
  });

  it("gives up after the timeout", async () => {
    const cwd = await project({ "package.json": "{}" });
    await expect(
      init({ cwd, clientId: "1", relayUrl: RELAY, openBrowser: () => {}, log: () => {}, timeoutMs: 50 }),
    ).rejects.toThrow(/Timed out/);
  });
});

describe("relay", () => {
  const relay = createSlackRelay({ clientId: "1", clientSecret: "s", redirectUri: `${RELAY}/callback`, fetch: (async () =>
    Response.json({ ok: false, error: "invalid_code" })) as unknown as typeof fetch });

  it("only sends the browser back to this computer", async () => {
    const ok = await relay(new Request(`${RELAY}/callback?code=abc&state=53682.${"n".repeat(32)}`));
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe(`http://127.0.0.1:53682/callback?code=abc&state=53682.${"n".repeat(32)}`);
    for (const state of ["evil.com.xxxxxxxxxxxxxxxxxxxx", "80.xxxxxxxxxxxxxxxxxxxx", "99999.xxxxxxxxxxxxxxxxxxxx", ""]) {
      expect((await relay(new Request(`${RELAY}/callback?code=abc&state=${state}`))).status).toBe(400);
    }
  });

  it("refuses bad codes and passes on Slack's refusal", async () => {
    const post = (body: unknown) => relay(new Request(`${RELAY}/exchange`, { method: "POST", body: JSON.stringify(body) }));
    expect((await post({ code: "<script>" })).status).toBe(400);
    const res = await post({ code: "code-1234567" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_code" });
  });
});

describe("env and gitignore", () => {
  it("replaces keys and keeps the rest", async () => {
    const cwd = await project({ ".env": "A=1\nexport SLACK_BOT_TOKEN=old\n" });
    await upsertEnv(join(cwd, ".env"), { SLACK_BOT_TOKEN: "new" });
    expect(await readFile(join(cwd, ".env"), "utf8")).toBe("A=1\nSLACK_BOT_TOKEN=new\n");
  });

  it("leaves .gitignore alone when it already covers the file", async () => {
    const cwd = await project({ ".gitignore": ".env*\n" });
    expect(await ensureIgnored(cwd, ".env.local")).toBe(false);
    expect(await readFile(join(cwd, ".gitignore"), "utf8")).toBe(".env*\n");
  });
});
