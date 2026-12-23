// The Slack relay as a plain Node server (any VPS, Render, Fly, Railway…). Needs:
//   SLACK_CLIENT_ID, SLACK_CLIENT_SECRET   from the Slack app (Basic Information)
//   RELAY_URL   its public address + /slack, e.g. https://relay.example.com/slack
//               (the Slack app's redirect URL is RELAY_URL + /callback)
//   PORT        default 8787
// It logs nothing about requests and stores nothing.
import { createServer } from "node:http";

import { createSlackRelay } from "../dist/relay.js";
import { toNodeHandler } from "../dist/server.js";

const { SLACK_CLIENT_ID, SLACK_CLIENT_SECRET, RELAY_URL, PORT = "8787" } = process.env;
if (!SLACK_CLIENT_ID || !SLACK_CLIENT_SECRET || !RELAY_URL) {
  console.error("Set SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and RELAY_URL.");
  process.exit(1);
}
const relay = toNodeHandler(
  createSlackRelay({
    clientId: SLACK_CLIENT_ID,
    clientSecret: SLACK_CLIENT_SECRET,
    redirectUri: `${RELAY_URL.replace(/\/+$/, "")}/callback`,
  }),
);
createServer((req, res) => {
  relay(req, res).catch(() => res.writeHead(500).end());
}).listen(Number(PORT), () => console.log(`relay on :${PORT}, public at ${RELAY_URL}`));
