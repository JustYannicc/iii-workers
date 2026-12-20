// Differencing drill for what the team Health panel reads. Every watch::status call of the drill's
// call list goes through gateway::team::health, as the page makes it, against a synthetic pool;
// the answers must not let anyone recover the draw of one or two members:
// - figures scoped to a slice under three members: neighbour byte test (one member changes, no
//   answer moves; a change in a busy slice must move one, or the drill reaches nothing);
// - pool-wide figures: the subtraction audit, with one variable per member, 15-minute quarter
//   and provider, built from the pool's ground truth, never from the answers.
// Calls of functions the gateway does not pass on yet are pending, by name.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { test } from "vitest";

import type { StatusView } from "../src/team/panels-contract.ts";
import { watchStatus } from "../src/team/pending-sources.ts";
import { audit } from "./differencing/audit.ts";
import {
  basePool,
  certifiedQuarterFigures,
  CLOCKS,
  owners,
  readingFigure,
  scaled,
  statusAt,
} from "./differencing/fixture.ts";
import type { Gate, Pool } from "./differencing/fixture.ts";
import { levelsLeak } from "./differencing/levels.ts";
import { configured, worldOf } from "./team-world.ts";

const here = (file: string) => new URL(file, import.meta.url);
const sha256 = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");

const Calls = Schema.Array(
  Schema.Struct({
    cases: Schema.optionalKey(Schema.Array(Schema.Int)),
    clock: Schema.String,
    fn: Schema.String,
    input: Schema.Record(Schema.String, Schema.Unknown),
    note: Schema.optionalKey(Schema.String),
  })
);
const callsFile = readFileSync(here("differencing/calls.json"), "utf-8");
const calls = Schema.decodeUnknownSync(Schema.fromJsonString(Calls))(callsFile);

test("the drill's inputs are the pinned ones", () => {
  // The call list as written here, and as first written (one-space JSON).
  assert.equal(
    sha256(callsFile),
    "4ef8d4fd6f688e2165481e3a6c7ea12f88dd04d951b0db071921b31e58a22682"
  );
  assert.equal(
    sha256(`${JSON.stringify(JSON.parse(callsFile), null, 1)}\n`),
    "1f8af5630674435e25bf87f8ec5c941d640c0e7992cd444b0c0922f91654152c"
  );
  assert.equal(
    sha256(readFileSync(here("differencing/audit.ts"))),
    "e31eb6f9f0aa44ea7ece23874bdb3d2a78036820c03b184e94a750ce67dbed98"
  );
  assert.equal(
    sha256(readFileSync(here("differencing/levels.ts"))),
    "27e9549a1f36181e29f8daf1b3c31134535e68040a39fd857167ca2fc93a3526"
  );
  assert.equal(calls.length, 200);
});

const health = calls.filter((call) => call.fn === watchStatus.id);

/**
 * What answers watch::status behind the gateway: the stand-in over the synthetic pool. Swap this
 * line for the Watch worker's own handler once it lands.
 */
const watchStatusSource = (pool: Pool, clock: { now: number }, gate: Gate) =>
  implement(watchStatus, () =>
    Effect.sync(() => statusAt(pool, clock.now, gate))
  );

