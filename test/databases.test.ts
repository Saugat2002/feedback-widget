import { describe, expect, it, vi } from "vitest";

import { mongoFeedback } from "../src/mongodb";
import { mysqlFeedback } from "../src/mysql";
import { createFeedbackHandler } from "../src/server";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function post(message: string) {
  const body = new FormData();
  body.set("message", message);
  body.set("type", "Idea");
  body.set("page", "https://site.test/a");
  body.set("screenshot", new Blob([PNG], { type: "image/png" }));
  return new Request("http://site.test/api/feedback", { method: "POST", body });
}

const shot = () => "s3://b/feedback/1.png";

describe("mysqlFeedback", () => {
  it("makes the table once and saves one JSON row per feedback, without the image", async () => {
    const queries: { sql: string; params?: unknown[] }[] = [];
    const pool = { query: vi.fn(async (sql: string, params?: unknown[]) => void queries.push({ sql, params })) };
    const handle = createFeedbackHandler({ saveScreenshot: shot, saveFeedback: mysqlFeedback({ pool: pool as never }) });
    for (const m of ["first", "second"]) expect((await handle(post(m))).status).toBe(200);
    expect(queries.filter((q) => q.sql.includes("create table if not exists feedback_widget"))).toHaveLength(1);
    const rows = queries.filter((q) => q.sql.startsWith("insert")).map((q) => JSON.parse(String(q.params![0])));
    expect(rows.map((r) => r.message)).toEqual(["first", "second"]);
    expect(rows[0]).toMatchObject({ type: "Idea", screenshotUrl: "s3://b/feedback/1.png" });
    expect(rows[0]).not.toHaveProperty("screenshot");
  });

  it("refuses odd table names and a missing connection", () => {
    expect(() => mysqlFeedback({ table: "x; drop table y", pool: {} as never })).toThrow(/plain table name/);
    vi.stubEnv("FEEDBACK_DATABASE_URL", "");
    vi.stubEnv("DATABASE_URL", "");
    expect(() => mysqlFeedback()).toThrow(/DATABASE_URL/);
    vi.unstubAllEnvs();
  });

  const url = process.env.FEEDBACK_TEST_MYSQL_URL;
  it.skipIf(!url)("works against a real MySQL", async () => {
    const mysql = (await import("mysql2/promise")).default;
    const db = mysql.createPool({ uri: url, allowPublicKeyRetrieval: true }); // a local test container without TLS
    await db.query("drop table if exists feedback_widget_test");
    const handle = createFeedbackHandler({
      saveScreenshot: shot,
      saveFeedback: mysqlFeedback({ pool: db, table: "feedback_widget_test" }),
    });
    expect((await handle(post("real mysql"))).status).toBe(200);
    const [rows] = await db.query(
      "select data->>'$.message' as message, data->>'$.type' as type, created_at from feedback_widget_test",
    );
    expect(rows).toMatchObject([{ message: "real mysql", type: "Idea" }]);
    await db.query("drop table feedback_widget_test");
    await db.end();
  });
});

describe("mongoFeedback", () => {
  it("saves one document per feedback with a createdAt date, without the image", async () => {
    const docs: Record<string, unknown>[] = [];
    const collection = { insertOne: vi.fn(async (d: Record<string, unknown>) => void docs.push(d)) };
    const dbFn = vi.fn(() => ({ collection: vi.fn(() => collection) }));
    const handle = createFeedbackHandler({
      saveScreenshot: shot,
      saveFeedback: mongoFeedback({ client: { db: dbFn } as never, database: "app" }),
    });
    for (const m of ["first", "second"]) expect((await handle(post(m))).status).toBe(200);
    expect(dbFn).toHaveBeenCalledTimes(1);
    expect(dbFn).toHaveBeenCalledWith("app");
    expect(docs.map((d) => d.message)).toEqual(["first", "second"]);
    expect(docs[0]).toMatchObject({ type: "Idea", screenshotUrl: "s3://b/feedback/1.png" });
    expect(docs[0]!.createdAt).toBeInstanceOf(Date);
    expect(docs[0]).not.toHaveProperty("screenshot");
  });

  it("needs a connection", () => {
    vi.stubEnv("FEEDBACK_MONGODB_URL", "");
    vi.stubEnv("MONGODB_URI", "");
    expect(() => mongoFeedback()).toThrow(/MONGODB_URI/);
    vi.unstubAllEnvs();
  });

  const url = process.env.FEEDBACK_TEST_MONGODB_URL;
  it.skipIf(!url)("works against a real MongoDB", async () => {
    const { MongoClient } = await import("mongodb");
    const client = new MongoClient(url!);
    const handle = createFeedbackHandler({
      saveScreenshot: shot,
      saveFeedback: mongoFeedback({ client, collection: "feedback_test" }),
    });
    expect((await handle(post("real mongo"))).status).toBe(200);
    const coll = client.db().collection("feedback_test");
    const saved = await coll.find().toArray();
    expect(saved).toMatchObject([{ message: "real mongo", type: "Idea" }]);
    expect(saved[0]!.createdAt).toBeInstanceOf(Date);
    await coll.drop();
    await client.close();
  });
});
