// Neighbours that differ only in one or two members' activity, or in whether a quarter is
// certified, must get the same answers through gateway::team::health: healthy, paid, nextResetAt,
// unit, asOf and the incidents byte for byte, and on each side exactly the level the source-owned
// rules give for its own history, so the level differs only where the rules say it does, the one
// difference v1 accepts. A stand-in that leaks presence or certification is caught, each way such
// a leak was seen to pass a draw-only drill.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";
import { status } from "watch/contracts";
import { StatusView } from "watch/report";

import type { IncidentView } from "../src/team/panels-contract.ts";
import { UnexpectedTeamAnswer } from "../src/team/panels-contract.ts";
import { answers, answersFrom, neighbourLeaks } from "./differencing/drill.ts";
import type { Asked, Refused, Source } from "./differencing/drill.ts";
import { chainHolds, fewestActive, statusAt } from "./differencing/fixture.ts";
import {
  ALONE,
  basePool,
  idle,
  scaled,
  withDraw,
} from "./differencing/pool.ts";
import type { Pool } from "./differencing/pool.ts";

const base = basePool();

/** m1 alone in a quarter on claude (the base pool) versus that quarter certified by two more. */
const joined = withDraw(
  withDraw(base, "m2", "claude", ALONE, 50),
  "m3",
  "claude",
  ALONE,
  50
);
/** m1 alone in that quarter versus idle in it: presence alone differs. */
const absent = withDraw(base, "m1", "claude", ALONE, 0);

const NEIGHBOURS: readonly [string, Pool][] = [
  ["m1 idle on codex, a slice of two", idle(base, "m1", "codex")],
  ["m1 drawing twice as much on codex", scaled(base, "m1", "codex", 2)],
  ["m1 idle in the quarter it drew alone in", absent],
  ["two more members certifying that quarter", joined],
];

for (const [name, neighbour] of NEIGHBOURS) {
  test(`neighbours get the same answers: ${name}`, async () => {
    const [a, b] = await Promise.all([answers(base), answers(neighbour)]);
    assert.deepEqual(neighbourLeaks([base, neighbour], [a, b]), []);
  });
}

test("a change large enough for the rules to move the level moves it, exactly as they give, and nothing else", async () => {
  const busy = scaled(base, "m9", "claude", 50);
  const [a, b] = await Promise.all([answers(base), answers(busy)]);
  assert.ok(
    a.some((entry, index) => entry.sent !== b[index]?.sent),
    "no answer moved: the drill reaches nothing"
  );
  assert.deepEqual(neighbourLeaks([base, busy], [a, b]), []);
});

/** The v1 stand-in with its answer changed by `change`, as a leaking source would. */
const leaking =
  (
    pool: Pool,
    change: (view: StatusView, now: number) => StatusView
  ): Source<Asked, StatusView, Refused> =>
  (clock) =>
    implement(status, () =>
      Effect.sync(() => change(statusAt(pool, clock.now), clock.now))
    );

const leaksBetween = async (
  pools: readonly [Pool, Pool],
  change: (pool: Pool) => (view: StatusView, now: number) => StatusView
) => {
  const [a, b] = await Promise.all(
    pools.map(async (pool) => await answersFrom(leaking(pool, change(pool))))
  );
  assert.ok(a && b);
  return neighbourLeaks(pools, [a, b]);
};

test("caught: a level that turns unknown when a quarter since the reset was not certified", async () => {
  const found = await leaksBetween([base, joined], (pool) => (view, now) => ({
    ...view,
    providers: view.providers.map((provider) =>
      chainHolds(pool, provider.provider, now)
        ? provider
        : { ...provider, level: "unknown" }
    ),
  }));
  assert.ok(found.length > 0, "a certification leak passed");
});

test("caught: an incident whose kind says how few members were active", async () => {
  const found = await leaksBetween([base, absent], (pool) => (view, now) => ({
    ...view,
    incidents: [
      ...view.incidents,
      ...view.providers.flatMap((provider): IncidentView[] => {
        const fewest = fewestActive(pool, provider.provider, now);
        if (fewest !== 1 && fewest !== 2) {
          return [];
        }
        return [
          {
            kind: fewest === 1 ? "readings" : "heartbeat",
            openedAt: null,
            provider: provider.provider,
            severity: "warning",
            updatedAt: null,
          },
        ];
      }),
    ],
  }));
  assert.ok(found.length > 0, "a head count passed");
});

test("caught: a unit sent only while every quarter was certified is refused before any tab", async () => {
  // Such a source needs a looser contract than v1's, where unit may be a word.
  const looser = defineFunction({
    description: status.description,
    id: status.id,
    input: Schema.Struct({}),
    output: Schema.Struct({
      ...StatusView.fields,
      providers: Schema.Array(
        Schema.Struct({
          deficit: Schema.Null,
          exactAt: Schema.Null,
          exhaustionAt: Schema.Null,
          healthy: Schema.Int,
          level: Schema.Literals(["ok", "tight", "exhausted", "unknown"]),
          nextResetAt: Schema.NullOr(Schema.Int),
          paid: Schema.Int,
          provider: Schema.String,
          unit: Schema.NullOr(Schema.String),
        })
      ),
    }),
    readOnly: true,
  });
  const source: Source<Asked, typeof looser.output.Type, never> = (clock) =>
    implement(looser, () =>
      Effect.sync(() => {
        const view = statusAt(base, clock.now);
        return {
          ...view,
          providers: view.providers.map((provider) => ({
            ...provider,
            unit: chainHolds(base, provider.provider, clock.now)
              ? "tokens"
              : null,
          })),
        };
      })
    );
  await assert.rejects(answersFrom(source), (failure) => {
    assert.ok(failure instanceof UnexpectedTeamAnswer, String(failure));
    return true;
  });
});
