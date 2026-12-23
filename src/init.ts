/** `npx @saugat2002/feedback-widget init`: "Add to Slack" in the browser, then everything else is done
 * here. The bot joins the channel picked on Slack's screen, SLACK_BOT_TOKEN and
 * SLACK_CHANNEL_ID go into the env file, and a Next.js project gets its route file. */

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join, relative } from "node:path";

import type { SlackInstall } from "./relay";

/** Bot scopes: post, upload the screenshot, join the channel; incoming-webhook is what puts a
 * channel picker on Slack's "Allow" screen. */
export const SCOPES = ["chat:write", "files:write", "channels:join", "incoming-webhook"];

export type InitOptions = {
  cwd: string;
  /** The Slack app's client id (public). */
  clientId: string;
  /** Where the relay runs, e.g. https://relay.example.com/slack (no trailing slash). */
  relayUrl: string;
  openBrowser: (url: string) => void;
  log: (line: string) => void;
  /** Asks a yes/no question; no answer means no. */
  confirm?: (question: string) => Promise<boolean>;
  /** How long to wait for "Allow". Default 5 minutes. */
  timeoutMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
  authorizeUrl?: string;
  slackApi?: string;
};

export type InitResult = {
  team: string;
  channel: string;
  channelId: string;
  envFile: string;
  routeFile: string | null;
};

export async function init(options: InitOptions): Promise<InitResult> {
  const {
    cwd,
    clientId,
    relayUrl,
    openBrowser,
    log,
    confirm,
    timeoutMs = 5 * 60_000,
    fetch: send = globalThis.fetch,
    authorizeUrl = "https://slack.com/oauth/v2/authorize",
    slackApi = "https://slack.com/api",
  } = options;

  // 1. Wait on this computer for Slack's answer, then open "Add to Slack".
  const nonce = randomBytes(24).toString("base64url");
  const waiting = await waitForCode(nonce, timeoutMs);
  const state = `${waiting.port}.${nonce}`;
  const url = new URL(authorizeUrl);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", SCOPES.join(","));
  url.searchParams.set("redirect_uri", `${relayUrl}/callback`);
  url.searchParams.set("state", state);
  log("Opening Slack in your browser. Pick the channel for feedback and press Allow.");
  log(`If it doesn't open, go to:\n  ${url.href}\n`);
  openBrowser(url.href);
  const code = await waiting.code;

  // 2. Swap the one-time code for the bot token (the relay holds the app's secret).
  const res = await send(`${relayUrl}/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const install = (await res.json().catch(() => ({}))) as Partial<SlackInstall> & { error?: string };
  if (!res.ok || !install.token || !install.channelId) {
    throw new Error(`Slack didn't connect (${install.error ?? res.status}). Run init again.`);
  }
  const channel = install.channel || install.channelId;
  log(`Connected to ${install.team || "your workspace"}, channel ${channel}.`);

  // 3. The bot must be in the channel to post and upload there.
  const slack = (method: string, body: object) =>
    send(`${slackApi}/${method}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${install.token}`, "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
    }).then((r) => r.json() as Promise<{ ok: boolean; error?: string }>);
  const joined = await slack("conversations.join", { channel: install.channelId });
  if (!joined.ok && joined.error !== "already_in_channel") {
    // Private channels can't be joined by a bot; someone has to invite it once.
    const me = (await slack("auth.test", {})) as { ok: boolean; user?: string };
    const bot = me.ok && me.user ? `@${me.user}` : "the app";
    log(
      `\nAction needed: ${channel} is private, so the bot can't join it by itself.\n` +
        `  In Slack, open ${channel} and send:  /invite ${bot}\n` +
        `  Feedback can't be posted there until you do.`,
    );
  }

  // 4. Settings into the env file, kept out of git.
  const next = await usesNext(cwd);
  const envName = next ? ".env.local" : ".env";
  const envFile = join(cwd, envName);
  await upsertEnv(envFile, { SLACK_BOT_TOKEN: install.token, SLACK_CHANNEL_ID: install.channelId });
  log(`Saved SLACK_BOT_TOKEN and SLACK_CHANNEL_ID to ${envName}.`);
  if (await ensureIgnored(cwd, envName)) log(`Added ${envName} to .gitignore.`);

  // 5. The server route.
  let routeFile: string | null = null;
  if (next) {
    routeFile = await addNextRoute(cwd);
    if (routeFile) log(`Added the route ${relative(cwd, routeFile)}.`);
    else log("The route app/api/feedback/route already exists; left it as it is.");
  } else {
    log(
      "\nAdd the server route (Express shown; other servers: see the README):\n" +
        '  import { createFeedbackHandler, toNodeHandler } from "@saugat2002/feedback-widget/server";\n' +
        '  app.post("/api/feedback", toNodeHandler(createFeedbackHandler()));',
    );
  }

  // 6. A test message, only when asked for.
  if (confirm && (await confirm(`Send a test message to ${channel}?`))) {
    const sent = await slack("chat.postMessage", {
      channel: install.channelId,
      text: "feedback-widget is connected. Feedback from your site will show up here.",
    });
    log(sent.ok ? "Sent. Check the channel." : `Couldn't send it (${sent.error}).`);
  }

  log(
    "\nLast step, add the widget to your pages:\n" +
      '  React:  import { FeedbackWidget } from "@saugat2002/feedback-widget/react";  then  <FeedbackWidget />\n' +
      '  HTML:   <script src="https://unpkg.com/@saugat2002/feedback-widget" async></script>\n' +
      "Restart your dev server so it reads the new env file.",
  );
  return { team: install.team ?? "", channel, channelId: install.channelId, envFile, routeFile };
}

