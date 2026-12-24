// A call approval-gate runs itself after a person's yes, for a client outside iii's chats, against
// a function that is really guarded: iii-effect's guard asks this worker's own rules::decide, and
// the handler runs or does not. Only the gate's name with the gate's own session counts as that.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import {
  call,
  defineFunction,
  guard,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import type { CallOptions } from "iii-effect";
import { test } from "vitest";

import { list } from "../src/contracts.ts";
import { decideLive, listLive, rulesLive } from "../src/decide.ts";
import { kindOf } from "../src/evaluate.ts";
import { settings } from "../src/settings.ts";
import type { RulesSettings } from "../src/settings.ts";

const stored = (value: Schema.Json): RulesSettings =>
  Schema.decodeUnknownSync(Schema.toCodecJson(settings.schema))(value);

const Account = Schema.Struct({ account: Schema.String });
const guarded = (id: string) =>
  defineFunction({
    description: "Says that it ran.",
    guard: { facts: ({ account }) => ({ account, effect: "write" as const }) },
    id,
    input: Account,
    output: Account,
  });
const send = guarded("mail::send");
const purge = guarded("mail::purge");
const note = guarded("notes::write");

const RULES = stored({
  rules: {
    "held-account-writes": { heldAccounts: ["home"] },
    "never-run": { functions: ["mail::purge"] },
  },
});
const GATE = { worker: "approval-gate" };
const HARNESS = { worker: "harness" };
const session = `out_${"0".repeat(32)}`;
const stamp = { __approval_session: session };
const both = { ...stamp, __harness_session: session };

/** How a guarded call ended: `ran`, or the code it was refused with; and what the caller reads. */
const outcome = async (
  spec: typeof send,
  caller: { readonly worker: string },
  metadata: CallOptions["metadata"],
  current: RulesSettings = RULES,
  account = "home"
) => {
  const ran: string[] = [];
  const says = (contract: typeof send) =>
    implement(contract, (input) =>
      Effect.sync(() => {
        ran.push(contract.id);
        return input;
      })
    );
  const worker = testLayer({ caller });
  const rules = serve(decideLive, listLive, ...rulesLive).pipe(
    Layer.provide(settings.of(current))
  );
  const live = Layer.mergeAll(
    rules,
    serve(says(send), says(purge), says(note)).pipe(Layer.provide(guard()))
  ).pipe(Layer.provideMerge(worker));
  const result = await Effect.runPromise(
    Effect.result(
      call(spec, { account }, metadata === undefined ? {} : { metadata })
    ).pipe(Effect.provide(live))
  );
  const ended = result._tag === "Success" ? "ran" : result.failure.code;
  assert.deepEqual(ran, ended === "ran" ? [spec.id] : []);
  return {
    ended,
    message: result._tag === "Success" ? "" : result.failure.message,
  };
};

test("what a person approved runs, where no rule answers and where a rule would hold it", async () => {
  const [unanswered, held] = await Promise.all([
    outcome(note, GATE, stamp, RULES, "work"),
    outcome(send, GATE, stamp),
  ]);
  assert.equal(unanswered.ended, "ran");
  assert.equal(held.ended, "ran");
});

test("a rule that refuses still refuses what a person approved", async () => {
  const { ended, message } = await outcome(purge, GATE, stamp);
  assert.equal(ended, "denied");
  assert.match(message, /by the rule never-run/u);
});

test("where strangers are refused by default, so is what says it was approved, unless a person set it", async () => {
  const strict = stored({ whenNoRuleApplies: { unknown: "deny" } });
  const refused = await outcome(note, GATE, stamp, strict);
  assert.equal(refused.ended, "denied");
  assert.match(refused.message, /whenNoRuleApplies\.unknown/u);
  const opened = stored({
    whenNoRuleApplies: { approved: "continue", unknown: "deny" },
  });
  const [runs, stranger] = await Promise.all([
    outcome(note, GATE, stamp, opened),
    outcome(note, GATE, undefined, opened),
  ]);
  assert.equal(runs.ended, "ran");
  assert.equal(stranger.ended, "denied");
});

