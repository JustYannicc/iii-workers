// The stand-in service workers test against holds them to what connect would do.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { request, SignInRequired } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { defineService, ServiceRefused } from "../src/kit.ts";
import { wentTo, withConnect } from "../src/testing.ts";
import type { Sent } from "../src/testing.ts";

const notes = defineService({
  api: {
    base_url: "https://api.notes.example.com",
    failed: { equals: false, field: "ok" },
  },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "notes",
  name: "Notes",
});

const read = defineFunction({
  description: "Reads one note.",
  error: notes.Failure,
  id: "notes::notes::get",
  input: Schema.Struct({ path: Schema.String }),
  output: Schema.Unknown,
});
const functions = serve(
  implement(read, ({ path }) => notes.send({ method: "GET", path }))
);

test("a description connect would refuse fails the test at once", () => {
  assert.throws(
    () =>
      withConnect(
        functions,
        { body: {}, status: 200 },
        {
          service: {
            ...notes.service,
            api: { base_url: "http://plain.example.com" },
          },
        }
      ),
    /connect would refuse this description: http:\/\/plain\.example\.com is not an HTTPS address/u
  );
});

test("a path connect would not send fails as it would on the engine", async () => {
  const { run } = withConnect(
    functions,
    { body: {}, status: 200 },
    {
      service: notes.service,
    }
  );
  const result = await run(
    call(read, { path: "//elsewhere.example.com/x" }).pipe(Effect.exit)
  );
  assert.ok(result._tag === "Success" && result.success._tag === "Failure");
});

