// gateway::team::health hands the page watch::status exactly as it was sent, figures withheld as
// null included; a refusal or failure stays one; a gateway not configured for a team pool says so
// without asking the Watch worker anything; and an answer the page may not show is refused.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { CallFailed, implement } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import {
  StatusView,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "../src/team/panels-contract.ts";
import type { StatusView as View } from "../src/team/panels-contract.ts";
import { notConfigured, watchStatus } from "../src/team/pending-sources.ts";
import { configured, worldOf } from "./team-world.ts";

const AT = Date.UTC(2026, 11, 14, 12, 0);
const QUARTER = 15 * 60_000;

const published: View = {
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
      deficit: 1250.5,
      exactAt: AT - QUARTER,
      exhaustionAt: AT + 4 * QUARTER,
      healthy: 3,
      level: "tight",
      nextResetAt: AT + 8 * QUARTER,
      paid: 4,
      provider: "claude",
      unit: "tokens",
    },
  ],
};

const withheld: View = {
  asOf: AT,
  incidents: [],
  providers: [
    {
      deficit: null,
      exactAt: null,
      exhaustionAt: null,
      healthy: 2,
      level: "ok",
      nextResetAt: AT + 8 * QUARTER,
      paid: 2,
      provider: "claude",
      unit: null,
    },
    {
      deficit: 0,
      exactAt: AT,
      exhaustionAt: AT + QUARTER,
      healthy: 0,
      level: "exhausted",
      nextResetAt: null,
      paid: 1,
      provider: "codex",
      unit: "requests",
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
  ["published", published],
  ["withheld", withheld],
] as const) {
  test(`the page gets watch::status byte for byte (${name} figures)`, async () => {
    const { asked, source } = answering(view);
    const world = await worldOf(source, configured);
    const direct = await Effect.runPromise(world.sourceSent());
    const through = await Effect.runPromise(world.healthSent());
    assert.equal(JSON.stringify(through), JSON.stringify(direct));
    assert.deepEqual(await Effect.runPromise(world.health()), view);
    assert.equal(asked.count, 3);
  });
}

test("a withheld figure arrives as null, never as zero", async () => {
  const { source } = answering(withheld);
  const world = await worldOf(source, configured);
  const view = await Effect.runPromise(world.health());
  const [hidden, zero] = view.providers;
  assert.deepEqual(
    [hidden?.deficit, hidden?.exhaustionAt, hidden?.exactAt],
    [null, null, null]
  );
  assert.equal(zero?.deficit, 0);
});

test("not configured for a team pool: the gateway says so and asks the Watch worker nothing", async () => {
  const { asked, source } = answering(published);
  const world = await worldOf(source, notConfigured);
  const failure = await Effect.runPromise(Effect.flip(world.health()));
  assert.ok(failure instanceof TeamNotConfigured, String(failure));
  assert.equal(asked.count, 0);
});

test("a failure of watch::status stays a failure", async () => {
  const failing = implement(watchStatus, () =>
    Effect.die(new Error("readings unavailable"))
  );
  const world = await worldOf(failing, configured);
  const failure = await Effect.runPromise(Effect.flip(world.health()));
  assert.ok(failure instanceof CallFailed, String(failure));
  assert.equal(failure.functionId, watchStatus.id);
});

test("a refusal of watch::status stays a refusal", async () => {
  // The Watch worker serving watch::status to its own page only: the engine refuses the gateway.
  const refusing = defineFunction({ ...watchSpec, callers: "app" });
  const world = await worldOf(
    implement(refusing, () => Effect.succeed(published)),
    configured
  );
  const failure = await Effect.runPromise(Effect.flip(world.health()));
  assert.ok(failure instanceof CallFailed, String(failure));
  assert.equal(failure.code, "denied");
});

test("an answer with a field the page may not show is refused, not trimmed", async () => {
  // A later watch::status that also sends its readiness hours.
  const later = defineFunction({
    ...watchSpec,
    output: Schema.Struct({ ...StatusView.fields, readiness: Schema.Int }),
  });
  const world = await worldOf(
    implement(later, () => Effect.succeed({ ...published, readiness: 24 })),
    configured
  );
  const failure = await Effect.runPromise(Effect.flip(world.health()));
  assert.ok(failure instanceof UnexpectedTeamAnswer, String(failure));
});
