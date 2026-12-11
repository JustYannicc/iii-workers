// The Effect map's outbound HTTP rows on an engine, against the public echo service httpbin.org:
// what `web::fetch` (iii's web worker) accepts and returns, which an `HttpClient` over it would have
// to map, and that `HttpClient` through `FetchHttpClient` inside an invocation carries its trace.
// Prints only the fields it checks: an echo service also reports the address a request came from.
// Exits non-zero on a failed check.
//   III_URL=<engine> node packages/iii-effect-adapters/live/map-http-outbound.ts
import { Effect, Layer, Predicate, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { call, defineFunction, implement, layer, serve } from "iii-effect";

const ECHO = "https://httpbin.org";
const NAME = `effx-http-${process.pid}`;

const webFetch = defineFunction({
  description: "Outbound HTTP with an SSRF guard (iii's web worker).",
  id: "web::fetch",
  input: Schema.Struct({
    body: Schema.optionalKey(Schema.String),
    follow_redirects: Schema.optionalKey(Schema.Boolean),
    headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    max_bytes: Schema.optionalKey(Schema.Int),
    method: Schema.optionalKey(Schema.String),
    response_format: Schema.optionalKey(
      Schema.Literals(["text", "base64", "json"])
    ),
    timeout_ms: Schema.optionalKey(Schema.Int),
    url: Schema.String,
  }),
  output: Schema.Struct({
    body: Schema.optionalKey(Schema.String),
    bytes_truncated: Schema.optionalKey(Schema.Boolean),
    error: Schema.optionalKey(Schema.String),
    headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    json: Schema.optionalKey(Schema.Json),
    ok: Schema.Boolean,
    redirect_chain: Schema.optionalKey(Schema.Array(Schema.String)),
    status: Schema.optionalKey(Schema.Int),
  }),
});

const failures: string[] = [];
const check = (label: string, ok: boolean, detail: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${detail}`);
  if (!ok) {
    failures.push(label);
  }
};

const pick = (value: unknown, ...path: readonly string[]): unknown => {
  let current = value;
  for (const key of path) {
    current = Predicate.hasProperty(current, key) ? current[key] : undefined;
  }
  return current;
};

const fetched = (input: typeof webFetch.input.Type) => call(webFetch, input);

// What goes out and what comes back.
const webFetchRequests = Effect.gen(function* webFetchRequests() {
  const echoed = yield* fetched({
    body: "é",
    headers: { "x-one": "1" },
    method: "post",
    response_format: "json",
    url: `${ECHO}/anything?a=1&a=2`,
  });
  const seenHeaders = pick(echoed.json, "headers");
  check(
    "request",
    echoed.ok &&
      echoed.status === 200 &&
      pick(echoed.json, "method") === "POST" &&
      JSON.stringify(pick(echoed.json, "args", "a")) === '["1","2"]' &&
      pick(seenHeaders, "X-One") === "1" &&
      pick(seenHeaders, "Content-Length") === "2",
    `POST anything?a=1&a=2, header x-one, body "é" -> ${echoed.status}: the service saw method ${String(pick(echoed.json, "method"))}, a=${JSON.stringify(pick(echoed.json, "args", "a"))}, X-One ${String(pick(seenHeaders, "X-One"))}, Content-Length ${String(pick(seenHeaders, "Content-Length"))} (the string body goes out as UTF-8)`
  );
  check(
    "no trace",
    !Predicate.hasProperty(seenHeaders, "Traceparent"),
    `traceparent sent to the service: ${Predicate.hasProperty(seenHeaders, "Traceparent")}`
  );

  const cookies = yield* fetched({
    url: `${ECHO}/response-headers?Set-Cookie=a%3D1&Set-Cookie=b%3D2`,
  });
  check(
    "set-cookie",
    cookies.headers?.["set-cookie"] === "a=1, b=2",
    `two Set-Cookie lines arrive as one header: ${JSON.stringify(cookies.headers?.["set-cookie"])}`
  );

  const bytes = yield* fetched({
    response_format: "base64",
    url: `${ECHO}/bytes/64`,
  });
  const decoded = Buffer.from(bytes.body ?? "", "base64");
  check(
    "binary",
    bytes.ok && decoded.length === 64,
    `GET bytes/64, response_format base64 -> ${decoded.length} bytes`
  );

  const cut = yield* fetched({
    max_bytes: 100,
    response_format: "base64",
    url: `${ECHO}/bytes/1000`,
  });
  check(
    "truncated",
    cut.ok &&
      cut.bytes_truncated === true &&
      Buffer.from(cut.body ?? "", "base64").length === 100,
    `GET bytes/1000, max_bytes 100 -> ok ${cut.ok}, bytes_truncated ${String(cut.bytes_truncated)}, ${Buffer.from(cut.body ?? "", "base64").length} bytes`
  );
});

// Statuses, redirects, time and what is refused.
const webFetchLimits = Effect.gen(function* webFetchLimits() {
  const missing = yield* fetched({ url: `${ECHO}/status/404` });
  check(
    "404",
    missing.ok && missing.status === 404,
    `GET status/404 -> ok ${missing.ok}, status ${String(missing.status)}`
  );

  const kept = yield* fetched({
    follow_redirects: false,
    url: `${ECHO}/redirect-to?url=%2Fget`,
  });
  const followed = yield* fetched({ url: `${ECHO}/redirect-to?url=%2Fget` });
  check(
    "redirect",
    kept.status === 302 &&
      kept.headers?.location === "/get" &&
      followed.status === 200 &&
      followed.redirect_chain?.length === 1,
    `follow_redirects false -> ${String(kept.status)} location ${String(kept.headers?.location)}; followed -> ${String(followed.status)}, redirect_chain of ${String(followed.redirect_chain?.length)}`
  );

  const slow = yield* fetched({ timeout_ms: 1000, url: `${ECHO}/delay/5` });
  check(
    "timeout",
    !slow.ok && slow.error === "timeout",
    `GET delay/5, timeout_ms 1000 -> ok ${slow.ok}, error ${String(slow.error)}`
  );

  const trace = yield* Effect.exit(
    fetched({ method: "TRACE", url: `${ECHO}/get` })
  );
  check(
    "methods",
    trace._tag === "Success" &&
      !trace.value.ok &&
      trace.value.error === "invalid_payload",
    `TRACE -> ${trace._tag === "Success" ? `ok ${trace.value.ok}, error ${String(trace.value.error)}` : "the call failed"}`
  );

  // Refused before anything is dialled. 127.0.0.1:3111 is the http worker's default address.
  for (const url of [
    "http://127.0.0.1:3111/",
    // check-public: allow-next-line the link-local metadata address every SSRF guard names
    "http://169.254.169.254/",
    // check-public: allow-next-line an RFC 1918 address the guard must refuse, naming no machine
    "http://10.0.0.1/",
    // check-public: allow-next-line the first carrier-grade NAT address, naming no machine
    "http://100.64.0.1/",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one refusal after the other keeps the output readable.
    const refused = yield* fetched({ timeout_ms: 2000, url });
    check(
      "ssrf",
      !refused.ok && refused.error === "blocked_host",
      `${url} -> ok ${refused.ok}, error ${String(refused.error)}`
    );
  }
});

const Seen = Schema.Struct({ invocation: Schema.String, sent: Schema.String });

const outbound = defineFunction({
  description:
    "Calls the echo service with HttpClient and says which trace the request carried.",
  id: `${NAME}::outbound`,
  input: Schema.Struct({}),
  output: Seen,
});

const outboundLive = implement(outbound, () =>
  Effect.gen(function* outboundRequest() {
    const span = yield* Effect.orDie(Effect.currentSpan);
    const response = yield* HttpClient.get(`${ECHO}/headers`);
    const body = yield* response.json;
    const traceparent = pick(body, "headers", "Traceparent");
    return {
      invocation: span.traceId,
      sent: typeof traceparent === "string" ? traceparent : "",
    };
  }).pipe(Effect.orDie)
);

const clientCheck = Effect.gen(function* clientCheck() {
  const caller = yield* Effect.orDie(Effect.currentSpan);
  const seen = yield* call(outbound, {});
  const sentTrace = seen.sent.split("-")[1] ?? "";
  check(
    "httpclient trace",
    seen.invocation === caller.traceId && sentTrace === caller.traceId,
    `the request left the invocation with a traceparent in the caller's trace: ${sentTrace === caller.traceId} (invocation in it: ${seen.invocation === caller.traceId})`
  );
}).pipe(Effect.withSpan("map-http caller"));

const worker = serve(outboundLive).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(
    layer({
      description:
        "Throwaway worker proving the Effect map's outbound HTTP rows.",
      name: NAME,
      version: "0.0.0-live",
    })
  )
);

await Effect.runPromise(
  Effect.all([webFetchRequests, webFetchLimits, clientCheck], {
    discard: true,
  }).pipe(Effect.provide(worker))
);
console.log(
  failures.length === 0 ? "all checks passed" : `failed: ${failures.join(", ")}`
);
process.exit(failures.length === 0 ? 0 : 1);
