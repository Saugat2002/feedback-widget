/** Keeps each feedback as one JSON row in PostgreSQL.
 *
 *   import { createFeedbackHandler } from "@saugat2002/feedback-widget/server";
 *   import { postgresFeedback } from "@saugat2002/feedback-widget/postgres";
 *   export const POST = createFeedbackHandler({ saveFeedback: postgresFeedback() });
 *
 * Needs `npm install pg`. The table is made on first use if it isn't there:
 *   id bigserial primary key, created_at timestamptz default now(), data jsonb not null
 * `data` is `feedbackJson(feedback)`: the message, email, page, title, browser, screen,
 * extra, the screenshot's type and where `saveScreenshot` put it (never the image itself).
 * Query it like: select data->>'message' from feedback_widget order by id desc; */
import pg from "pg";

import { feedbackJson, type Feedback } from "./server.js";

export type PostgresFeedbackOptions = {
  /** Default: FEEDBACK_DATABASE_URL, then DATABASE_URL. */
  connectionString?: string;
  /** Default "feedback_widget"; may include a schema ("app.feedback"). */
  table?: string;
  /** Make the table if it's missing. Default true; false if you manage it in migrations. */
  createTable?: boolean;
  /** Your own pool or client (shared connections, tests). Default: a new pg.Pool. */
  pool?: Pick<pg.Pool, "query">;
};

export function postgresFeedback(options: PostgresFeedbackOptions = {}) {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const table = options.table ?? "feedback_widget";
  if (!/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/.test(table)) {
    throw new Error(`[feedback-widget] postgresFeedback: "${table}" isn't a plain table name.`);
  }
  const connectionString = (options.connectionString ?? env.FEEDBACK_DATABASE_URL ?? env.DATABASE_URL)?.trim();
  if (!options.pool && !connectionString) {
    throw new Error("[feedback-widget] postgresFeedback: set FEEDBACK_DATABASE_URL or DATABASE_URL, or pass `pool`.");
  }
  let pool = options.pool;
  let ready: Promise<unknown> | undefined;

  return async (feedback: Feedback): Promise<void> => {
    pool ??= new pg.Pool({ connectionString, max: 2 });
    if (options.createTable !== false) {
      ready ??= pool
        .query(
          `create table if not exists ${table} (
            id bigserial primary key,
            created_at timestamptz not null default now(),
            data jsonb not null
          )`,
        )
        .catch((err) => {
          ready = undefined; // try again next time
          throw err;
        });
      await ready;
    }
    await pool.query(`insert into ${table} (data) values ($1)`, [JSON.stringify(feedbackJson(feedback))]);
  };
}
