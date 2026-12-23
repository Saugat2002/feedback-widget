// The Slack relay as a Cloudflare Worker (free plan is plenty). From this folder:
//   npx wrangler login
//   npx wrangler deploy
//   npx wrangler secret put SLACK_CLIENT_ID
//   npx wrangler secret put SLACK_CLIENT_SECRET
// The Slack app's redirect URL is then https://<worker address>/slack/callback.
import { createSlackRelay } from "../src/relay";

type Env = { SLACK_CLIENT_ID?: string; SLACK_CLIENT_SECRET?: string };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET) {
      return new Response("Set SLACK_CLIENT_ID and SLACK_CLIENT_SECRET (wrangler secret put).", { status: 503 });
    }
    // The redirect URL Slack was given is this worker's own /slack/callback.
    const redirectUri = new URL("/slack/callback", request.url).href;
    return createSlackRelay({
      clientId: env.SLACK_CLIENT_ID,
      clientSecret: env.SLACK_CLIENT_SECRET,
      redirectUri,
    })(request);
  },
};
