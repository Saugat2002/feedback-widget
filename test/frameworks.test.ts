// Real Express, Fastify and Koa servers on a free port, sent the widget's multipart form.
import { createServer, type Server } from "node:http";

import express from "express";
import Fastify from "fastify";
import Koa from "koa";
import { afterEach, describe, expect, it } from "vitest";

import { createFeedbackHandler, fastifyFeedback, toKoaMiddleware, toNodeHandler, type Feedback } from "../src/server";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

function handler() {
  const got: Feedback[] = [];
  const handle = createFeedbackHandler({ onFeedback: (f) => void got.push(f), rateLimit: false });
  return { got, handle };
}

async function listen(server: Server) {
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  stops.push(() => new Promise((ok) => server.close(ok)));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

async function send(base: string, path = "/api/feedback") {
  const body = new FormData();
  body.set("message", "The total is wrong");
  body.set("type", "Bug");
  body.set("screenshot", new Blob([PNG], { type: "image/png" }), "shot.png");
  return fetch(`${base}${path}`, { method: "POST", body });
}

function expectSaved(got: Feedback[]) {
  expect(got).toHaveLength(1);
  expect(got[0]).toMatchObject({ message: "The total is wrong", type: "Bug" });
  expect(got[0]!.screenshot?.bytes).toEqual(PNG);
}

describe("framework helpers", () => {
  it("Express, with a JSON body parser in front", async () => {
    const { got, handle } = handler();
    const app = express();
    app.use(express.json()); // leaves multipart alone
    app.post("/api/feedback", toNodeHandler(handle));
    const res = await send(await listen(createServer(app)));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expectSaved(got);
  });

  it("Fastify, without touching the app's other routes", async () => {
    const { got, handle } = handler();
    const app = Fastify();
    await app.register(fastifyFeedback(handle));
    app.post("/other", async (req) => ({ type: typeof req.body }));
    await app.listen({ port: 0, host: "127.0.0.1" });
    stops.push(() => app.close());
    const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;

    const res = await send(base);
    expect(res.status).toBe(200);
    expectSaved(got);
    // A multipart POST elsewhere still gets Fastify's own "no parser" answer.
    const other = await send(base, "/other");
    expect(other.status).toBe(415);
  });

  it("Koa", async () => {
    const { got, handle } = handler();
    const app = new Koa();
    const feedback = toKoaMiddleware(handle);
    app.use(async (ctx, next) => (ctx.path === "/api/feedback" ? feedback(ctx) : next()));
    const res = await send(await listen(createServer(app.callback())));
    expect(res.status).toBe(200);
    expectSaved(got);
  });

  it("passes refusals through as JSON", async () => {
    const handle = createFeedbackHandler({ onFeedback: () => {}, rateLimit: false });
    const app = new Koa();
    app.use(toKoaMiddleware(handle));
    const base = await listen(createServer(app.callback()));
    const res = await fetch(`${base}/api/feedback`, { method: "POST", body: new FormData() });
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });
});
