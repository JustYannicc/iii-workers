// The service kit names a media origin for a download, and connect/testing holds such a request to
// connect's rules: an origin the description lists, a GET, the answer as base64.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { test } from "vitest";

import type { Service } from "../src/contracts.ts";
import { defineService, suites } from "../src/kit.ts";
import { wentTo, withConnect } from "../src/testing.ts";

const ORIGIN = "https://lh3.googleusercontent.com";
const google = suites.google({
  base_url: "https://photospicker.googleapis.com",
  id: "google-photos",
  name: "Google Photos",
  scopes: ["https://www.googleapis.com/auth/photospicker.mediaitems.readonly"],
});
const described: Service = {
  ...google,
  api: { ...google.api, media_origins: [ORIGIN] },
};
const photos = defineService(described);

const bytes = defineFunction({
  description: "Reads a picked item's bytes.",
  error: photos.Failure,
  id: "google-photos::items::bytes",
  input: Schema.Struct({
    item: Schema.String,
    origin: Schema.String,
    way: Schema.Literals(["download", "send", "post"]),
  }),
  output: Schema.Unknown,
});

const functions = serve(
  implement(bytes, ({ item, origin, way }) => {
    const asked = {
      media: { origin },
      method: way === "post" ? ("POST" as const) : ("GET" as const),
      params: { item },
      path: "/ppa/{+item}",
    };
    return way === "send" ? photos.send(asked) : photos.download(asked);
  })
);

const FILE = Buffer.from("picked-bytes").toString("base64");
const answered = {
  body: FILE,
  content_type: "image/jpeg",
  status: 200,
} as const;

test("a download names the media origin, and connect's stand-in takes it as connect would", async () => {
  const { run, sent } = withConnect(
    functions,
    (received) => {
      assert.equal(received.media?.origin, ORIGIN);
      return answered;
    },
    { service: described }
  );
  const result = await run(
    call(bytes, { item: "AF1Qip=d", origin: ORIGIN, way: "download" })
  );
  assert.equal(result._tag, "Success", String(result));
  assert.deepEqual(result._tag === "Success" ? result.success : undefined, {
    base64: FILE,
    content_type: "image/jpeg",
    headers: {},
  });
  assert.deepEqual(sent.map(wentTo), ["GET /ppa/AF1Qip=d"]);
  assert.deepEqual(sent[0]?.media, { origin: ORIGIN });
  assert.equal(sent[0]?.answer, "base64");
});

const refused = {
  "an origin the description does not list": {
    origin: "https://media.example.com",
    said: /declares no such media origin/u,
    way: "download",
  },
  "a request asking for JSON": {
    origin: ORIGIN,
    said: /is a GET with answer base64/u,
    way: "send",
  },
  "a POST": {
    origin: ORIGIN,
    said: /is a GET with answer base64/u,
    way: "post",
  },
} as const;

for (const [kind, asked] of Object.entries(refused)) {
  test(`connect/testing refuses a media request with ${kind}, as connect would`, async () => {
    const { run } = withConnect(functions, answered, { service: described });
    const result = await run(
      call(bytes, {
        item: "AF1Qip=d",
        origin: asked.origin,
        way: asked.way,
      }).pipe(Effect.exit)
    );
    assert.ok(
      result._tag === "Success" && result.success._tag === "Failure",
      String(result)
    );
    assert.match(String(result.success.cause), asked.said);
  });
}

test("connect/testing refuses a description whose media origin is not an exact origin", () => {
  assert.throws(
    () =>
      withConnect(functions, answered, {
        service: {
          ...described,
          api: { ...described.api, media_origins: [`${ORIGIN}/lr`] },
        },
      }),
    /connect would refuse this description: api\.media_origins takes exact HTTPS origins only/u
  );
});
