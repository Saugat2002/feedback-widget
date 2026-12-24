/** Keeps each feedback as one JSON row in MySQL (5.7.8+) or MariaDB (10.2+).
 *
 *   import { createFeedbackHandler } from "@saugat2002/feedback-widget/server";
 *   import { mysqlFeedback } from "@saugat2002/feedback-widget/mysql";
 *   export const POST = createFeedbackHandler({ saveFeedback: mysqlFeedback() });
 *
 * Needs `npm install mysql2`. The table is made on first use if it isn't there:
 *   id bigint auto_increment primary key, created_at timestamp default now, data json not null
 * Query it like: select data->>'$.message' from feedback_widget order by id desc; */
import mysql from "mysql2/promise";

import { feedbackJson, type Feedback } from "./server.js";

export type MysqlFeedbackOptions = {
  /** Default: FEEDBACK_DATABASE_URL, then DATABASE_URL (mysql://user:pass@host:3306/db). */
  uri?: string;
  /** Default "feedback_widget"; may include a database ("app.feedback"). */
  table?: string;
  /** Make the table if it's missing. Default true; false if you manage it in migrations. */
  createTable?: boolean;
  /** Your own pool or connection (shared connections, tests). Default: a new mysql2 pool. */
  pool?: Pick<mysql.Pool, "query">;
};

export function mysqlFeedback(options: MysqlFeedbackOptions = {}) {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const table = options.table ?? "feedback_widget";
  if (!/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/.test(table)) {
    throw new Error(`[feedback-widget] mysqlFeedback: "${table}" isn't a plain table name.`);
  }
  const uri = (options.uri ?? env.FEEDBACK_DATABASE_URL ?? env.DATABASE_URL)?.trim();
  if (!options.pool && !uri) {
    throw new Error("[feedback-widget] mysqlFeedback: set FEEDBACK_DATABASE_URL or DATABASE_URL, or pass `pool`.");
  }
  let pool = options.pool;
  let ready: Promise<unknown> | undefined;

  return async (feedback: Feedback): Promise<void> => {
    pool ??= mysql.createPool({ uri, connectionLimit: 2 });
    if (options.createTable !== false) {
      ready ??= pool
        .query(
          `create table if not exists ${table} (
            id bigint auto_increment primary key,
            created_at timestamp(3) not null default current_timestamp(3),
            data json not null
          )`,
        )
        .catch((err) => {
          ready = undefined; // try again next time
          throw err;
        });
      await ready;
    }
    await pool.query(`insert into ${table} (data) values (?)`, [JSON.stringify(feedbackJson(feedback))]);
  };
}
