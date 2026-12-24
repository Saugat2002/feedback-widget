/** Keeps each feedback as one document in MongoDB.
 *
 *   import { createFeedbackHandler } from "@saugat2002/feedback-widget/server";
 *   import { mongoFeedback } from "@saugat2002/feedback-widget/mongodb";
 *   export const POST = createFeedbackHandler({ saveFeedback: mongoFeedback() });
 *
 * Needs `npm install mongodb`. Each document is `feedbackJson(feedback)` plus `createdAt`
 * (a Date), in the "feedback" collection of the database named in the connection string. */
import { MongoClient, type Collection } from "mongodb";

import { feedbackJson, type Feedback } from "./server.js";

export type MongoFeedbackOptions = {
  /** Default: FEEDBACK_MONGODB_URL, then MONGODB_URI. */
  url?: string;
  /** Default: the database in the connection string. */
  database?: string;
  /** Default "feedback". */
  collection?: string;
  /** Your own connected client (shared connections, tests). Default: a new MongoClient. */
  client?: Pick<MongoClient, "db">;
};

export function mongoFeedback(options: MongoFeedbackOptions = {}) {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const url = (options.url ?? env.FEEDBACK_MONGODB_URL ?? env.MONGODB_URI)?.trim();
  if (!options.client && !url) {
    throw new Error("[feedback-widget] mongoFeedback: set FEEDBACK_MONGODB_URL or MONGODB_URI, or pass `client`.");
  }
  let collection: Collection | undefined;

  return async (feedback: Feedback): Promise<void> => {
    // The driver connects on first use and keeps the connection.
    collection ??= (options.client ?? new MongoClient(url!, { maxPoolSize: 2 }))
      .db(options.database)
      .collection(options.collection ?? "feedback");
    await collection.insertOne({ ...feedbackJson(feedback), createdAt: new Date() });
  };
}
