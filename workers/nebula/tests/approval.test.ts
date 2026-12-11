// Changing the membership moves the person's money: one class, served behind the rules' guard.
// Nothing here is a person's approval of exactly that change, and nothing implements it, so
// nothing happens however the rules answer: a held call never runs; one let through by a standing
// rule, by the rules' permissive mode, or served with no guard at all refuses with NotOffered.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  call,
  decide,
  implement,
  serve,
  testLayer,
} from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { changeMembership, NotOffered } from "../src/contracts.ts";
import { moneyLive, spending } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

type Decision = typeof decide.output.Type;

const HOLD: Decision = {
  decision: "hold",
  evaluated: ["money:hold"],
  reason: "it moves the person's money",
  rule: "money",
  sentence: "A person approves what moves money.",
};

/** A rule someone set to let it through every time. */
const STANDING: Decision = {
  decision: "continue",
  evaluated: ["always-allow:continue"],
  reason: "a person chose to always allow it",
  rule: "always-allow",
  sentence: "Always allow Nebula.",
};

/** The rules in mode off: every call continues, no rule asked. */
const PERMISSIVE: Decision = {
  decision: "continue",
  evaluated: [],
  reason: "the rules are off",
  sentence: "Every call continues.",
};

const CHANGES = [
  { action: "cancel" },
  { action: "change_plan", plan: "annual" },
  { account: "personal", action: "resume" },
] as const;

/**
 * Every membership change, on the worker as it is served (behind the guard, the rules answering
 * `decision`) or with no guard at all. What each failed with, what the rules were told, and what
 * reached the handler.
 */
const attempt = async (decision: Decision | "no guard") => {
  const asked: (string | undefined)[] = [];
  const events: WideEvent[] = [];
  const rules = serve(
    implement(decide, (question) =>
      Effect.sync(() => {
        asked.push(question.facts.effect);
        return decision === "no guard" ? PERMISSIVE : decision;
      })
    )
  );
  const money = decision === "no guard" ? serve(...moneyLive) : spending;
  const worker = Layer.mergeAll(money, rules).pipe(
    Layer.provide(settings.of({ include_podcasts: true })),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const failures = await Effect.runPromise(
    Effect.all(
      CHANGES.map((input) => Effect.flip(call(changeMembership, input)))
    ).pipe(Effect.provide(worker))
  );
  const reached = events.filter(({ nebula }) => nebula !== undefined);
  return { asked, failures, reached };
};

await test("a held call never runs: a hold alone is no approval", async () => {
  const { asked, failures, reached } = await attempt(HOLD);
  for (const failed of failures) {
    assert.ok(failed instanceof CallFailed);
    assert.equal(failed.code, "held");
  }
  assert.deepEqual(asked, ["write", "write", "write"]);
  assert.equal(reached.length, 0);
});

/** A call the rules let through, for whatever reason, is no approval: it changes nothing. */
const letThrough = async (name: string, decision: Decision | "no guard") => {
  await test(`a call let through by ${name} changes nothing`, async () => {
    const { failures } = await attempt(decision);
    for (const failed of failures) {
      assert.ok(failed instanceof NotOffered);
    }
  });
};

await letThrough("a standing rule", STANDING);
await letThrough("the rules' permissive mode", PERMISSIVE);
await letThrough("no guard at all", "no guard");

await test("the change tells the rules it writes, for the account it names", () => {
  const { guarding } = changeMembership;
  assert.ok(guarding !== undefined && "facts" in guarding);
  assert.deepEqual(guarding.facts({ account: "personal", action: "cancel" }), {
    account: "personal",
    effect: "write",
  });
  assert.deepEqual(guarding.facts({ action: "cancel" }), { effect: "write" });
  assert.notEqual(changeMembership.readOnly, true);
});
