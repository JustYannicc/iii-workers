// Files through connect::request: an answer passed on byte for byte, an upload sent as it is,
// and an answer too large to hand on, against the stand-in service on this machine.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Effect, Exit } from "effect";

import { requestLive } from "../src/functions.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { FILE, startProvider } from "./provider.ts";

const provider = await startProvider();

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

await test("a file comes back byte for byte, base64-encoded, with its type", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* download() {
      yield* connect(provider, "main");
      return yield* requestLive.handler({
        answer: "base64",
        method: "GET",
        path: "/api/file",
        service: "tasks",
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.content_type, "image/png");
  assert.ok(typeof exit.value.body === "string");
  assert.deepEqual(Buffer.from(exit.value.body, "base64"), FILE);
});

await test("bytes sent as base64 arrive as they are, with their type", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* upload() {
      yield* connect(provider, "main");
      return yield* requestLive.handler({
        body_base64: FILE.toString("base64"),
        content_type: "image/png",
        method: "POST",
        path: "/api/upload",
        service: "tasks",
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value.body, {
    bytes: FILE.length,
    sha256: createHash("sha256").update(FILE).digest("hex"),
    type: "image/png",
  });
});

await test("JSON and bytes in one request are refused before anything is sent", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* both() {
      yield* connect(provider, "main");
      const sent = provider.apiCalls.length;
      const result = yield* Effect.exit(
        requestLive.handler({
          body: { a: 1 },
          body_base64: "AAAA",
          content_type: "application/octet-stream",
          method: "POST",
          path: "/api/upload",
          service: "tasks",
        })
      );
      return { result, sent: provider.apiCalls.length - sent };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(failure(exit.value.result)._tag, "RequestRefused");
  assert.equal(exit.value.sent, 0);
});

await test("an answer larger than the setting is refused with its size", async () => {
  // About 100 bytes, less than the file.
  const { close, run } = open(makeWorld({ most_answer_megabytes: 0.0001 }));
  const exit = await run(
    Effect.gen(function* tooLarge() {
      yield* connect(provider, "main");
      return yield* requestLive.handler({
        answer: "base64",
        method: "GET",
        path: "/api/file",
        service: "tasks",
      });
    })
  );
  await close();
  const refused = failure(exit);
  assert.equal(refused._tag, "AnswerTooLarge");
  assert.ok(refused._tag === "AnswerTooLarge" && refused.bytes === FILE.length);
});
