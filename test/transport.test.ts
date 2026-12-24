import { describe, expect, it, vi } from "vitest";

import { failureText, sendFeedback, type Transport } from "../src/transport";

const form = () => {
  const f = new FormData();
  f.set("message", "Hi");
  return f;
};
const endpointOnly: Transport = {
  endpoint: "/api/feedback",
  headers: { "X-Requested-With": "XMLHttpRequest" },
  credentials: "same-origin",
};

describe("sendFeedback", () => {
  it("POSTs to the endpoint with the headers and credentials when there is no onSubmit", async () => {
    const post = vi.fn(async () => new Response(null, { status: 204 }));
    const body = form();
    await sendFeedback(body, endpointOnly, post);
    expect(post).toHaveBeenCalledWith("/api/feedback", {
      method: "POST",
      body,
      headers: { "X-Requested-With": "XMLHttpRequest" },
      credentials: "same-origin",
    });
  });

  it("throws the server's message when the endpoint fails", async () => {
    const post = vi.fn(async () => Response.json({ detail: "Authentication credentials were not provided." }, { status: 401 }));
    await expect(sendFeedback(form(), endpointOnly, post)).rejects.toThrow("Please sign in to send feedback.");
  });

  it("hands the same form to onSubmit and never fetches", async () => {
    const post = vi.fn();
    const onSubmit = vi.fn(async (f: FormData) => f.get("message"));
    const body = form();
    await sendFeedback(body, { ...endpointOnly, onSubmit }, post);
    expect(onSubmit).toHaveBeenCalledWith(body);
    expect(post).not.toHaveBeenCalled();
  });

  it("waits for onSubmit and passes its own error on unchanged", async () => {
    class ApiError extends Error {
      constructor(public status: number) {
        super("Nope");
      }
    }
    const thrown = new ApiError(500);
    const onSubmit = vi.fn(async () => {
      throw thrown;
    });
    await expect(sendFeedback(form(), { ...endpointOnly, onSubmit }, vi.fn())).rejects.toBe(thrown);

    let done = false;
    const slow = () => new Promise<void>((r) => setTimeout(() => ((done = true), r()), 10));
    await sendFeedback(form(), { ...endpointOnly, onSubmit: slow }, vi.fn());
    expect(done).toBe(true);
  });
});

describe("failureText", () => {
  it("shows an error's message, or a generic one", () => {
    expect(failureText(new Error("The screenshot is too big."))).toBe("The screenshot is too big.");
    expect(failureText(new Error(""))).toBe("Couldn't send. Please try again.");
    expect(failureText("boom")).toBe("Couldn't send. Please try again.");
    expect(failureText(undefined)).toBe("Couldn't send. Please try again.");
  });

  it("reads an API client's error with a status like a server answer", () => {
    const withStatus = (message: string, status: number) => Object.assign(new Error(message), { status });
    expect(failureText(withStatus("Authentication credentials were not provided.", 401))).toBe(
      "Please sign in to send feedback.",
    );
    expect(failureText(withStatus("Request was throttled.", 429))).toBe(
      "Too many messages. Please wait a minute and try again.",
    );
    expect(failureText(withStatus("Write a few words first.", 400))).toBe("Write a few words first.");
  });
});
