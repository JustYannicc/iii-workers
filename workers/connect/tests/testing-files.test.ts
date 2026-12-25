// The stand-in hands a worker's test a file or a text as connect hands it on: the same answer goes
// through both here, with only the network standing in for connect's half.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import { request } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { withConnect } from "../src/testing.ts";
import { makeWorld } from "./harness.ts";

const described: Service = {
  api: {
    base_url: "https://api.example.com",
    failed: { equals: false, field: "ok" },
    files: [{ method: "GET", path: "/v1/boxes/{box}/file" }],
    withhold: ["access_token"],
  },
  auth: { in: "header", name: "Authorization", type: "api_key" },
  id: "boxes",
  name: "Boxes",
};
const NAMED = { params: { box: "7" }, path: "/v1/boxes/{box}/file" };
const ELSEWHERE = { params: { box: "7" }, path: "/v1/boxes/{box}/other" };

const DEEP = `{"ok":true,"a":${"[".repeat(600)}${"]".repeat(600)}}`;
const ANSWERS = [
  ["a page", "<p>12 % covered</p>\n", "text/html"],
  ["TOML", '[package]\nname = "engine"\n', "text/plain"],
  ["a version", "1.10\n", "text/plain"],
  ["words", "Nothing to read here.\n", "text/plain"],
  ["a table", "a,b\n1,2\n", "text/csv"],
  ["spaced JSON", '{ "access_token": "of-a-test", "n": 1.10 }', "text/plain"],
  ["a failure", '{ "ok": false }', "application/octet-stream"],
  ["JSON too deep to read", DEEP, "text/plain"],
  ["nothing", "", "text/plain"],
] as const;

/** What a caller gets of an answer: its body, status and whether it was changed, or which failure. */
const seen = (
  result:
    | { readonly _tag: "Failure"; readonly failure: { readonly _tag: string } }
    | {
        readonly _tag: "Success";
        readonly success: typeof request.output.Type;
      }
) =>
  result._tag === "Failure"
    ? result.failure._tag
    : [
        result.success.body,
        result.success.status,
        result.success.blanked ?? false,
      ];

type Asked = typeof request.input.Type;
const throughConnect = async (asked: Asked, body: string, type: string) => {
  const world = makeWorld();
  const result = await Effect.runPromise(
    Effect.gen(function* ask() {
      yield* services.set(described.id, described);
      yield* linkNewKeyLive.handler({
        key: "made-up-token",
        service: described.id,
      });
      return yield* requestLive.handler(asked).pipe(Effect.result);
    }).pipe(
      Effect.provide(world.layer),
      Effect.provideService(FetchHttpClient.Fetch, async () => {
        await Promise.resolve();
        return new Response(body, { headers: { "content-type": type } });
      })
    )
  );
  return seen(result);
};
const throughStandIn = async (asked: Asked, body: string, type: string) => {
  const { run } = withConnect(
    serve(),
    {
      body:
        asked.answer === "base64" ? Buffer.from(body).toString("base64") : body,
      content_type: type,
      status: 200,
    },
    { service: described }
  );
  return seen(await run(call(request, asked)));
};

for (const [what, body, type] of ANSWERS) {
  for (const answer of ["base64", "json"] as const) {
    test(`${what} asked for as ${answer} is what connect makes of it, named as a file or not`, async () => {
      for (const at of [NAMED, ELSEWHERE]) {
        const asked = {
          ...at,
          answer,
          method: "GET",
          service: described.id,
        } as const;
        // oxlint-disable-next-line no-await-in-loop -- one world at a time
        const [real, stood] = await Promise.all([
          throughConnect(asked, body, type),
          throughStandIn(asked, body, type),
        ]);
        assert.deepEqual(stood, real, at.path);
      }
    });
  }
}

test("a file the description does not name shows in the test that it does not come whole", async () => {
  const [[, page, type]] = ANSWERS;
  const asked = {
    answer: "base64",
    method: "GET",
    service: described.id,
  } as const;
  assert.deepEqual(await throughStandIn({ ...asked, ...NAMED }, page, type), [
    Buffer.from(page).toString("base64"),
    200,
    false,
  ]);
  const [body] = await throughStandIn({ ...asked, ...ELSEWHERE }, page, type);
  assert.match(
    Buffer.from(String(body), "base64").toString(),
    /could not be read/u
  );
});

test("a test can say itself that something in a file was changed", async () => {
  const [[, page, type]] = ANSWERS;
  const seenAs = async (answer: "base64" | "json", service?: Service) => {
    const { run } = withConnect(
      serve(),
      {
        blanked: true,
        body: Buffer.from(page).toString("base64"),
        content_type: type,
        status: 200,
      },
      service === undefined ? {} : { service }
    );
    const asked = {
      ...NAMED,
      answer,
      method: "GET",
      service: "boxes",
    } as const;
    const result = await run(call(request, asked));
    assert.ok(result._tag === "Success", String(result));
    return result.success.blanked;
  };
  assert.equal(await seenAs("base64", described), true);
  assert.equal(await seenAs("base64"), true);
  // An answer to read never says it.
  assert.equal(await seenAs("json", described), undefined);
});
