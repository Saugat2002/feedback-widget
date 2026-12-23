import { describe, expect, it, vi } from "vitest";

import { postgresFeedback } from "../src/postgres";
import { createFeedbackHandler, FeedbackError } from "../src/server";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function post(fields: Record<string, string | Blob>) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request("http://site.test/api/feedback", { method: "POST", body });
}

function fakePool() {
  const queries: { sql: string; params?: unknown[] }[] = [];
  return { queries, pool: { query: vi.fn(async (sql: string, params?: unknown[]) => void queries.push({ sql, params })) } };
}

describe("postgresFeedback", () => {
  it("makes the table once and saves each feedback as one JSON row, without the image", async () => {
    const { queries, pool } = fakePool();
    const handle = createFeedbackHandler({
      saveScreenshot: () => "s3://b/feedback/1.png",
      saveFeedback: postgresFeedback({ pool: pool as never }),
    });
    const shot = new Blob([PNG], { type: "image/png" });
    for (const message of ["first", "second"]) {
      const res = await handle(post({ message, screenshot: shot, page: "https://site.test/a", extra: '{"plan":"pro"}' }));
      expect(res.status).toBe(200);
    }
    expect(queries.filter((q) => q.sql.includes("create table if not exists feedback_widget"))).toHaveLength(1);
    const rows = queries.filter((q) => q.sql.startsWith("insert")).map((q) => JSON.parse(String(q.params![0])));
    expect(rows.map((r) => r.message)).toEqual(["first", "second"]);
    expect(rows[0]).toMatchObject({
      page: "https://site.test/a",
      extra: { plan: "pro" },
      screenshotType: "image/png",
      screenshotUrl: "s3://b/feedback/1.png",
    });
    expect(rows[0]).not.toHaveProperty("screenshot");
    expect(rows[0].receivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("check runs before anything is stored and can refuse", async () => {
    const { queries, pool } = fakePool();
    const saveScreenshot = vi.fn(() => "s3://b/x.png");
    const handle = createFeedbackHandler({
      check: () => {
        throw new FeedbackError("Please sign in.", 401);
      },
      saveScreenshot,
      saveFeedback: postgresFeedback({ pool: pool as never }),
    });
    const res = await handle(post({ message: "x", screenshot: new Blob([PNG], { type: "image/png" }) }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Please sign in." });
    expect(saveScreenshot).not.toHaveBeenCalled();
    expect(queries).toHaveLength(0);
  });

  it("check can fill in the sender, and the row has it", async () => {
    const { queries, pool } = fakePool();
    const handle = createFeedbackHandler({
      check: (f) => void (f.email = "from-session@example.com"),
      saveFeedback: postgresFeedback({ pool: pool as never, createTable: false, table: "app.feedback" }),
    });
    await handle(post({ message: "x", email: "typed@example.com" }));
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toBe("insert into app.feedback (data) values ($1)");
    expect(JSON.parse(String(queries[0]!.params![0])).email).toBe("from-session@example.com");
  });

  it("a failed insert fails the request; the table is tried again next time", async () => {
    let fail = true;
    const pool = {
      query: vi.fn(async () => {
        if (fail) throw new Error("connection refused");
      }),
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const handle = createFeedbackHandler({ saveFeedback: postgresFeedback({ pool: pool as never }) });
    expect((await handle(post({ message: "x" }))).status).toBe(502);
    fail = false;
    expect((await handle(post({ message: "x" }))).status).toBe(200);
    expect(pool.query).toHaveBeenCalledTimes(3); // create (failed), create, insert
  });

  it("refuses table names that aren't plain names", () => {
    expect(() => postgresFeedback({ pool: {} as never, table: "x; drop table users" })).toThrow(/plain table name/);
  });
});

// Against a real database: FEEDBACK_TEST_DATABASE_URL=postgres://… npx vitest run
const url = process.env.FEEDBACK_TEST_DATABASE_URL;
describe.skipIf(!url)("postgresFeedback on a real database", () => {
  it("creates the table and the JSON is queryable", async () => {
    const pg = (await import("pg")).default;
    const pool = new pg.Pool({ connectionString: url });
    const table = `feedback_widget_test_${Date.now()}`;
    try {
      const handle = createFeedbackHandler({ saveFeedback: postgresFeedback({ pool, table }) });
      expect((await handle(post({ message: "it's \"quoted\" ✓", extra: '{"n":1}' }))).status).toBe(200);
      const { rows } = await pool.query(`select data->>'message' as m, data->'extra'->>'n' as n, created_at from ${table}`);
      expect(rows).toHaveLength(1);
      expect(rows[0].m).toBe('it\'s "quoted" ✓');
      expect(rows[0].n).toBe("1");
    } finally {
      await pool.query(`drop table if exists ${table}`);
      await pool.end();
    }
  });
});

describe("Slack after saving", () => {
  it("a Slack failure after the feedback is saved is logged, not shown", async () => {
    const { queries, pool } = fakePool();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi.fn(async () => Response.json({ ok: false, error: "channel_not_found" }));
    const handle = createFeedbackHandler({
      slack: { token: "xoxb-test", channel: "C1" },
      fetch: fetch as never,
      saveFeedback: postgresFeedback({ pool: pool as never, createTable: false }),
    });
    expect((await handle(post({ message: "x" }))).status).toBe(200);
    expect(queries).toHaveLength(1);
    expect(fetch).toHaveBeenCalled();
    expect(String(log.mock.calls.at(-1))).toContain("channel_not_found");
  });
});
