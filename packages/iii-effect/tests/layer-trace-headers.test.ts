// A worker on `layer()`, payloads on (where the SDK's helpers used to patch `fetch`), invoked
// with a caller's trace context and baggage, as a call an agent's turn led to arrives. Its handler
// sends one request with a plain `fetch` and one with Effect's client to a host on loopback: neither
// carries a trace header. trace-headers.test.ts shows each client would send them without the seam.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";

import { Effect, Predicate } from "effect";
import { HttpClient } from "effect/http";
import { onTestFinished, test } from "vitest";

import { answerThroughLayer } from "./engine-stand-in.ts";

delete process.env.III_DISABLE_TRACE_PAYLOADS;

const TRACE_HEADERS = /^(?:traceparent|tracestate|b3|x-b3-.*|baggage)$/u;
const CALLER = {
  baggage: "iii.session.name=a%20title,iii.tag.message=a%20person's%20words",
  traceparent: "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01",
};

test("a worker's requests out carry none of its caller's trace context", async () => {
  const received: IncomingHttpHeaders[] = [];
  const host = createServer((request, response) => {
    received.push(request.headers);
    response.end("ok");
  });
  onTestFinished(() => {
    host.close();
  });
  host.listen(0, "127.0.0.1");
  await once(host, "listening");
  const address = host.address();
  assert.ok(address !== null && !Predicate.isString(address));
  const url = `http://127.0.0.1:${address.port}/`;

  const { answer } = await answerThroughLayer(
    () =>
      Effect.gen(function* sendBoth() {
        yield* Effect.promise(async () => {
          const plain = await fetch(url);
          return await plain.text();
        });
        const client = yield* HttpClient.HttpClient;
        yield* client
          .get(url)
          .pipe(Effect.flatMap((response) => response.text));
        return "sent";
      }).pipe(Effect.orDie),
    CALLER
  );

  assert.deepEqual(answer, { greeting: "sent" });
  assert.equal(received.length, 2);
  assert.deepEqual(
    received.map((headers) =>
      Object.keys(headers).filter((name) => TRACE_HEADERS.test(name))
    ),
    [[], []]
  );
});
