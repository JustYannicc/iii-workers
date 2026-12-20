// gateway::team::health hands the page watch::status's answer as the same value, asking it with
// exactly `{}`; a refusal or failure stays one, under a fixed message; a gateway not configured for
// a team pool says so without asking the Watch worker anything; and an answer the page may not
// show (a capacity figure, an unknown incident kind, an extra field) is refused, not trimmed.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { CallFailed, implement } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import {
  IncidentView,
  ProviderView,
  StatusView,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "../src/team/panels-contract.ts";
import type { StatusView as View } from "../src/team/panels-contract.ts";
import { notConfigured, watchStatus } from "../src/team/pending-sources.ts";
import { configured, worldOf } from "./team-world.ts";

const AT = Date.UTC(2026, 11, 14, 12, 0);
const QUARTER = 15 * 60_000;

// As watch::status answers in v1: no exact capacity figure, ever, nor its unit.
const exact = {
  deficit: null,
  exactAt: null,
  exhaustionAt: null,
  unit: null,
} as const;

const tight: View = {
  asOf: AT,
  incidents: [
    {
      kind: "heartbeat",
      openedAt: null,
      provider: "codex",
      severity: "warning",
      updatedAt: null,
    },
  ],
  providers: [
    {
      ...exact,
      healthy: 3,
      level: "tight",
      nextResetAt: AT + 8 * QUARTER,
      paid: 4,
      provider: "claude",
    },
  ],
};

const mixed: View = {
  asOf: AT,
  incidents: [],
  providers: [
    {
      ...exact,
      healthy: 2,
      level: "ok",
      nextResetAt: AT + 8 * QUARTER,
      paid: 2,
      provider: "claude",
    },
    {
      ...exact,
      healthy: 0,
      level: "exhausted",
      nextResetAt: null,
      paid: 1,
      provider: "codex",
    },
  ],
};

// watch::status as the Watch worker defines it, to serve a variant of.
const watchSpec = {
  description: watchStatus.description,
  id: watchStatus.id,
  input: Schema.Struct({}),
  output: StatusView,
  readOnly: true,
} as const;

/** A stand-in for the Watch worker answering `view`, counting what it is asked. */
const answering = (view: View) => {
  const asked = { count: 0 };
  const source = implement(watchStatus, () =>
    Effect.sync(() => {
      asked.count += 1;
      return view;
    })
  );
  return { asked, source };
};

for (const [name, view] of [
  ["one provider, an incident", tight],
  ["two providers, an unknown reset", mixed],
] as const) {
  test(`the page gets watch::status's answer as the same value, asked with exactly {} (${name})`, async () => {
    const { asked, source } = answering(view);
    const world = await worldOf(source, configured);
    const direct = await Effect.runPromise(world.sourceSent());
    const through = await Effect.runPromise(world.healthSent());
    // The same value; the same JSON too here, since both encode in the contract's field order.
    assert.deepEqual(through, direct);
    assert.equal(JSON.stringify(through), JSON.stringify(direct));
    assert.deepEqual(await Effect.runPromise(world.health()), view);
    assert.equal(asked.count, 3);
    assert.deepEqual(world.sourceAsked, ["{}", "{}"]);
  });
}

test("not configured for a team pool: the gateway says so and asks the Watch worker nothing", async () => {
  const { asked, source } = answering(tight);
  const world = await worldOf(source, notConfigured);
  const failure = await Effect.runPromise(Effect.flip(world.health()));
  assert.ok(failure instanceof TeamNotConfigured, String(failure));
  assert.equal(asked.count, 0);
});

test("a failure of watch::status stays a failure, and its words do not reach the page", async () => {
  const failing = implement(watchStatus, () =>
    Effect.die(new Error("claude: 12345 tokens left, exhausted at 03:17"))
  );
  const world = await worldOf(failing, configured);
  const failure = await Effect.runPromise(Effect.flip(world.health()));
  assert.ok(failure instanceof CallFailed, String(failure));
  assert.equal(failure.functionId, watchStatus.id);
  assert.equal(failure.code, "invocation_failed");
  assert.equal(failure.message, "The pool's health source did not answer");
  assert.doesNotMatch(JSON.stringify(failure), /12345|03:17|tokens/u);
});

test("a refusal of watch::status stays a refusal", async () => {
  // The Watch worker serving watch::status to its own page only: the engine refuses the gateway.
  const refusing = defineFunction({ ...watchSpec, callers: "app" });
  const world = await worldOf(
    implement(refusing, () => Effect.succeed(tight)),
    configured
  );
  const failure = await Effect.runPromise(Effect.flip(world.health()));
  assert.ok(failure instanceof CallFailed, String(failure));
  assert.equal(failure.code, "denied");
  assert.equal(failure.message, "The pool's health source did not answer");
});

// A later watch::status, looser than v1: any of its figures may be a number, any incident kind a word.
const LooseProvider = Schema.Struct({
  ...ProviderView.fields,
  deficit: Schema.NullOr(Schema.Finite),
  exactAt: Schema.NullOr(Schema.Int),
  exhaustionAt: Schema.NullOr(Schema.Int),
  unit: Schema.NullOr(Schema.String),
});
const LooseIncident = Schema.Struct({
  ...IncidentView.fields,
  kind: Schema.String,
});
const looser = defineFunction({
  ...watchSpec,
  output: Schema.Struct({
    ...StatusView.fields,
    incidents: Schema.Array(LooseIncident),
    providers: Schema.Array(LooseProvider),
  }),
});

const refusedFrom = async (answer: typeof looser.output.Type) => {
  const world = await worldOf(
    implement(looser, () => Effect.succeed(answer)),
    configured
  );
  return await Effect.runPromise(Effect.flip(world.health()));
};

for (const [field, value] of [
  ["deficit", 0],
  ["exactAt", AT],
  ["exhaustionAt", AT],
  ["unit", "tokens"],
] as const) {
  test(`a source that sends ${field} is refused, so it never reaches a tab`, async () => {
    const [provider] = tight.providers;
    assert.ok(provider);
    const failure = await refusedFrom({
      ...tight,
      providers: [{ ...provider, [field]: value }],
    });
    assert.ok(failure instanceof UnexpectedTeamAnswer, String(failure));
  });
}

test("an incident of a kind outside v1's health checks is refused", async () => {
  const failure = await refusedFrom({
    ...tight,
    incidents: [
      {
        kind: "quota",
        openedAt: null,
        provider: "claude",
        severity: "critical",
        updatedAt: null,
      },
    ],
  });
  assert.ok(failure instanceof UnexpectedTeamAnswer, String(failure));
});

test("an answer with a field the page may not show is refused, not trimmed", async () => {
  // A later watch::status that also sends its readiness hours.
  const later = defineFunction({
    ...watchSpec,
    output: Schema.Struct({ ...StatusView.fields, readiness: Schema.Int }),
  });
  const world = await worldOf(
    implement(later, () => Effect.succeed({ ...tight, readiness: 24 })),
    configured
  );
  const failure = await Effect.runPromise(Effect.flip(world.health()));
  assert.ok(failure instanceof UnexpectedTeamAnswer, String(failure));
});
