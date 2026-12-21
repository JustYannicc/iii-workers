// The drill's calls and how they are made: every watch::status call of the call list, in order,
// through gateway::team::health as the page makes it, against a source at the call's clock.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import type { Implementation } from "iii-effect";

import type { StatusView } from "../../src/team/panels-contract.ts";
import { watchStatus } from "../../src/team/pending-sources.ts";
import { configured, worldOf } from "../team-world.ts";
import { levelAt, statusAt } from "./fixture.ts";
import { CLOCKS } from "./pool.ts";
import type { Pool } from "./pool.ts";

const Calls = Schema.Array(
  Schema.Struct({
    cases: Schema.optionalKey(Schema.Array(Schema.Int)),
    clock: Schema.String,
    fn: Schema.String,
    input: Schema.Record(Schema.String, Schema.Unknown),
    note: Schema.optionalKey(Schema.String),
  })
);

export const callsFile = readFileSync(
  new URL("calls.json", import.meta.url),
  "utf-8"
);
export const calls = Schema.decodeUnknownSync(Schema.fromJsonString(Calls))(
  callsFile
);

const health = calls.filter((call) => call.fn === watchStatus.id);

/** What watch::status is asked: nothing. */
export type Asked = (typeof watchStatus.json.input)["Type"];

/** A source of watch::status that reads the clock it is handed. */
export type Source<I, O, E> = (clock: {
  readonly now: number;
}) => Implementation<I, O, E, never>;

/**
 * What answers watch::status behind the gateway: the stand-in over the synthetic pool, as v1
 * answers. Swap this line for the Watch worker's own handler once it lands.
 */
export const watchStatusSource =
  (pool: Pool): Source<Asked, StatusView, never> =>
  (clock) =>
    implement(watchStatus, () => Effect.sync(() => statusAt(pool, clock.now)));

/** Every watch::status call of the list, through gateway::team::health, by clock. */
export const answersFrom = async <I, O, E>(source: Source<I, O, E>) => {
  const clock = { now: 0 };
  const world = await worldOf(source(clock), configured);
  // One call after the other (Effect.all runs them in order): each sets the source's clock.
  return await Effect.runPromise(
    Effect.all(
      health.map((call) =>
        Effect.gen(function* answerAt() {
          const now = CLOCKS.get(call.clock);
          assert.ok(now !== undefined, `no time for clock ${call.clock}`);
          clock.now = now;
          const sent = JSON.stringify(yield* world.healthSent());
          const view: StatusView = yield* world.health();
          return { clock: call.clock, now, sent, view };
        })
      )
    )
  );
};

export const answers = async (pool: Pool) =>
  await answersFrom(watchStatusSource(pool));

export type Seen = Awaited<ReturnType<typeof answers>>;

/** What of a view is the same for every provider: its time and its incidents. */
const rest = ({ asOf, incidents }: StatusView) =>
  JSON.stringify({ asOf, incidents });

/**
 * Where two neighbours' answers differ beyond what is allowed: everything is byte-identical but a
 * provider's level, and each side's level is exactly what the source-owned rules give for its own
 * history, so the two may differ only where the rules say they do.
 */
export const neighbourLeaks = (
  pools: readonly [Pool, Pool],
  seen: readonly [Seen, Seen]
): string[] => {
  const [poolA, poolB] = pools;
  const [a, b] = seen;
  return a.flatMap((entry, index) => {
    const other = b[index];
    if (other === undefined) {
      return [`${entry.clock}: missing`];
    }
    const leaks =
      rest(entry.view) === rest(other.view)
        ? []
        : [`${entry.clock}: ${rest(entry.view)} / ${rest(other.view)}`];
    return [
      ...leaks,
      ...entry.view.providers.flatMap((provider, at) => {
        const twin = other.view.providers[at];
        const { level, ...shown } = provider;
        if (twin === undefined) {
          return [`${entry.clock} ${provider.provider}: missing`];
        }
        const { level: twinLevel, ...twinShown } = twin;
        const expected = [
          levelAt(poolA, provider.provider, entry.now),
          levelAt(poolB, provider.provider, entry.now),
        ];
        return [
          ...(JSON.stringify(shown) === JSON.stringify(twinShown)
            ? []
            : [
                `${entry.clock} ${provider.provider}: ${JSON.stringify([shown, twinShown])}`,
              ]),
          ...(level === expected[0] && twinLevel === expected[1]
            ? []
            : [
                `${entry.clock} ${provider.provider}: level ${level} / ${twinLevel}, the rules give ${expected.join(" / ")}`,
              ]),
        ];
      }),
    ];
  });
};
