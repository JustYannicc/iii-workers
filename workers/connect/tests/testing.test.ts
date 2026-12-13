// The stand-in service workers test against holds them to what connect would do.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";

import { request, SignInRequired } from "../src/contracts.ts";
import { defineService, ServiceRefused } from "../src/kit.ts";
import { withConnect } from "../src/testing.ts";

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

await test("a description connect would refuse fails the test at once", () => {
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

await test("a path connect would not send fails as it would on the engine", async () => {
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

await test("a 200 the description calls a failure reaches the function as a refusal", async () => {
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
    "Notes answered HTTP 400: note_not_found"
  );
});

await test("connect's own failures can be the answer", async () => {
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

await test("a download the service refuses says why in words, though the answer came as base64", async () => {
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
  assert.equal(result.success.reason, "quota exceeded");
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

await test("a templated path is filled in as connect fills it, and recorded and answered filled in", async () => {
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

await test("a template connect would refuse is recorded as asked and fails as it would on the engine", async () => {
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

await test("a request without params reaches connect exactly as before: no params key, the path as given", async () => {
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
