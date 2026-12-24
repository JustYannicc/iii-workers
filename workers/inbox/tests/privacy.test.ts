import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { answer, ask, get, list, take } from "../src/contracts.ts";
import { browser, reply, request, world } from "./world.ts";

test("owner views never ask the harness or disclose another worker's open or saved item", async () => {
  const { run, calls, logged } = world();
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
  assert.match(JSON.stringify(logged), /"reach":"own"/u);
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

test("missing grants, missing names and shared callers fail before private reads", async () => {
  const { run, calls } = world();
  const metadata = { worker: "drafts", owner: "drafts", reader: true };
  await Promise.all(
    [
      "",
      "unrelated",
      "harness",
      "mcp-apps",
      "mcp-server",
      "browser:",
      "browsers",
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
        })
      );
    })
  );
  // A console tab gets no further with what automations ask, nor does one that may only read it.
  await Promise.all(
    ["browser:unknown", "browser:reader"].map(async (name) => {
      const denied = await run(name, Effect.flip(call(answer, reply("q-one"))));
      assert.match(denied.message, /forbidden/u);
    })
  );
  const own = await run("browser:unknown", Effect.flip(call(list, {})));
  assert.match(own.message, /forbidden/u);
  assert.ok(
    !calls.some(
      (id) => id.startsWith("inbox::state::") || id.startsWith("harness::")
    )
  );
});

test("the console page gets what waits in chats, and is told that automations' questions are left out", async () => {
  const { run, calls } = world([
    {
      harness: "iii",
      id: "ny_q_1_s.t",
      kind: "trust",
      ref: { question_id: "t" },
      root_session_id: "s",
      session_id: "s",
      since_ms: 1,
      summary: "Open the conversation",
    },
  ]);
  const open = await run("drafts", call(ask, request));
  const answered = await run(
    "drafts",
    call(ask, { ...request, requestId: "second" })
  );
  await run(browser, call(answer, reply(answered.id)));
  calls.length = 0;
  const views = await Promise.all(
    [true, false].map(
      async (grants) =>
        await run(
          "browser:unknown",
          call(list, { includeClosed: true, scope: "all" }),
          grants
        )
    )
  );
  for (const seen of views) {
    assert.deepEqual(
      seen.items.map(({ id }) => id),
      ["ny_q_1_s.t"]
    );
    assert.equal(seen.onlyChats, true);
    assert.ok(!JSON.stringify(seen).includes(open.title));
  }
  assert.ok(!calls.some((id) => id.startsWith("inbox::state::")));
  const everything = await run(
    "browser:reader",
    call(list, { includeClosed: true, scope: "all" })
  );
  assert.equal(everything.items.length, 3);
  assert.equal(everything.onlyChats, undefined);
});

test("the console page answers a chat's question without a grant, and never decides a held call", async () => {
  const row = {
    harness: "iii",
    id: "ny_q_1_s.q",
    kind: "question",
    ref: { question_id: "q" },
    root_session_id: "s",
    session_id: "s",
    since_ms: 1,
    summary: "Which one?",
  };
  const { run, calls } = world([
    row,
    {
      ...row,
      id: "ny_a_1_s.c",
      kind: "approval",
      ref: { function_call_id: "c" },
    },
  ]);
  // It gets as far as the harness, which has no such card here.
  const asked = await run(
    "browser:unknown",
    Effect.flip(call(answer, reply(row.id)))
  );
  assert.doesNotMatch(asked.message, /forbidden/u);
  assert.ok(calls.includes("harness::ask::list"));
  calls.length = 0;
  const held = await run(
    "browser:unknown",
    Effect.flip(call(answer, reply("ny_a_1_s.c")))
  );
  assert.match(held.message, /invalid/u);
  assert.ok(!calls.some((id) => id.startsWith("approval::")));
});
