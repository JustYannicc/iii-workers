import assert from "node:assert/strict";

import { Redacted } from "effect";
import { test } from "vitest";

import { observeClaudeFallback } from "../src/team/claude-observation.ts";
import { activeDispatches } from "../src/team/dispatch-attempt.ts";
import { statusHolder } from "../src/team/runtime.ts";
import { sonnet } from "./claude-routes.ts";

const ticket = {
  id: "ticket",
  account: "one",
  provider: "claude",
  model: sonnet,
};
const path = "/v1/messages";
const body = Buffer.from("{}");
const proof = Redacted.make("opaque");
const continuous = () => true;
const completedPauses = () => 2;

test.each(["application/json", "text/event-stream"])(
  "%s dispatch starts immediately and passes the response through untouched",
  async (media) => {
    const status = statusHolder();
    const active = activeDispatches();
    const { signal } = new AbortController();
    const reply = Promise.withResolvers<Response>();
    let calls = 0;
    const proxy = observeClaudeFallback(
      {
        active,
        completedPauses,
        dispatch: async (...args) => {
          calls += 1;
          assert.equal(args[0], ticket);
          assert.equal(args[1], path);
          assert.equal(args[2], body);
          assert.equal(args[3], signal);
          assert.equal(args[4], proof);
          assert.equal(args[5], continuous);
          return await reply.promise;
        },
      },
      status
    );
    assert.equal(proxy.active, active);
    assert.equal(proxy.completedPauses, completedPauses);
    const pending = proxy.dispatch(
      ticket,
      path,
      body,
      signal,
      proof,
      continuous
    );
    assert.equal(calls, 1);
    assert.equal(status.claudeFallbackObserved, undefined);

    const json = Buffer.from('{"text":"café"}');
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const streamed = media === "text/event-stream";
    const response = new Response(streamed ? stream.readable : json, {
      headers: { "content-type": media },
    });
    reply.resolve(response);
    const received = await pending;
    assert.equal(status.claudeFallbackObserved, true);
    assert.equal(received, response);
    assert.equal(received.bodyUsed, false);
    assert.equal(received.body?.locked, false);
    const bytes = received.arrayBuffer();
    if (streamed) {
      const writer = stream.writable.getWriter();
      await writer.write(Buffer.from("data: "));
      await writer.write(json);
      await writer.write(Buffer.from("\n\n"));
      await writer.close();
    }
    assert.deepEqual(
      Buffer.from(await bytes),
      streamed ? Buffer.from('data: {"text":"café"}\n\n') : json
    );
    assert.equal(calls, 1);
  }
);

test.each([
  { code: 200, fallback: false },
  { code: 429, fallback: false },
  { code: 400, fallback: true },
  { code: 502, fallback: true },
  { code: 503, fallback: true },
])(
  "no confirmation for $code with fallback=$fallback",
  async ({ code, fallback }) => {
    const status = statusHolder();
    const response = new Response(null, { status: code });
    const proxy = observeClaudeFallback(
      { dispatch: async () => await Promise.resolve(response) },
      status
    );
    assert.equal(
      await proxy.dispatch(
        ticket,
        path,
        body,
        undefined,
        fallback ? proof : undefined,
        continuous
      ),
      response
    );
    assert.equal(status.claudeFallbackObserved, undefined);
  }
);

test("a lost response propagates the original error without confirming a fallback", async () => {
  const status = statusHolder();
  const lost = new Error("lost response");
  const proxy = observeClaudeFallback(
    {
      dispatch: async () => await Promise.reject(lost),
    },
    status
  );
  await assert.rejects(
    proxy.dispatch(ticket, path, body, undefined, proof, continuous),
    (error: Error) => error === lost
  );
  assert.equal(status.claudeFallbackObserved, undefined);
});
