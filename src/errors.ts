/** What to show for a failed POST. Understands `{ error }` (this package's server),
 * `{ detail }` and `{ field: ["…"] }` (Django REST framework), `{ message }`. */
export function errorText(body: unknown, status: number): string {
  if (status === 401 || status === 403) {
    const own = pick(body);
    return own && !/credentials|authenticat|csrf/i.test(own) ? own : "Please sign in to send feedback.";
  }
  if (status === 429) return "Too many messages. Please wait a minute and try again.";
  return pick(body) || (status >= 500 ? "Couldn't send. Please try again later." : `The server answered ${status}.`);
}

function pick(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  for (const key of ["error", "detail", "message"]) if (typeof b[key] === "string") return b[key];
  for (const v of Object.values(b)) {
    if (typeof v === "string") return v;
    if (Array.isArray(v) && typeof v[0] === "string") return v[0];
  }
  return null;
}
