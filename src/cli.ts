/** `npx @saugat2002/feedback-widget init`: connect a project to Slack in one click. */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";

import { init } from "./init";

/** The shared Slack app ("Feedback Widget") and its relay. The env vars point init at your own. */
const SHARED = {
  clientId: "9527734448356.12991083194961",
  relayUrl: "https://feedback-widget-relay.saugat2002.workers.dev/slack",
};

function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    // the URL is printed too
  }
}

async function confirm(question: string) {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`${question} (y/N) `)).trim().toLowerCase();
  rl.close();
  return answer === "y" || answer === "yes";
}

async function main() {
  const [command] = process.argv.slice(2);
  if (command !== "init") {
    console.log("Usage: npx @saugat2002/feedback-widget init   Connect this project to a Slack channel.");
    process.exitCode = command && command !== "--help" && command !== "-h" ? 1 : 0;
    return;
  }
  const clientId = process.env.FEEDBACK_WIDGET_SLACK_CLIENT_ID || SHARED.clientId;
  const relayUrl = (process.env.FEEDBACK_WIDGET_RELAY_URL || SHARED.relayUrl).replace(/\/+$/, "");
  if (!clientId || !relayUrl) {
    console.error(
      "One-click Slack setup isn't configured in this version. Set FEEDBACK_WIDGET_SLACK_CLIENT_ID " +
        "and FEEDBACK_WIDGET_RELAY_URL, or set SLACK_BOT_TOKEN and SLACK_CHANNEL_ID by hand (see the README).",
    );
    process.exitCode = 1;
    return;
  }
  try {
    await init({ cwd: process.cwd(), clientId, relayUrl, openBrowser, confirm, log: (l) => console.log(l) });
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

void main();
