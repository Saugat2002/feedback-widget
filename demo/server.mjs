// Local demo: http://localhost:5179. Feedback is saved to demo/out/ (nothing goes to
// Slack). To try Slack for real, set SLACK_BOT_TOKEN and SLACK_CHANNEL_ID.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createFeedbackHandler, toNodeHandler } from "../dist/server.js";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "out");
const port = Number(process.env.PORT ?? 5179);

const slack =
  process.env.SLACK_BOT_TOKEN && process.env.SLACK_CHANNEL_ID
    ? { token: process.env.SLACK_BOT_TOKEN, channel: process.env.SLACK_CHANNEL_ID }
    : undefined;

const feedback = toNodeHandler(
  createFeedbackHandler({
    slack,
    rateLimit: { max: 20, windowMs: 60_000 },
    async onFeedback(f) {
      await mkdir(out, { recursive: true });
      const name = f.receivedAt.toISOString().replace(/[:.]/g, "-");
      const { screenshot, ...rest } = f;
      await writeFile(join(out, `${name}.json`), JSON.stringify(rest, null, 2));
      if (screenshot) await writeFile(join(out, `${name}.${screenshot.type.split("/")[1]}`), screenshot.bytes);
      console.log(`feedback saved: ${name}${screenshot ? " (with screenshot)" : ""}`);
    },
  }),
);

const files = {
  "/": ["index.html", "text/html"],
  "/feedback-widget.iife.js": ["../dist/feedback-widget.iife.js", "text/javascript"],
  // React demo: `npm run demo:react` bundles it first.
  "/react": ["react/index.html", "text/html"],
  "/react/app.js": ["out/react-app.js", "text/javascript"],
};

createServer(async (req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  if (path === "/api/feedback") return feedback(req, res);
  const file = files[path];
  if (!file) {
    res.writeHead(404).end("Not found");
    return;
  }
  res.writeHead(200, { "Content-Type": file[1] });
  res.end(await readFile(join(here, file[0])));
}).listen(port, "127.0.0.1", () => {
  console.log(`demo on http://localhost:${port} (${slack ? "posting to Slack" : "saving to demo/out, no Slack"})`);
});
