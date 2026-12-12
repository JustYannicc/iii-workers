// Changing the membership spends the person's money, and nothing serves its route: it refuses with
// NotOffered at once, before anything is asked of approval-gate. However the gate decided (a hold,
// a standing rule, its permissive mode, no guard, or the person's exact allow), the call refuses
// with NotOffered, no allow is spent, and nothing is sent. A call the rules hold never runs.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Layer, Option, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  call,
  decide,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import type { Mode } from "person-approval/testing";

import manifest from "../package.json" with { type: "json" };
import {
  changeMembership,
  describeMembershipChange,
  NotOffered,
} from "../src/contracts.ts";
import {
  describeMembershipChangeLive,
  moneyLive,
  spending,
} from "../src/functions.ts";
import { reasonFor, refusals, ROUTE } from "../src/refusals.ts";
import { settings } from "../src/settings.ts";

type Decision = typeof decide.output.Type;

const HOLD: Decision = {
  decision: "hold",
  evaluated: ["money:hold"],
  reason: "it spends the person's money",
  rule: "money",
  sentence: "A person approves what spends money.",
};

/** The rules letting the call through: a rule someone set to allow it every time. */
const CONTINUE: Decision = {
  decision: "continue",
  evaluated: ["always-allow:continue"],
  reason: "a person chose to always allow it",
  rule: "always-allow",
  sentence: "Always allow Nebula.",
};

/** The change a person would approve, and the session of the agent's turn it came from. */
const CHANGE = {
  account: "personal",
  action: "change_plan",
  charge: { cents: 599, currency: "USD" },
  plan: "annual",
} as const;
const SESSION = "session-1";
/** The function a wide event is of, where it is one function's. */
const ranFunction = Schema.decodeUnknownOption(
  Schema.Struct({ iii: Schema.Struct({ function: Schema.String }) })
);
const FROM_SESSION = { metadata: { __harness_session: SESSION } };

/**
 * The membership change on the worker as it is served (behind the guard, the rules answering
 * `decision`) or with no guard at all, with approval-gate's receipts standing in as the gate
 * decided (`mode`). The call is made as the agent harness makes it. What it failed with, what the
 * rules were told, what was asked of the gate and how many allows it still holds, and the
 * functions that ran.
 */
const attempt = async (decision: Decision | "no guard", mode: Mode) => {
  const asked: (string | undefined)[] = [];
  const events: WideEvent[] = [];
  const gate = new GateStandIn();
  if (mode === "person_allows") {
    gate.allow(changeMembership, CHANGE, SESSION);
  } else {
    gate.decide(mode, SESSION, changeMembership.id, CHANGE);
  }
  const rules = serve(
    implement(decide, (question) =>
      Effect.sync(() => {
        asked.push(question.facts.effect);
        return decision === "no guard" ? CONTINUE : decision;
      })
    )
  );
  const money = decision === "no guard" ? serve(...moneyLive) : spending;
  const worker = Layer.mergeAll(money, rules, serve(gate.consume)).pipe(
    Layer.provide(settings.of({ include_podcasts: true })),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "harness" },
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const failure = await Effect.runPromise(
    Effect.flip(call(changeMembership, CHANGE, FROM_SESSION)).pipe(
      Effect.provide(worker)
    )
  );
  const ran = events.map((event) =>
    Option.getOrUndefined(
      Option.map(ranFunction(event), ({ iii }) => iii.function)
    )
  );
  return { asked, events, failure, gate, ran };
};

await test("a call the rules hold never runs", async () => {
  const { asked, events, failure, gate, ran } = await attempt(HOLD, "hold");
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "held");
  assert.deepEqual(asked, ["write"]);
  assert.ok(events.every(({ nebula }) => nebula === undefined));
  assert.deepEqual(gate.asked, []);
  // The guard refuses inside the invocation, before its handler: the rules' question, then the call.
  assert.deepEqual(ran, ["rules::decide", changeMembership.id]);
});

