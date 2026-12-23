import { PutObjectCommand } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";

import { s3Screenshots } from "../src/s3";
import { createFeedbackHandler } from "../src/server";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const SLACK = { token: "xoxb-test", channel: "C123" };

function post(fields: Record<string, string | Blob>) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request("http://site.test/api/feedback", { method: "POST", body });
}

function fakeSlack() {
  const bodies: string[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    const u = String(url);
    if (u.startsWith("https://files.slack.test/")) return new Response("OK");
    bodies.push(String(init.body));
    if (u.endsWith("files.getUploadURLExternal")) {
      return Response.json({ ok: true, upload_url: "https://files.slack.test/up/1", file_id: "F1" });
    }
    return Response.json({ ok: true });
  });
  return { bodies, fetch: fetch as unknown as typeof globalThis.fetch };
}

describe("s3Screenshots", () => {
  it("puts the screenshot in the bucket, private, and Slack names where it went", async () => {
    const send = vi.fn(async () => ({}));
    const slack = fakeSlack();
    const handle = createFeedbackHandler({
      slack: SLACK,
      fetch: slack.fetch,
      saveScreenshot: s3Screenshots({ bucket: "my-bucket", client: { send } as never }),
    });
    const res = await handle(post({ message: "See this", screenshot: new Blob([PNG], { type: "image/png" }) }));
    expect(res.status).toBe(200);
    const command = (send.mock.calls[0] as unknown[])[0] as PutObjectCommand;
    expect(command).toBeInstanceOf(PutObjectCommand);
    const { Bucket, Key, Body, ContentType, ACL } = command.input;
    expect(Bucket).toBe("my-bucket");
    expect(Key).toMatch(/^feedback\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.png$/);
    expect(Body).toEqual(PNG);
    expect(ContentType).toBe("image/png");
    expect(ACL).toBeUndefined(); // never public-read
    const comment = JSON.parse(slack.bodies.at(-1)!).initial_comment as string;
    expect(comment).toContain(`*Saved at:* s3://my-bucket/${Key}`);
  });

  it("links through publicUrl when one is given", async () => {
    const save = s3Screenshots({
      bucket: "b",
      prefix: "fb/",
      publicUrl: "https://files.example.com/",
      client: { send: async () => ({}) } as never,
    });
    const url = await save({ bytes: PNG, type: "image/png" }, { receivedAt: new Date() } as never);
    expect(url).toMatch(/^https:\/\/files\.example\.com\/fb\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.png$/);
  });

  it("a failed upload fails the request and nothing reaches Slack", async () => {
    const slack = fakeSlack();
    const handle = createFeedbackHandler({
      slack: SLACK,
      fetch: slack.fetch,
      saveScreenshot: s3Screenshots({
        bucket: "b",
        client: { send: async () => Promise.reject(new Error("AccessDenied")) } as never,
      }),
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handle(post({ message: "x", screenshot: new Blob([PNG], { type: "image/png" }) }));
    expect(res.status).toBe(502);
    expect(slack.fetch).not.toHaveBeenCalled();
  });

  it("feedback without a screenshot doesn't touch the bucket", async () => {
    const send = vi.fn();
    const slack = fakeSlack();
    const handle = createFeedbackHandler({
      slack: SLACK,
      fetch: slack.fetch,
      saveScreenshot: s3Screenshots({ bucket: "b", client: { send } as never }),
    });
    expect((await handle(post({ message: "hi" }))).status).toBe(200);
    expect(send).not.toHaveBeenCalled();
  });

  it("needs a bucket", () => {
    vi.stubEnv("FEEDBACK_S3_BUCKET", "");
    expect(() => s3Screenshots()).toThrow(/FEEDBACK_S3_BUCKET/);
    vi.unstubAllEnvs();
  });
});
