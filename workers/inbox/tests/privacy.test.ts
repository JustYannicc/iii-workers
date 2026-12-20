import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { answer, ask, get, list, take } from "../src/contracts.ts";
import { browser, reply, request, world } from "./world.ts";

test("owner views never ask the harness or disclose another worker's open or saved item", async () => {
  const { run, calls } = world();
  const q = await run("drafts", call(ask, request));
  const own = await run(
    "other",
    call(ask, { ...request, title: "My own question" })
  );
  const check = Effect.gen(function* checkOwner() {
    const result = yield* call(list, { includeClosed: true });
    assert.deepEqual(result.items, [own]);
    const hidden = yield* Effect.flip(call(get, { id: q.id }));
    const absent = yield* Effect.flip(call(get, { id: "absent" }));
    assert.equal(hidden.message, absent.message);
    assert.match(hidden.message, /missing/u);
    assert.match(
      (yield* Effect.flip(call(list, { scope: "all" }))).message,
      /forbidden/u
    );
    assert.match(
      (yield* Effect.flip(call(take, { id: q.id }))).message,
      /missing/u
    );
  });
  await run("other", check);
  const saved = await run(browser, call(answer, reply(q.id)));
  await run("other", check);
  assert.deepEqual(await run("drafts", call(get, { id: q.id })), saved);
  assert.ok(!calls.includes("harness::needs-you::list"));
  const visible = await run(
    "browser:reader",
    call(list, { scope: "all", includeClosed: true })
  );
  assert.equal(visible.items.length, 2);
  assert.ok(calls.includes("harness::needs-you::list"));
});

test("missing grants, missing names, shared callers and other console tabs fail before private reads", async () => {
  const { run, calls } = world();
  const metadata = { worker: "drafts", owner: "drafts", reader: true };
  await Promise.all(
    [
      "",
      "unrelated",
      "harness",
      "mcp-apps",
      "mcp-server",
      "browser:unknown",
      browser,
    ].map(async (name) => {
      await run(
        name,
        Effect.gen(function* checks() {
          const options = { metadata };
          assert.match(
            (yield* Effect.flip(call(list, { scope: "all" }, options))).message,
            /forbidden/u
          );
          assert.match(
            (yield* Effect.flip(call(list, {}, options))).message,
            /forbidden/u
          );
          assert.match(
            (yield* Effect.flip(call(get, { id: "q-one" }, options))).message,
            /forbidden/u
          );
          assert.match(
            (yield* Effect.flip(call(ask, request, options))).message,
            /forbidden/u
          );
          assert.match(
            (yield* Effect.flip(call(take, { id: "q-one" }, options))).message,
            /forbidden/u
          );
        }),
        name !== browser
      );
    })
  );
  const denied = await run(
    "browser:reader",
    Effect.flip(call(answer, reply("q-one")))
  );
  assert.match(denied.message, /forbidden/u);
  assert.ok(
    !calls.some(
      (id) => id.startsWith("inbox::state::") || id.startsWith("harness::")
    )
  );
});