/** Every watch::status call of the list, through gateway::team::health, by clock. */
const answers = async (pool: Pool, gate: Gate = "every-quarter") => {
  const clock = { now: 0 };
  const world = await worldOf(watchStatusSource(pool, clock, gate), configured);
  // One call after the other (Effect.all runs them in order): each sets the stand-in's clock.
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

/** The published readings of `seen`, as sums of the ground truth's draws. */
const publishedFigures = (
  pool: Pool,
  seen: Awaited<ReturnType<typeof answers>>
) =>
  seen.flatMap(({ now, view }) =>
    view.providers.flatMap((provider) =>
      provider.exactAt === null
        ? []
        : [readingFigure(pool, provider.provider, now, provider.exactAt)]
    )
  );

const recovered = (pool: Pool, figures: ReturnType<typeof publishedFigures>) =>
  audit({ figures, members: owners(pool) }).map((found) =>
    found.members.join("+")
  );

test("every watch::status call of the list is answered, at every clock it names", async () => {
  const seen = await answers(basePool());
  assert.equal(seen.length, 8);
  // No 15-minute boundary between t, t+5m and t:07: the same bytes.
  const at = (clock: string) =>
    seen.find((entry) => entry.clock === clock)?.sent;
  assert.equal(at("t+5m"), at("t"));
  assert.equal(at("t:07"), at("t"));
  assert.notEqual(at("t+15m"), at("t"));
  for (const { now, view } of seen) {
    assert.equal(view.asOf, Math.floor(now / 900_000) * 900_000);
  }
});

test("exact figures are withheld together: exactAt is null exactly when deficit and exhaustion are", async () => {
  const pools = [basePool(), scaled(basePool(), "m9", "claude", 2)];
  const runs = await Promise.all(
    pools.flatMap((pool) =>
      (["every-quarter", "distinct"] as const).map(
        async (gate) => await answers(pool, gate)
      )
    )
  );
  for (const { clock, view } of runs.flat()) {
    for (const provider of view.providers) {
      const nulls = [
        provider.exactAt,
        provider.deficit,
        provider.exhaustionAt,
      ].map((figure) => figure === null);
      assert.ok(
        nulls.every((isNull) => isNull === nulls[0]),
        `${clock} ${provider.provider}: ${JSON.stringify(provider)}`
      );
    }
  }
});

test("a slice under three: one member's change moves no answer, while a change in a busy slice moves one", async () => {
  const base = await answers(basePool());
  // m1 and m2 are codex's only users.
  const neighbour = await answers(scaled(basePool(), "m1", "codex", 2));
  assert.deepEqual(
    neighbour.map((entry) => entry.sent),
    base.map((entry) => entry.sent)
  );
  // m9 is one of eight on claude: the drill does reach the figures.
  const control = await answers(scaled(basePool(), "m9", "claude", 2));
  assert.ok(
    control.some((entry, index) => entry.sent !== base[index]?.sent),
    "a change in a busy slice moved nothing: the drill reaches no figure"
  );
});

test("case 25r: the published readings alone leave nothing under three", async () => {
  const pool = basePool();
  const seen = await answers(pool);
  const figures = publishedFigures(pool, seen);
  assert.ok(figures.length > 0, "no reading was published");
  // After the quarter with one member alone, the next day's readings stay null until the reset.
  const nextDay = seen.find((entry) => entry.clock === "t+1d");
  assert.deepEqual(
    nextDay?.view.providers.map((provider) => provider.exactAt),
    [null, null]
  );
  assert.deepEqual(recovered(pool, figures), []);
});

test("case 28: readings beside every certified quarter's total still leave nothing under three", async () => {
  const pool = basePool();
  const figures = [
    ...publishedFigures(pool, await answers(pool)),
    ...certifiedQuarterFigures(pool),
  ];
  assert.deepEqual(recovered(pool, figures), []);
  // The audit does bite here: readings gated only on three members since the last one bracket
  // the quarter with one member alone, and the certified totals beside them isolate that member.
  const loose = [
    ...publishedFigures(pool, await answers(pool, "distinct")),
    ...certifiedQuarterFigures(pool),
  ];
  assert.deepEqual(recovered(pool, loose), ["m1"]);
});

test("case 29: what the availability level alone tells about one active member, measured", () => {
  const measured = levelsLeak();
  // Printed, as the residual the level is accepted with.
  process.stdout.write(
    [
      `case 29: ${measured.levels} levels, ${measured.runs} simulated windows of 300 min, read every minute, one member active`,
      `  level changes per window: mean ${measured.meanChanges.toFixed(2)}, max ${measured.maxChanges}`,
      `  bracket on the member's cumulative draw (share of the pool limit): median ${measured.bracket.median.toFixed(2)}, p10 ${measured.bracket.p10.toFixed(2)}, p90 ${measured.bracket.p90.toFixed(2)}`,
      `  timing: at most ${measured.bitsPerChange.toFixed(1)} bits per change, ${measured.bitsPerWindow.toFixed(1)} bits per window`,
      `  compare: exact 15-minute readings give ${measured.exactReadingsPerWindow} points of the draw per window`,
      "",
    ].join("\n")
  );
  assert.equal(measured.meanChanges.toFixed(2), "1.11");
  assert.equal(measured.maxChanges, 3);
  assert.deepEqual(
    [measured.bracket.median, measured.bracket.p10, measured.bracket.p90].map(
      (share) => share.toFixed(2)
    ),
    ["0.50", "0.30", "0.50"]
  );
  assert.equal(measured.bitsPerWindow.toFixed(1), "24.7");
});

const pendingCalls = (fn: string) =>
  calls.filter((call) => call.fn === fn).length;

// Not passed on by the gateway yet: each runs here once the gateway serves it.
test.todo(
  `pending pools::status: case 27 (no live counts reach the page) and its ${pendingCalls("pools::status")} calls`
);
test.todo(
  `pending ledger::usage::report: cases 1-9, 13-16, 28b and 28c, ${pendingCalls("ledger::usage::report")} calls`
);
test.todo(
  `pending tools::report: case 10 and 10b, ${pendingCalls("tools::report")} calls`
);
test.todo(
  `pending watch::forecast: cases 11r and 26, ${pendingCalls("watch::forecast")} calls`
);
