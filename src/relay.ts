/** The small hosted part of `npx @saugat2002/feedback-widget init`'s "Add to Slack": it holds the Slack
 * app's client secret, which can't ship inside a public package, and stores nothing.
 *
 *   GET  …/callback  Slack sends the browser here after "Allow". Passes the one-time code on
 *                    to the CLI waiting on http://127.0.0.1:<port> (the port is in `state`).
 *   POST …/exchange  The CLI sends the code; the relay swaps it with Slack for the bot token
 *                    (oauth.v2.access) and returns it in the response body, never in a URL.
 *
 * Anyone can run their own: make a Slack app from slack-app-manifest.json, then serve this
 * with its client id and secret. */

export type SlackRelayOptions = {
  clientId: string;
  clientSecret: string;
  /** This relay's public callback URL, exactly as in the Slack app's redirect URLs. */
  redirectUri: string;
  /** For tests. */
  fetch?: typeof fetch;
};

/** What `/exchange` returns to the CLI. */
export type SlackInstall = {
  token: string;
  teamId: string;
  team: string;
  /** The channel picked on Slack's screen. */
  channelId: string;
  channel: string;
  botUserId: string;
};

/** `state` is "<port>.<nonce>": where the CLI waits, and its check against forged replies. */
export function parseState(state: string): { port: number; nonce: string } | null {
  const m = /^(\d{4,5})\.([A-Za-z0-9_-]{16,128})$/.exec(state);
  if (!m) return null;
  const port = Number(m[1]);
  return port >= 1024 && port <= 65535 ? { port, nonce: m[2]! } : null;
}

export function createSlackRelay(options: SlackRelayOptions) {
  const { clientId, clientSecret, redirectUri, fetch: send = globalThis.fetch } = options;

  return async function relay(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname.endsWith("/callback")) {
      const state = parseState(url.searchParams.get("state") ?? "");
      if (!state) {
        return page(400, "This sign-in link isn't valid. Run <code>npx @saugat2002/feedback-widget init</code> again.");
      }
      // Only ever back to this computer: never an open redirect to another site.
      const back = new URL(`http://127.0.0.1:${state.port}/callback`);
      for (const key of ["code", "state", "error"]) {
        const value = url.searchParams.get(key);
        if (value) back.searchParams.set(key, value);
      }
      return new Response(null, {
        status: 302,
        headers: { Location: back.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
      });
    }

    if (request.method === "POST" && url.pathname.endsWith("/exchange")) {
      const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
      const code = body?.code;
      if (typeof code !== "string" || !/^[\w.-]{4,500}$/.test(code)) {
        return Response.json({ error: "invalid_code" }, { status: 400 });
      }
      const res = await send("https://slack.com/api/oauth.v2.access", {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ code, redirect_uri: redirectUri }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        access_token?: string;
        bot_user_id?: string;
        team?: { id?: string; name?: string };
        incoming_webhook?: { channel?: string; channel_id?: string };
      };
      if (!data.ok || !data.access_token) {
        return Response.json({ error: data.error ?? "slack_error" }, { status: 400 });
      }
      const install: SlackInstall = {
        token: data.access_token,
        teamId: data.team?.id ?? "",
        team: data.team?.name ?? "",
        channelId: data.incoming_webhook?.channel_id ?? "",
        channel: data.incoming_webhook?.channel ?? "",
        botUserId: data.bot_user_id ?? "",
      };
      return Response.json(install, { headers: { "Cache-Control": "no-store" } });
    }

    if (request.method === "GET" && (url.pathname === "/" || url.pathname.endsWith("/health"))) {
      return page(200, "feedback-widget Slack relay. Run <code>npx @saugat2002/feedback-widget init</code> in your project.");
    }
    return new Response("Not found", { status: 404 });
  };
}

function page(status: number, html: string) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>feedback-widget</title>` +
      `<body style="font:16px system-ui;max-width:520px;margin:15vh auto;padding:0 20px">${html}</body>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}