/** A server on 127.0.0.1 that resolves with the code once Slack (via the relay) sends the
 * browser back with our nonce. */
async function waitForCode(nonce: string, timeoutMs: number) {
  let settle!: { ok: (code: string) => void; fail: (err: Error) => void };
  const code = new Promise<string>((ok, fail) => (settle = { ok, fail }));
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const state = url.searchParams.get("state") ?? "";
    if (state.split(".")[1] !== nonce) {
      res.writeHead(400, { "Content-Type": "text/html" }).end(done("This answer isn't for this setup. Ignored it."));
      return;
    }
    const error = url.searchParams.get("error");
    const value = url.searchParams.get("code");
    if (error || !value) {
      res.writeHead(200, { "Content-Type": "text/html" }).end(done("Slack wasn't connected. You can close this tab."));
      settle.fail(new Error(error === "access_denied" ? "You cancelled on Slack." : `Slack said: ${error}`));
    } else {
      res.writeHead(200, { "Content-Type": "text/html" }).end(done("Connected to Slack. You can close this tab."));
      settle.ok(value);
    }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  const timer = setTimeout(() => settle.fail(new Error("Timed out waiting for Slack. Run init again.")), timeoutMs);
  const finish = () => {
    clearTimeout(timer);
    server.close();
  };
  code.then(finish, finish);
  return { port, code };
}

function done(text: string) {
  return `<!doctype html><meta charset="utf-8"><title>feedback-widget</title><body style="font:16px system-ui;max-width:520px;margin:15vh auto;padding:0 20px"><p>${text}</p>`;
}

async function usesNext(cwd: string) {
  try {
    const pkg = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
    return Boolean(pkg.dependencies?.next || pkg.devDependencies?.next);
  } catch {
    return false;
  }
}

/** Sets these keys in a dotenv file, replacing old values and keeping everything else. */
export async function upsertEnv(file: string, values: Record<string, string>) {
  const old = existsSync(file) ? await readFile(file, "utf8") : "";
  const lines = old ? old.replace(/\n$/, "").split("\n") : [];
  for (const [key, value] of Object.entries(values)) {
    const at = lines.findIndex((l) => new RegExp(`^\\s*(export\\s+)?${key}\\s*=`).test(l));
    if (at >= 0) lines[at] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
  }
  await writeFile(file, `${lines.join("\n")}\n`, { mode: 0o600 });
  await chmod(file, 0o600).catch(() => {});
}

/** Adds `name` to .gitignore unless a line already covers it. True when it added it. */
export async function ensureIgnored(cwd: string, name: string): Promise<boolean> {
  const file = join(cwd, ".gitignore");
  const text = existsSync(file) ? await readFile(file, "utf8") : "";
  const local = name.endsWith(".local");
  const covers = (p: string) => p === name || p === ".env*" || (local && (p === "*.local" || p === ".env*.local"));
  const covered = text.split("\n").some((l) => covers(l.trim().replace(/^\//, "")));
  if (covered) return false;
  await writeFile(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${name}\n`);
  return true;
}

async function addNextRoute(cwd: string): Promise<string | null> {
  const appDir = existsSync(join(cwd, "src", "app")) ? join(cwd, "src", "app") : join(cwd, "app");
  const ext = existsSync(join(cwd, "tsconfig.json")) ? "ts" : "js";
  const dir = join(appDir, "api", "feedback");
  if (["ts", "js", "tsx", "jsx"].some((e) => existsSync(join(dir, `route.${e}`)))) return null;
  await mkdir(dir, { recursive: true });
  const file = join(dir, `route.${ext}`);
  await writeFile(file, 'export { POST } from "@saugat2002/feedback-widget/next";\n');
  return file;
}