test("where agents are refused by default, so is it, since an agent asked for it, unless a person set it", async () => {
  const refused = await outcome(
    note,
    GATE,
    stamp,
    stored({ whenNoRuleApplies: { agent: "deny" } })
  );
  assert.equal(refused.ended, "denied");
  assert.match(refused.message, /whenNoRuleApplies\.agent/u);
  const opened = stored({
    whenNoRuleApplies: { agent: "deny", approved: "continue" },
  });
  const { ended } = await outcome(note, GATE, stamp, opened);
  assert.equal(ended, "ran");
});

test("a person may refuse it where strangers are only held or let through", async () => {
  const ended = await Promise.all(
    (["hold", "continue"] as const).map(async (unknown) => {
      const [unset, set] = await Promise.all([
        outcome(note, GATE, stamp, stored({ whenNoRuleApplies: { unknown } })),
        outcome(
          note,
          GATE,
          stamp,
          stored({ whenNoRuleApplies: { approved: "deny", unknown } })
        ),
      ]);
      return [unset.ended, set.ended];
    })
  );
  assert.deepEqual(ended, [
    ["ran", "denied"],
    ["ran", "denied"],
  ]);
});

/** What rules::list says becomes of an approved call no rule answers. */
const listed = async (current: RulesSettings) => {
  const { whenNoRuleApplies } = await Effect.runPromise(
    call(list, {}).pipe(
      Effect.provide(
        serve(listLive).pipe(
          Layer.provide(settings.of(current)),
          Layer.provideMerge(testLayer())
        )
      )
    )
  );
  return whenNoRuleApplies.approved;
};

test("rules::list says what the default for an approved call comes to", async () => {
  assert.equal(await listed(RULES), "continue");
  assert.equal(
    await listed(stored({ whenNoRuleApplies: { unknown: "deny" } })),
    "deny"
  );
});

test("the gate's name alone, its session from anyone else, and both sessions at once stay held", async () => {
  const held = await Promise.all([
    outcome(send, GATE, undefined),
    outcome(note, GATE, undefined),
    outcome(note, GATE, { __approval_session: "" }),
    outcome(note, GATE, { __harness_session: session }),
    outcome(note, GATE, both),
    outcome(note, { worker: "stranger" }, stamp),
    outcome(note, { worker: "mcp-server" }, stamp),
    outcome(note, HARNESS, stamp),
  ]);
  assert.deepEqual(
    held.map(({ ended }) => ended),
    held.map(() => "held")
  );
});

test("an observer's delivery is never what a person approved, even under the gate's name", async () => {
  // The engine delivers in its own name; whoever creates the observer writes its metadata.
  const { ended } = await outcome(note, GATE, {
    ...stamp,
    __test_observer: "anyone's",
  });
  assert.equal(ended, "held");
});

test("a stored callerKinds needs no new line; one of its own that fits the gate's name comes first", () => {
  const approved = { caller: GATE, metadata: stamp };
  assert.equal(kindOf(approved, RULES.callerKinds), "approved");
  assert.equal(kindOf(approved, []), "approved");
  assert.equal(kindOf({ caller: GATE }, []), "unknown");
  assert.equal(
    kindOf(approved, [{ kind: "agent", worker: "approval-gate" }]),
    "agent"
  );
  assert.equal(kindOf(approved, [{ kind: "unknown", worker: "*" }]), "unknown");
  // A line that says approved is not enough: the call has to carry the gate's session.
  const renamed = [{ kind: "approved", worker: "our-gate" }] as const;
  const caller = { worker: "our-gate" };
  assert.equal(kindOf({ caller, metadata: stamp }, renamed), "approved");
  assert.equal(kindOf({ caller }, renamed), "unknown");
});
