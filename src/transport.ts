/** How the widget sends the form: through the app's `onSubmit` when it gives one, else a
 * POST to `endpoint`. */

import { errorText } from "./errors";

/** Sends the widget's form your own way (your API client, with its sign-in refresh and
 * headers). Resolve when it was sent; throw to show an error and keep what was typed. */
export type SubmitFeedback = (form: FormData) => Promise<unknown>;

export type Transport = {
  onSubmit?: SubmitFeedback | null;
  endpoint: string;
  headers: Record<string, string>;
  credentials: RequestCredentials;
};

/** Sends `form`; resolves when it was sent. Throws the app's own error for `onSubmit`, or an
 * Error with the server's message for `endpoint`. */
export async function sendFeedback(form: FormData, t: Transport, post: typeof fetch = fetch): Promise<void> {
  if (t.onSubmit) {
    await t.onSubmit(form);
    return;
  }
  const res = await post(t.endpoint, { method: "POST", body: form, headers: t.headers, credentials: t.credentials });
  if (!res.ok) throw new Error(errorText(await res.json().catch(() => null), res.status));
}

/** What to show the user for a failed send. An error with a numeric `status` (most API
 * clients' errors) reads like a server answer, so 401 says "Please sign in". */
export function failureText(err: unknown): string {
  if (!(err instanceof Error) || !err.message.trim()) return "Couldn't send. Please try again.";
  const status = (err as { status?: unknown }).status;
  return typeof status === "number" ? errorText({ error: err.message }, status) : err.message;
}