/** However approval-gate decided, the call refuses with NotOffered and spends no allow. */
const refusesWhatever = async (
  name: string,
  decision: Decision | "no guard",
  mode: Mode
) => {
  await test(`a call after ${name} refuses with NotOffered, spends no allow and sends nothing`, async () => {
    const { failure, gate, ran } = await attempt(decision, mode);
    assert.ok(failure instanceof NotOffered);
    const { membershipChange } = refusals;
    assert.deepEqual(
      {
        capability: failure.capability,
        reason: failure.reason,
        route: failure.route,
      },
      {
        capability: membershipChange.capability,
        reason: reasonFor(membershipChange),
        route: ROUTE,
      }
    );
    assert.match(failure.capability, /^[a-z]/u);
    // Nothing was asked of approval-gate, and the person's allow, where there was one, is unspent.
    assert.deepEqual(gate.asked, []);
    assert.equal(gate.size, mode === "person_allows" ? 1 : 0);
    // Nothing else ran: the rules' question, where there is a guard, and the refusal.
    assert.deepEqual(
      ran,
      decision === "no guard"
        ? [changeMembership.id]
        : ["rules::decide", changeMembership.id]
    );
  });
};

await refusesWhatever("a hold the gate kept", CONTINUE, "hold");
await refusesWhatever("a standing rule", CONTINUE, "allow_rule");
await refusesWhatever("the rules' permissive mode", CONTINUE, "full");
await refusesWhatever("no guard at all", "no guard", "grant");
await refusesWhatever("the person's exact allow", CONTINUE, "person_allows");

await test("the refused change says on its wide event what it refused, for which account, with the podcasts setting", async () => {
  const { events, failure } = await attempt("no guard", "grant");
  assert.ok(failure instanceof NotOffered);
  const event = events.find(
    (each) =>
      Option.getOrUndefined(
        Option.map(ranFunction(each), ({ iii }) => iii.function)
      ) === changeMembership.id
  );
  assert.deepEqual(event?.nebula, {
    account: CHANGE.account,
    include_podcasts: true,
    refused: refusals.membershipChange.capability,
  });
  assert.equal(event?.refused, changeMembership.refuses);
});

await test("the change tells the rules it writes, for the account it names, and is marked as spending", () => {
  const { guarding } = changeMembership;
  assert.ok(guarding !== undefined && "facts" in guarding);
  assert.deepEqual(guarding.facts({ account: "personal", action: "cancel" }), {
    account: "personal",
    effect: "write",
  });
  assert.deepEqual(guarding.facts({ action: "cancel" }), { effect: "write" });
  assert.equal(changeMembership.onBehalf, "spends");
});

/** Each membership change a person could be asked to approve, as the contract decodes it. */
const inputs: (typeof changeMembership.input.Type)[] = [
  CHANGE,
  { action: "cancel" },
  {
    account: "personal",
    action: "resume",
    charge: { cents: 599, currency: "USD" },
  },
];

await test("the person approving reads what, which account and how much", async () => {
  const worker = serve(describeMembershipChangeLive).pipe(
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  const summaries = await Effect.runPromise(
    Effect.all(
      inputs.map((input) =>
        call(describeMembershipChange, { arguments: input }).pipe(
          Effect.map(({ summary }) => summary)
        )
      )
    ).pipe(Effect.provide(worker))
  );
  assert.deepEqual(summaries, [
    "Change the Nebula membership of account personal to the annual plan, USD 5.99 each period",
    "Cancel the Nebula membership of the default account at the end of its period",
    "Resume the Nebula membership of account personal, USD 5.99 each period",
  ]);
});

await test("a change that charges must say how much: the contract refuses one without its amount", () => {
  const decode = Schema.decodeUnknownExit(changeMembership.input);
  for (const missing of [
    { action: "change_plan", plan: "annual" },
    { action: "change_plan", charge: { cents: 599, currency: "USD" } },
    { action: "resume" },
  ]) {
    assert.ok(Exit.isFailure(decode(missing)), JSON.stringify(missing));
  }
  for (const input of inputs) {
    assert.ok(Exit.isSuccess(decode(input)));
  }
});
