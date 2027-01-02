// Every change that lets agents use the API more than before stands in the account's list and is told
// to the person: a freer answer to any of the three choices, and the tools turned off where agents
// may go on without them, however they were turned off. A stricter one is nobody's to review.
import assert from "node:assert/strict";

import { Effect, Layer, Schema, Struct } from "effect";
import { call, implement, serve } from "iii-effect";
import { test } from "vitest";

import { findAccount, now, updateAccount } from "../src/accounts.ts";
import {
  agentsWaySeenLive,
  chooseAgentsWayLive,
} from "../src/agents-way-choose.ts";
import {
  chooseAgentsWay as keepAgentsWay,
  keptWayOf,
} from "../src/agents-way.ts";
import type { AgentsWay } from "../src/agents-way.ts";
import { notifyPerson, withdrawNotice } from "../src/callees.ts";
import { chooseAgentsWay, leaveOutServices } from "../src/contracts.ts";
import type { InsteadOfTools } from "../src/contracts.ts";
import { checkAccountsLive, listAccountsLive } from "../src/functions.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import { mayTakeOut, TokenUseNow } from "../src/token-use.ts";
import { noteToolsOff } from "../src/tools-off.ts";
import { both, inWorld, OWN } from "./agents-world.ts";
import { makeWorld } from "./harness.ts";
import type { World } from "./harness.ts";

const STRICT: AgentsWay = {
  agents_after_untick: "refuse",
  agents_use: "tools",
  without_tool: "refuse",
};
const OFF: InsteadOfTools = { reason: "tools_off" };
const main = findAccount("google", "main");
const choose = Effect.fnUntraced(function* choose(way: Partial<AgentsWay>) {
  const { account, account_id = "" } = yield* main;
  const input = { account, account_id, service: "google", ...STRICT, ...way };
  return yield* call(chooseAgentsWay, input);
});
const turnOff = call(leaveOutServices, {
  account: "main",
  left_out: [OWN],
  service: "google",
});
/** What is in the list: which changes, asked for by whom, and what each had before. */
const changes = main.pipe(
  Effect.flatMap(keptWayOf),
  Effect.map((kept) => kept?.went_back ?? [])
);
/** Whether the ordinary sign-in may be taken out because the tools are turned off. */
const opened = main.pipe(
  Effect.flatMap(mayTakeOut),
  Effect.provideService(TokenUseNow, { for: "request", why: OFF }),
  Effect.match({
    onFailure: ({ _tag }) => _tag,
    onSuccess: () => true as const,
  })
);

/** A world with the page as the caller, and how many notices went out in it. */
const onPage = async <E>(
  run: (
    told: readonly string[]
  ) => Effect.Effect<void, E, Layer.Success<World["layer"]>>,
  isReached = true
) => {
  const told: string[] = [];
  // Called as the page does, so that connect sees who asks.
  const served = Layer.mergeAll(
    serve(chooseAgentsWayLive, leaveOutServicesLive),
    serve(
      implement(notifyPerson, ({ body }) => {
        told.push(body);
        return isReached
          ? Effect.succeed({})
          : Effect.fail({ _tag: "TooFast" as const });
      })
    ),
    serve(
      implement(withdrawNotice, () => Effect.succeed({ status: "withdrawn" }))
    )
  );
  await inWorld(run(told).pipe(Effect.provide(served)), {
    made: makeWorld({ agent_sign_in: true, caller: { worker: "browser:tab" } }),
  });
};

for (const [what, before, after] of [
  [["agents_use"], {}, { agents_use: "api" }],
  [["agents_after_untick"], {}, { agents_after_untick: "by_date" }],
  [["agents_after_untick"], {}, { agents_after_untick: "api" }],
  [
    ["agents_after_untick"],
    { agents_after_untick: "by_date" },
    { agents_after_untick: "api" },
  ],
  [["without_tool"], {}, { without_tool: "undecided" }],
  [["without_tool"], {}, { without_tool: "api" }],
  [
    ["agents_use", "agents_after_untick", "without_tool"],
    {},
    { agents_after_untick: "by_date", agents_use: "api", without_tool: "api" },
  ],
  // Freer in one and stricter in another is freer.
  [
    ["without_tool"],
    { agents_after_untick: "api" },
    { agents_after_untick: "refuse", without_tool: "api" },
  ],
] as const satisfies readonly (readonly [
  readonly string[],
  Partial<AgentsWay>,
  Partial<AgentsWay>,
])[]) {
  test(`${what.join(" and ")}: from ${JSON.stringify(before)} to ${JSON.stringify(after)} is listed and told`, async () => {
    await onPage((told) =>
      Effect.gen(function* freer() {
        yield* both;
        yield* choose(before);
        assert.deepEqual(yield* changes, []);
        yield* choose(after);
        const [change, ...more] = yield* changes;
        assert.ok(change);
        assert.deepEqual(more, []);
        const { at: _at, ...said } = change;
        const { agents_use: _use, ...prior } = { ...STRICT, ...before };
        assert.deepEqual(said, { by: "browser:tab", what, ...prior });
        assert.equal(told.length, 1);
        // The same answer once more changes nothing.
        yield* choose(after);
        assert.equal((yield* changes).length, 1);
        assert.equal(told.length, 1);
      })
    );
  });
}