test("a 200 the description calls a failure reaches the function as a refusal", async () => {
  const { run } = withConnect(
    functions,
    { body: { error: "note_not_found", ok: false }, status: 200 },
    { service: notes.service }
  );
  const result = await run(call(read, { path: "/v1/notes/1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(
    result.failure.message,
    "Notes answered HTTP 400: did not accept the request"
  );
});

test("connect's own failures can be the answer", async () => {
  const { run } = withConnect(
    functions,
    new SignInRequired({
      account: "work",
      reason: "The key was refused.",
      service: "notes",
      sign_in_url: "https://engine.example.com/connect",
    }),
    { service: notes.service }
  );
  const result = await run(call(read, { path: "/v1/notes/1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
});

test("a download the service refuses says why in connect's words, never the service's", async () => {
  const file = defineFunction({
    description: "Reads one file's bytes.",
    error: notes.Failure,
    id: "notes::files::read",
    input: Schema.Struct({ path: Schema.String }),
    output: Schema.Unknown,
  });
  const { run } = withConnect(
    serve(
      implement(file, ({ path }) => notes.download({ method: "GET", path }))
    ),
    {
      body: Buffer.from(JSON.stringify({ error: "quota exceeded" })).toString(
        "base64"
      ),
      status: 403,
    },
    { service: notes.service }
  );
  const result = await run(call(file, { path: "/files/1" }).pipe(Effect.flip));
  assert.ok(
    result._tag === "Success" && result.success instanceof ServiceRefused
  );
  assert.equal(result.success.reason, "does not allow this");
  assert.doesNotMatch(result.success.message, /quota/u);
});

const byTitle = defineFunction({
  description: "Reads one note by its title.",
  error: notes.Failure,
  id: "notes::notes::by-title",
  input: Schema.Struct({ params: Schema.Record(Schema.String, Schema.String) }),
  output: Schema.Unknown,
});
const titled = serve(
  implement(byTitle, ({ params }) =>
    notes.send({ method: "GET", params, path: "/v1/notes/{title}" })
  )
);

test("a templated path is filled in as connect fills it, and recorded and answered filled in", async () => {
  const { run, sent } = withConnect(
    titled,
    (asked) => ({ body: { path: asked.path }, status: 200 }),
    { service: notes.service }
  );
  const result = await run(
    call(byTitle, { params: { title: "a note/with words" } })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(result.success, {
    path: "/v1/notes/a%20note%2Fwith%20words",
  });
  assert.deepEqual(
    sent.map((each) => [each.path, "params" in each]),
    [["/v1/notes/a%20note%2Fwith%20words", false]]
  );
});

test("a template connect would refuse is recorded as asked and fails as it would on the engine", async () => {
  const { run, sent } = withConnect(titled, { body: {}, status: 200 });
  const result = await run(
    call(byTitle, { params: { other: "x" } }).pipe(Effect.exit)
  );
  assert.ok(result._tag === "Success" && result.success._tag === "Failure");
  // Recorded as asked, as a path connect refuses is, and answered with the refusal.
  assert.deepEqual(
    sent.map((each) => each.path),
    ["/v1/notes/{title}"]
  );
});

const suffixed = serve(
  implement(byTitle, ({ params }) =>
    notes.send({ method: "POST", params, path: "/v1/notes/{title}{suffix}" })
  )
);

test("two placeholders side by side are refused, though connect would send them", async () => {
  const { run, sent } = withConnect(suffixed, { body: {}, status: 200 });
  const result = await run(
    call(byTitle, { params: { suffix: "/archive", title: "n1" } }).pipe(
      Effect.exit
    )
  );
  assert.ok(result._tag === "Success" && result.success._tag === "Failure");
  assert.match(String(result.success.cause), /side by side/u);
  assert.deepEqual(sent.map(wentTo), ["POST /v1/notes/{title}{suffix}"]);
});

test("a plain path without params is sent as given, braces and all, as connect sends it", async () => {
  const { run, sent } = withConnect(functions, { body: {}, status: 200 });
  const result = await run(call(read, { path: "/v1/notes/{a}{b}" }));
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(sent.map(wentTo), ["GET /v1/notes/{a}{b}"]);
});

test("wentTo gives the method, the filled-in path and the query sorted by name", () => {
  const requests: readonly Sent[] = [
    { method: "GET", path: "/v1/notes/a%2Fb", service: "notes" },
    {
      method: "GET",
      path: "/v1/notes",
      query: { q: "a b+c", limit: "5" },
      service: "notes",
    },
    {
      method: "DELETE",
      path: "/v1/notes?tag=x",
      query: { all: "true" },
      service: "notes",
    },
  ];
  assert.deepEqual(requests.map(wentTo), [
    "GET /v1/notes/a%2Fb",
    "GET /v1/notes?limit=5&q=a+b%2Bc",
    "DELETE /v1/notes?tag=x&all=true",
  ]);
});

test("a request without params reaches connect exactly as before: no params key, the path as given", async () => {
  const seen: (typeof request.input.Type)[] = [];
  const connect = serve(
    implement(request, (input) =>
      Effect.sync(() => {
        seen.push(input);
        return { account: "work", body: {}, status: 200 };
      })
    ),
    implement(read, ({ path }) =>
      notes.send({ method: "GET", path, query: { limit: 5 } })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(call(read, { path: "/v1/notes/a%20b" })).pipe(
      Effect.provide(connect.pipe(Layer.provideMerge(testLayer())))
    )
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(seen, [
    {
      method: "GET",
      path: "/v1/notes/a%20b",
      query: { limit: "5" },
      service: "notes",
    },
  ]);
});

const portal: Service = {
  api: {
    base_url: "https://portal.sso.{region}.amazonaws.com",
    pass_headers: ["mcp-session-id"],
    send_headers: ["mcp-session-id"],
    signed: [
      {
        base_url: "https://signed.example.com",
        name: "mcp",
        region: "us-east-1",
        service: "aws-mcp",
      },
    ],
  },
  auth: { scopes: ["sso:account:access"], type: "aws_identity_center" },
  id: "aws",
  name: "AWS",
  site: {
    example: "example.awsapps.com",
    kind: "host",
    name: "AWS access portal",
    region: "Identity Center region",
  },
};

const signedCall = defineFunction({
  description: "Sends one signed request as a role.",
  error: request.error,
  id: "aws::signed",
  input: Schema.Struct({
    header: Schema.String,
    origin: Schema.String,
  }),
  output: Schema.Int,
});
const signedFunctions = serve(
  implement(signedCall, ({ header, origin }) =>
    call(request, {
      headers: { [header]: "s1" },
      method: "POST",
      path: "/mcp",
      service: "aws",
      sign: {
        account_id: "123456789012",
        origin,
        role: "ReadOnly",
        wait_seconds: 5,
      },
    }).pipe(
      Effect.map(({ status }) => status),
      Effect.catchTag("CallFailed", Effect.die)
    )
  )
);

test("a signed request is held to the origins and headers the description declares", async () => {
  const { run, sent } = withConnect(
    signedFunctions,
    { body: "event: message", status: 200 },
    { service: portal }
  );
  const kept = await run(
    call(signedCall, { header: "mcp-session-id", origin: "mcp" })
  );
  const header = await run(
    call(signedCall, { header: "x-amz-security-token", origin: "mcp" }).pipe(
      Effect.exit
    )
  );
  const origin = await run(
    call(signedCall, { header: "mcp-session-id", origin: "elsewhere" }).pipe(
      Effect.exit
    )
  );
  assert.ok(kept._tag === "Success" && kept.success === 200);
  assert.ok(header._tag === "Success" && header.success._tag === "Failure");
  assert.ok(origin._tag === "Success" && origin.success._tag === "Failure");
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[0]?.sign?.origin, "mcp");
});
