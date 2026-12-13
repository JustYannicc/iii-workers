import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Tracer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

import {
  everyQueryValueRedacted,
  queryRedaction,
} from "../src/query-redaction.ts";

const URL_WITH_SEARCH =
  "https://example.com/v1/search?q=secret-words&pageSize=20";

interface Sent {
  /** Every attribute the client set on a span, as `key=value`. */
  readonly attributes: string[];
  /** What a failed request's error says. */
  failure?: string;
}

/** Send one GET through Effect's fetch client, with a tracer that records each span's attributes. */
const send = async (
  redaction: Layer.Layer<never>,
  answer: () => Promise<Response>
): Promise<Sent> => {
  const sent: Sent = { attributes: [] };
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      const set = span.attribute.bind(span);
      span.attribute = (key, value) => {
        sent.attributes.push(`${key}=${String(value)}`);
        set(key, value);
      };
      return span;
    },
  });
  const client = FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, answer))
  );
  const exit = await Effect.runPromiseExit(
    HttpClient.get(URL_WITH_SEARCH).pipe(
      Effect.flatMap((response) => response.text),
      Effect.withTracer(tracer),
      Effect.provide(Layer.merge(client, redaction))
    )
  );
  if (exit._tag === "Failure") {
    sent.failure = String(exit.cause);
  }
  return sent;
};

/** A fetch that answers on the next turn. */
const answered = async (): Promise<Response> => {
  await Promise.resolve();
  return new Response("{}", { status: 200 });
};
/** A fetch whose request never leaves, as when the host is unreachable. */
const unreachable = async (): Promise<Response> => {
  await Promise.resolve();
  throw new TypeError("fetch failed");
};

await test("without redaction, a plain query value reaches the client span", async () => {
  const sent = await send(Layer.empty, answered);
  assert.ok(
    sent.attributes.some((attribute) => attribute.includes("secret-words")),
    sent.attributes.join("\n")
  );
});

await test("with every query value redacted, ?q=secret-words leaves no secret-words on the span", async () => {
  const sent = await send(everyQueryValueRedacted, answered);
  const text = sent.attributes.join("\n");
  assert.ok(text.includes("url.full="), text);
  assert.equal(text.includes("secret-words"), false, text);
  assert.ok(text.includes("q=REDACTED"), text);
  assert.ok(text.includes("/v1/search"), text);
});

await test("a request that fails keeps the query value out of its error too", async () => {
  const sent = await send(everyQueryValueRedacted, unreachable);
  assert.ok(sent.failure !== undefined, "the request failed");
  assert.equal(sent.failure.includes("secret-words"), false, sent.failure);
  assert.equal(
    sent.attributes.join("\n").includes("secret-words"),
    false,
    sent.attributes.join("\n")
  );
});

await test("queryRedaction redacts in a process with payloads off, and leaves the default otherwise", async () => {
  const before = process.env.III_DISABLE_TRACE_PAYLOADS;
  try {
    process.env.III_DISABLE_TRACE_PAYLOADS = "1";
    const off = await send(queryRedaction, answered);
    assert.equal(off.attributes.join("\n").includes("secret-words"), false);
    process.env.III_DISABLE_TRACE_PAYLOADS = "0";
    const on = await send(queryRedaction, answered);
    assert.ok(on.attributes.join("\n").includes("secret-words"));
  } finally {
    if (before === undefined) {
      delete process.env.III_DISABLE_TRACE_PAYLOADS;
    } else {
      process.env.III_DISABLE_TRACE_PAYLOADS = before;
    }
  }
});