test("a stricter choice, or one as free as before, is neither listed nor told", async () => {
  await onPage((told) =>
    Effect.gen(function* stricter() {
      yield* both;
      yield* choose({ agents_use: "api" });
      // On the API already, nothing opens more of it.
      yield* choose({
        agents_after_untick: "api",
        agents_use: "api",
        without_tool: "api",
      });
      for (const way of [
        { agents_after_untick: "api", without_tool: "api" },
        { agents_after_untick: "api", without_tool: "undecided" },
        { agents_after_untick: "by_date", without_tool: "api" },
        { agents_after_untick: "by_date" },
        {},
      ] as const) {
        yield* choose(way);
      }
      assert.deepEqual(yield* changes, []);
      assert.deepEqual(told, []);
    })
  );
});

test("turning the tools off is listed and told where agents may go on with the API", async () => {
  await onPage((told) =>
    Effect.gen(function* off() {
      yield* both;
      yield* choose({ agents_after_untick: "api" });
      assert.equal(yield* opened, "RequestRefused");
      yield* turnOff;
      const [change, ...more] = yield* changes;
      assert.deepEqual(change?.what, ["tools_off"]);
      assert.equal(change.by, "browser:tab");
      assert.equal(change.agents_after_untick, "api");
      assert.deepEqual(more, []);
      assert.equal(told.length, 1);
      assert.equal(yield* opened, true);
      const { accounts } = yield* listAccountsLive.handler({
        delivery: false,
        service: "google",
      });
      const way = accounts.find((each) => each.account === "main")?.agents_way;
      assert.ok(way !== undefined && way !== "unknown");
      assert.deepEqual(way.went_back, [change]);
      assert.ok(!("off_listed" in way), "the page has no use for it");
      // Said once for each time: pressing again and the next check add nothing.
      yield* turnOff;
      yield* checkAccountsLive.handler({});
      assert.equal((yield* changes).length, 1);
      assert.equal(told.length, 1);
    })
  );
});

test("turned off where agents then stop, nothing is listed until the person lets them go on", async () => {
  await onPage((told) =>
    Effect.gen(function* stops() {
      yield* both;
      yield* choose({});
      yield* turnOff;
      yield* checkAccountsLive.handler({});
      assert.deepEqual(yield* changes, []);
      assert.deepEqual(told, []);
      assert.equal(yield* opened, "RequestRefused");
      const record = yield* main;
      const { account_id = "" } = record;
      yield* keepAgentsWay(
        { ...record, account_id },
        { ...STRICT, agents_after_untick: "api" },
        yield* now
      );
      // That change says it already: the next check tells of it and lists no other.
      yield* checkAccountsLive.handler({});
      assert.deepEqual(
        (yield* changes).map(({ what }) => what),
        [["agents_after_untick"]]
      );
      assert.equal(told.length, 1);
      assert.equal(yield* opened, true);
    })
  );
});

test("tools turned off on any other way open nothing until a check has listed it, each time anew", async () => {
  await onPage((told) =>
    Effect.gen(function* elsewhere() {
      yield* both;
      yield* choose({ agents_after_untick: "api" });
      for (const [index, mark] of ["first", "second"].entries()) {
        yield* updateAccount(yield* main, (current) => ({
          ...current,
          left_out: [OWN],
          left_out_marks: { [OWN]: mark },
        }));
        assert.equal(yield* opened, "RequestRefused", mark);
        yield* checkAccountsLive.handler({});
        const listed = yield* changes;
        assert.equal(listed.length, index + 1);
        assert.deepEqual(listed.at(-1)?.what, ["tools_off"]);
        assert.equal(told.length, index + 1);
        assert.equal(yield* opened, true, mark);
      }
    })
  );
});

test("what was turned off stays open once the person has seen it", async () => {
  await onPage(() =>
    Effect.gen(function* seen() {
      yield* both;
      yield* choose({ agents_after_untick: "api" });
      yield* turnOff;
      const { account, account_id = "" } = yield* main;
      const [change] = yield* changes;
      assert.ok(change);
      yield* agentsWaySeenLive.handler({
        account,
        account_id,
        at: change.at,
        service: "google",
      });
      assert.deepEqual(yield* changes, []);
      assert.equal(yield* opened, true);
    })
  );
});

test("a turning off listed late opens nothing for a later one", async () => {
  await onPage(() =>
    Effect.gen(function* late() {
      yield* both;
      yield* choose({ agents_after_untick: "api" });
      const on = yield* main;
      const off = (mark: string) => ({
        ...on,
        left_out: [OWN],
        left_out_marks: { [OWN]: mark },
      });
      // Turned off and on again elsewhere before the first is listed.
      yield* noteToolsOff(off("first"), "browser:tab");
      assert.equal(yield* opened, "RequestRefused");
      yield* updateAccount(on, () => off("second"));
      assert.equal(yield* opened, "RequestRefused");
    })
  );
});

test("a choice of the tools names all three, so none made on the API comes along unseen", () => {
  const whole = {
    account: "main",
    account_id: "00000000-0000-4000-8000-000000000001",
    service: "google",
    ...STRICT,
  };
  const isTaken = Schema.is(chooseAgentsWay.input);
  assert.ok(isTaken(whole));
  for (const left of ["agents_after_untick", "without_tool"] as const) {
    assert.ok(!isTaken(Struct.omit(whole, [left])), left);
  }
});

test("where the person cannot be told, the change is in the list all the same", async () => {
  await onPage(
    (told) =>
      Effect.gen(function* untold() {
        yield* both;
        yield* choose({ agents_after_untick: "api" });
        yield* turnOff;
        assert.equal(told.length, 1);
        assert.deepEqual(
          (yield* changes).map(({ what }) => what),
          [["tools_off"]]
        );
        assert.equal(yield* opened, true);
      }),
    false
  );
});
