import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call } from "iii-effect";

import { AnswerCache } from "../src/answer-cache.ts";
import { holidays, SourceRefused, UnexpectedAnswer } from "../src/contracts.ts";
import { userAgentOf } from "../src/source.ts";
import { failure, run, success } from "./stand-in.ts";

await test("kept answers stay under their byte limit, least recently used first, and expire", () => {
  const cache = new AnswerCache();
  // Each entry counts its text and key at two bytes a character: "a" + 10 characters is 22.
  cache.set("a", "0123456789", 1000, 50);
  cache.set("b", "0123456789", 1000, 50);
  assert.equal(cache.get("a", 0), "0123456789");
  // "c" pushes the total over 50: "b", the least recently used, goes.
  cache.set("c", "0123456789", 1000, 50);
  assert.equal(cache.get("b", 0), undefined);
  assert.equal(cache.get("a", 0), "0123456789");
  assert.ok(cache.size <= 50);
  // Past its time an answer is gone, and its bytes with it.
  assert.equal(cache.get("a", 1000), undefined);
  // An answer larger than the whole limit is not kept at all.
  cache.set("d", "x".repeat(100), 1000, 50);
  assert.equal(cache.get("d", 0), undefined);
});

await test("the User-Agent says what the software is, and the contact only when one is set", () => {
  assert.equal(
    userAgentOf("iii-swiss-open-data/0.1", ""),
    "iii-swiss-open-data/0.1"
  );
  assert.equal(
    userAgentOf("iii-swiss-open-data/0.1", " ops@example.org "),
    "iii-swiss-open-data/0.1 (ops@example.org)"
  );
});

await test("every request goes out through web::fetch with the client's name and contact", async () => {
  const { result, sent } = await run(
    call(holidays, { from: "2026-12-01", to: "2026-12-31" }),
    () => ({ json: [] }),
    { client_name: "iii-swiss-open-data/0.1", contact: "ops@example.org" }
  );
  success(result);
  assert.equal(sent[0]?.url.host, "openholidaysapi.org");
  assert.equal(
    sent[0]?.headers["user-agent"],
    "iii-swiss-open-data/0.1 (ops@example.org)"
  );
});

await test("the same question asked at once by several callers goes out once", async () => {
  const ask = call(holidays, { from: "2026-12-01", to: "2026-12-31" });
  const { result, sent } = await run(
    Effect.all([ask, ask, ask], { concurrency: "unbounded" }),
    () => ({ json: [] })
  );
  assert.equal(success(result).length, 3);
  assert.equal(sent.length, 1);
});

await test("web::fetch's own refusals and failures say whose they are", async () => {
  const blocked = await run(call(holidays, {}), () => ({
    webError: "blocked_host",
  }));
  const refused = failure(blocked.result);
  assert.ok(refused instanceof SourceRefused);
  assert.equal(refused.status, 0);

  const slow = await run(call(holidays, {}), () => ({ webError: "timeout" }));
  assert.equal(
    (failure(slow.result) as { _tag: string })._tag,
    "SourceUnavailable"
  );

  const busy = await run(call(holidays, {}), () => ({
    status: 503,
    text: "x".repeat(100),
  }));
  assert.equal(
    (failure(busy.result) as { _tag: string })._tag,
    "SourceUnavailable"
  );
});

await test("an answer web::fetch cuts at its own limit names that limit", async () => {
  const { result } = await run(
    call(holidays, {}),
    () => ({
      json: Array.from({ length: 100 }, () => ({ name: "x".repeat(50) })),
    }),
    {},
    { webMaxBytes: 1000 }
  );
  const cut = failure(result);
  assert.ok(cut instanceof UnexpectedAnswer);
  assert.match(cut.reason, /web worker's max_response_bytes/u);
});
