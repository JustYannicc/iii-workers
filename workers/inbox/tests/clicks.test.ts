import assert from "node:assert/strict";

import { Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { call, waitFor } from "iii-effect";
import { heldCallDeliveryIds } from "notify/inbox-ids";
import { test } from "vitest";

import { decideLink, InboxError, list } from "../src/contracts.ts";
import { heldId } from "../src/decide/place.ts";
import { browser, reconcile, world } from "./world.ts";

const session = `out_${"0a".repeat(16)}`;
const row = {
  function_call_id: "outc_1",
  function_id: "gitlab::mr::merge",
  held_by: "page-calls",
  kind: "function",
  outside_chat: true,
  pending_at: 1000,
  session_id: session,
};
const address = `https://page.example.org/decide/${heldId(session, "outc_1")}`;
const ids = { function_call_id: "outc_1", session_id: session };
/** The same call as the harness lists it. */
const inHarness = {
  harness: "iii",
  id: "ny_a_outside",
  kind: "approval",
  ref: { function_call_id: "outc_1" },
  root_session_id: session,
  session_id: session,
  since_ms: 1000,
  summary: "A call",
};

test("the person's own click rings only once it waited three minutes, with a link, once", async () => {
  const { deliveries, mode, run } = world();
  mode.listed = Option.some([row]);
  await run(
    "drafts",
    Effect.gen(function* waiting() {
      yield* TestClock.setTime(1000 + 3 * 60_000 - 1);
      yield* reconcile;
      assert.equal(deliveries.length, 0);
      yield* TestClock.adjust(1);
      yield* reconcile;
      yield* reconcile;
    })
  );
  assert.deepEqual(
    deliveries.map(({ link }) => link),
    [address]
  );
});

test("another program's call rings at the next look, also one whose row says more than is known", async () => {
  const { deliveries, mode, run } = world();
  mode.listed = Option.some([
    { ...row, held_by: "mcp-server", kind: "a kind of its own" },
    { ...row, approved: true, function_call_id: "outc_2", held_by: "other" },
    // A chat's own call comes from the harness's list.
    {
      ...row,
      held_by: "harness",
      function_call_id: "c_3",
      outside_chat: false,
      session_id: "s_1",
    },
    "no row at all",
  ]);
  await run("drafts", reconcile);
  assert.deepEqual(
    deliveries.map(({ link }) => link),
    [address]
  );
});

test("a call that both lists have is told of once, under the harness's id", async () => {
  const { deliveries, mode, run } = world([inHarness]);
  mode.held = { held_by: "mcp-server", outside_chat: true };
  mode.listed = Option.some([{ ...row, held_by: "mcp-server" }]);
  await run("drafts", reconcile);
  assert.equal(deliveries.length, 1);
  assert.ok(
    heldCallDeliveryIds({ askedAt: 1000, id: inHarness.id }).includes(
      deliveries[0]?.deliveryId ?? "none"
    )
  );
  mode.listed = Option.none();
  await run("drafts", reconcile);
  assert.equal(deliveries.length, 1);
});

test("a call told of from one list is not told again when only the other has it", async () => {
  const harness: unknown[] = [];
  const { deliveries, mode, run } = world(harness);
  mode.held = { held_by: "mcp-server", outside_chat: true };
  mode.listed = Option.some([{ ...row, held_by: "mcp-server" }]);
  await run("drafts", reconcile);
  // Now the harness lists it too, then alone, then without its details.
  harness.push(inHarness);
  await run("drafts", reconcile);
  mode.listed = Option.none();
  await run("drafts", reconcile);
  mode.gateDown = true;
  await run("drafts", reconcile);
  assert.equal(deliveries.length, 1);
});

test("a call told of through the harness is not told again when only the gate has it", async () => {
  const harness: unknown[] = [inHarness];
  const { deliveries, mode, run } = world(harness);
  mode.held = { held_by: "mcp-server", outside_chat: true };
  mode.listed = Option.some([{ ...row, held_by: "mcp-server" }]);
  await run("drafts", reconcile);
  harness.length = 0;
  await run("drafts", reconcile);
  harness.push(inHarness);
  await run("drafts", reconcile);
  assert.equal(deliveries.length, 1);
});

test("a message that was refused goes out later under the same id, whichever list has the call then", async () => {
  const harness: unknown[] = [inHarness];
  const { deliveries, mode, notices, run } = world(harness);
  mode.held = { held_by: "mcp-server", outside_chat: true };
  mode.listed = Option.some([{ ...row, held_by: "mcp-server" }]);
  mode.nowhere = true;
  await run("drafts", reconcile);
  assert.deepEqual(notices, []);
  mode.nowhere = false;
  harness.length = 0;
  await run("drafts", reconcile);
  harness.push(inHarness);
  await run("drafts", reconcile);
  assert.equal(notices.length, 1);
  assert.equal(new Set(deliveries.map((each) => each.deliveryId)).size, 1);
});

test("two looks at once, one of which knows the call from the harness, tell of it once", async () => {
  const harness: unknown[] = [];
  const { mode, notices, run } = world(harness);
  mode.held = { held_by: "mcp-server", outside_chat: true };
  mode.listed = Option.some([{ ...row, held_by: "mcp-server" }]);
  // The first has read the harness's list before the call was on it.
  mode.after = (id, scope) => {
    if (id === "harness::needs-you::list" && harness.length === 0) {
      harness.push(inHarness);
    }
    // Between reading what was told and telling, the other gets all the time it could want.
    return scope === "inbox.delivery" && id === "inbox::state::list"
      ? Effect.yieldNow.pipe(Effect.repeat({ times: 500 }), Effect.asVoid)
      : Effect.void;
  };
  await run(
    "drafts",
    Effect.all([reconcile, reconcile], { concurrency: "unbounded" })
  );
  assert.equal(notices.length, 1);
});

test("a row of the gate's that can't be read keeps no call the harness knows from being told", async () => {
  const { deliveries, mode, run } = world([inHarness]);
  mode.held = { held_by: "mcp-server", outside_chat: true };
  mode.listed = Option.some([{ ...row, held_by: null }]);
  await run("drafts", reconcile);
  assert.equal(deliveries.length, 1);
});

test("a slow gate holds up nothing that waits in a chat", async () => {
  const chat = {
    ...inHarness,
    id: "ny_a_chat",
    ref: { function_call_id: "c_1" },
    root_session_id: "s_1",
    session_id: "s_1",
  };
  const { calls, deliveries, mode, run } = world([chat]);
  mode.slowList = true;
  await run(
    "drafts",
    Effect.gen(function* slowly() {
      const looking = yield* Effect.forkChild(reconcile);
      yield* waitFor("the gate to be asked", () =>
        calls.includes("approval::list-pending")
      );
      assert.equal(deliveries.length, 1);
      // Its own end comes at 20 seconds, however far it had come when the clock moved.
      yield* waitFor(
        "the look to end",
        TestClock.adjust("5 seconds").pipe(
          Effect.map(() => looking.pollUnsafe() !== undefined)
        )
      );
      yield* Fiber.join(looking);
    })
  );
});

test("the message with the link follows once the gate can be read, as for a chat's call", async () => {
  const { deliveries, mode, run } = world([inHarness]);
  mode.held = { held_by: "mcp-server", outside_chat: true };
  mode.gateDown = true;
  await run("drafts", reconcile);
  await run("drafts", reconcile);
  assert.deepEqual(
    deliveries.map(({ link }) => link),
    [undefined]
  );
  mode.gateDown = false;
  mode.listed = Option.some([{ ...row, held_by: "mcp-server" }]);
  await run("drafts", reconcile);
  await run("drafts", reconcile);
  assert.deepEqual(
    deliveries.map(({ link }) => link),
    [undefined, address]
  );
});

test("a refused message with the link is not used up by one without it", async () => {
  const { deliveries, mode, notices, run } = world([inHarness]);
  mode.held = { held_by: "mcp-server", outside_chat: true };
  mode.listed = Option.some([{ ...row, held_by: "mcp-server" }]);
  mode.nowhere = true;
  await run("drafts", reconcile);
  mode.nowhere = false;
  mode.gateDown = true;
  await run("drafts", reconcile);
  mode.gateDown = false;
  await run("drafts", reconcile);
  assert.equal(notices.length, 2);
  assert.equal(deliveries.at(-1)?.link, address);
});

test("the console's list is there soon, and says when the gate's calls may be missing", async () => {
  const { mode, run } = world();
  const read = async () => {
    const answer = await run(browser, call(list, { scope: "all" }));
    return answer.stockAvailable;
  };
  mode.listed = Option.some([]);
  assert.equal(await read(), true);
  // A chat's own call that can't be read is the harness's to say.
  mode.listed = Option.some([{ function_call_id: "c", session_id: "s_1" }]);
  assert.equal(await read(), true);
  mode.listed = Option.some([{ ...row, held_by: null }]);
  assert.equal(await read(), false);
  mode.listed = Option.none();
  assert.equal(await read(), false);
  mode.noList = true;
  assert.equal(await read(), true);
  mode.noList = false;
  mode.slowList = true;
  const soon = await run(
    browser,
    Effect.gen(function* slowly() {
      const reading = yield* Effect.forkChild(call(list, { scope: "all" }));
      let waited = 0;
      yield* waitFor(
        "the list",
        TestClock.adjust("1 second").pipe(
          Effect.map(() => {
            waited += 1;
            return reading.pollUnsafe() !== undefined;
          })
        )
      );
      yield* Fiber.join(reading);
      return waited;
    })
  );
  assert.ok(soon < 15, `after ${soon} s`);
});

test("the console's list has a call that only the gate knows, once", async () => {
  const harness: unknown[] = [];
  const { mode, run } = world(harness);
  mode.held = { held_by: "mcp-server", outside_chat: true };
  mode.listed = Option.some([
    { ...row, asked_by: "a tool", held_by: "mcp-server" },
    { ...row, approved: true, function_call_id: "outc_2" },
  ]);
  const read = async () => await run(browser, call(list, { scope: "all" }));
  const only = await read();
  assert.deepEqual(
    only.items.map(({ asker, title }) => [asker, title]),
    [["“a tool”, a name nobody checked", "gitlab::mr::merge"]]
  );
  mode.listed = Option.some([row]);
  const click = await read();
  assert.match(click.items[0]?.body ?? "", /somebody clicked on a page/u);
  harness.push(inHarness);
  const both = await read();
  assert.deepEqual(
    both.items.map(({ id }) => id),
    [inHarness.id]
  );
});

test("a click both lists have does not ring early through the harness's", async () => {
  const { deliveries, mode, run } = world([inHarness]);
  mode.held = { held_by: "page-calls", outside_chat: true };
  mode.listed = Option.some([row]);
  await run("drafts", TestClock.setTime(2000).pipe(Effect.andThen(reconcile)));
  assert.equal(deliveries.length, 0);
});

test("a message about a call from outside is taken back once it was decided", async () => {
  const { deliveries, mode, run, withdrawn } = world();
  mode.listed = Option.some([{ ...row, held_by: "mcp-server" }]);
  await run("drafts", reconcile);
  mode.listed = Option.some([]);
  mode.settled = true;
  await run("drafts", reconcile);
  assert.ok(withdrawn.includes(deliveries[0]?.deliveryId ?? "none"));
});

test("page-calls gets the address of a click that waits, and nobody else does", async () => {
  const { mode, run } = world();
  mode.held = { held_by: "page-calls", outside_chat: true };
  assert.deepEqual(await run("page-calls", call(decideLink, ids)), {
    url: address,
  });
  for (const other of ["mcp-server", "harness", "browser:console", "inbox-2"]) {
    // oxlint-disable-next-line no-await-in-loop -- one world, asked in order.
    const failure = await run(other, Effect.flip(call(decideLink, ids)));
    assert.ok(failure instanceof InboxError);
    assert.equal(failure.reason, "forbidden");
  }
});

test("there is no address for a call that does not wait, or is no click", async () => {
  const { mode, run } = world();
  const refusal = async () => {
    const failure = await run("page-calls", Effect.flip(call(decideLink, ids)));
    return failure instanceof InboxError ? failure.reason : failure;
  };
  mode.held = { held_by: "mcp-server", outside_chat: true };
  assert.equal(await refusal(), "missing");
  mode.held = { approved: true, held_by: "page-calls" };
  assert.equal(await refusal(), "missing");
  mode.held = { held_by: "page-calls" };
  mode.settled = true;
  assert.equal(await refusal(), "missing");
  // Not known is not the same as not waiting.
  mode.gateDown = true;
  assert.equal(await refusal(), "unavailable");
  mode.pageOff = true;
  assert.equal(await refusal(), "closed");
});
