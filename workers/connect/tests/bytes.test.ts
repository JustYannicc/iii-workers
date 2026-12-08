// What travels through connect::request besides JSON: files both ways, an answer too large to
// hand on, redirects, and a credential the service echoes, against the stand-in service.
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

const call = (path: string) =>
  requestLive.handler({ method: "GET", path, service: "tasks" });

await test("a redirect within the service is followed with the token, one elsewhere without it", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* redirects() {
      yield* connect(provider, "main");
      return { away: yield* call("/api/away"), hop: yield* call("/api/hop") };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { away, hop } = exit.value;
  assert.equal(hop.status, 200);
  assert.deepEqual(hop.body, { email: "ada@example.com", id: "u-1" });
  assert.equal(away.status, 200);
  const arrived = provider.away.at(-1);
  assert.ok(arrived !== undefined, "the redirect elsewhere was followed");
  assert.equal(arrived.authorization, undefined);
  assert.doesNotMatch(JSON.stringify(arrived), /access-/u);
});

await test("a token the service echoes is blanked out of the answer", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* echoed() {
      yield* connect(provider, "main");
      return yield* call("/api/echo");
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value.body, {
    link: "https://x.example.com/?key=[withheld]",
    token: "[withheld]",
  });
});

await test("an answer that does not say its size is stopped once it passes the limit", async () => {
  const { close, run } = open(makeWorld({ most_answer_megabytes: 0.0001 }));
  const exit = await run(
    Effect.gen(function* unannounced() {
      yield* connect(provider, "main");
      return yield* requestLive.handler({
        answer: "base64",
        method: "GET",
        path: "/api/chunked",
        service: "tasks",
      });
    })
  );
  await close();
  assert.equal(failure(exit)._tag, "AnswerTooLarge");
});

await test("asking for base64 does not get around withheld fields or blanking", async () => {
  const { close, run } = open(makeWorld());
  const withholding = {
    ...provider.service,
    api: { ...provider.service.api, withhold: ["token"] },
  };
  const exit = await run(
    Effect.gen(function* around() {
      yield* connect(provider, "main", withholding);
      return yield* requestLive.handler({
        answer: "base64",
        method: "GET",
        path: "/api/profile",
        service: "tasks",
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.ok(typeof exit.value.body === "string");
  const decoded: unknown = JSON.parse(
    Buffer.from(exit.value.body, "base64").toString("utf-8")
  );
  assert.deepEqual(decoded, {
    echo: "[withheld]",
    email: "ada@example.com",
    token: "[withheld]",
  });
});
