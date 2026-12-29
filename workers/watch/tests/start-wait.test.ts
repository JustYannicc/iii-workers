// What a start says about readings, played minute by minute as an installed
// pool runs: the sampler reads at second one, Watch looks at second 15, and
// what counts is the message somebody gets. All times are seconds.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { release } from "iii-effect-adapters/generation";
import { describe, test } from "vitest";

import { capture, captureUnavailable } from "../src/collector.ts";
import { tick, timed } from "./support/monitor-history.ts";
import {
  fixture,
  provider,
  route,
  slot,
  start,
  unknown,
} from "./support/notice-pool.ts";

const minute = 60;
const time = (second: number) => start + second * 1000;

// What a try to read gives: every account, no account, no account because the
// writer did not answer, a failure, one provider of two, or no record at all.
type Try =
  | "read"
  | "no account"
  | "no answer"
  | "failed"
  | "one provider"
  | "none";
interface Run {
  readonly from: number;
  readonly to: number;
  /** The answer of the try at this second. */
  readonly gives: (second: number) => Try;
  readonly snapshotOnly?: boolean;
}

const connected = { status: "connected" };
const states = {
  read: connected,
  "no account": { status: "unavailable" },
  "no answer": unknown,
  "one provider": unknown,
};
const record = (
  token: Parameters<typeof captureUnavailable>[0],
  second: number,
  result: Try
) => {
  if (result === "none") {
    return Effect.void;
  }
  if (result === "failed") {
    return timed(time(second), captureUnavailable(token, "regular"));
  }
  const at = time(second);
  const other = { provider: "claude", account: "other-slot" };
  const alone = result !== "one provider";
  return timed(
    at,
    capture(
      [route(at), ...(alone ? [] : [{ ...route(at), ...other }])],
      { charges: [], streams: [] },
      [
        { ...slot, ...states[result], observedAt: at },
        ...(alone ? [] : [{ ...other, ...connected, observedAt: at }]),
      ],
      "regular"
    )
  );
};

const modes = SqlClient.SqlClient.use((sql) =>
  sql`CREATE SCHEMA pool_watch`.pipe(
    Effect.andThen(sql`CREATE TABLE pool_watch.pool_sampling_mode (
      pool text, owner text, generation bigint, mode text, since_ms bigint)`)
  )
);

// Any other message stays as it was sent, so no test can miss it.
const short = (text: string) => {
  const [line = ""] = text.split("\n");
  const [, name] = line.split(" · ");
  const known = [
    ["No current inventory", "inventory"],
    ["Inventory reporting again", "inventory again"],
    ["Readings stale", `readings of ${name}`],
    ["Readings current again", `readings of ${name} again`],
  ] as const;
  return known.find(([words]) => line.includes(words))?.[1] ?? line;
};

const play = (
  { connect, messages }: Awaited<ReturnType<typeof fixture>>,
  runs: readonly Run[]
) =>
  Effect.gen(function* playRuns() {
    const said: (readonly [number, string])[] = [];
    const sql = yield* SqlClient.SqlClient;
    for (const { from, to, gives, snapshotOnly } of runs) {
      const { token, config, send } = yield* connect;
      if (snapshotOnly === true) {
        yield* sql`INSERT INTO pool_watch.pool_sampling_mode
            VALUES (${token.pool},${token.owner},${token.generation},'snapshot_only',
              floor(extract(epoch FROM clock_timestamp())*1000))`;
      }
      const monitor = { ...config, startedAt: time(from) };
      const first = Math.floor(from / minute) * minute;
      for (let at = first; at < to; at += minute) {
        const reads = at + 1;
        if (from < reads && reads < to) {
          yield* record(token, reads, gives(reads));
        }
        const looks = at + 15;
        if (from < looks && looks < to) {
          yield* tick(monitor, time(looks));
          yield* send.pipe(Effect.repeat({ times: 3 }));
          said.push(
            ...messages.splice(0).map((text) => [looks, short(text)] as const)
          );
        }
      }
      yield* release(token);
    }
    return said;
  });

/** Every message of these runs, with the second of the look that sent it. */
const told = async (...runs: readonly Run[]) => {
  const pool = await fixture();
  return await Effect.runPromise(
    modes.pipe(Effect.andThen(play(pool, runs)), Effect.provide(pool.client))
  );
};

const both = (at: number) => [
  [at, "inventory"],
  [at, `readings of ${provider}`],
];
const sorted = (messages: readonly (readonly [number, string])[]) =>
  messages.toSorted(
    ([a, one], [b, two]) => a - b || (one < two ? -1 : Number(one > two))
  );

const always = (result: Try) => () => result;
const reads = always("read");
const never = always("none");
const fails = always("failed");

const before = (seconds: number): Run => ({
  from: -seconds - 5 * minute,
  to: -seconds + 2,
  gives: reads,
});

describe.each([
  ["for the first time", []],
  // The last reading is 134 seconds old at the first look.
  ["after two minutes", [before(2 * minute)]],
  ["after half an hour", [before(30 * minute)]],
  ["after more than an hour", [before(70 * minute)]],
])("a pool that starts %s", (_, earlier) => {
  test.each([1, 5, 14])(
    "at second %i says nothing when its first reading comes",
    async (second) => {
      assert.deepEqual(
        await told(...earlier, { from: second, to: 250, gives: reads }),
        []
      );
    }
  );

  test("and never reads is told a minute later than its first look, not more", async () => {
    const messages = await told(...earlier, {
      from: 5,
      to: 400,
      gives: never,
    });
    assert.equal(messages[0]?.[0], 75);
    assert.equal(messages.filter(([, text]) => text === "inventory").length, 1);
    assert.ok(messages.every(([at]) => at === 75));
  });
});

// Ten seconds at a time on one database, emptied after every start.
test.each([0, 10, 20, 30, 40, 50])(
  "a pool that starts in the ten seconds from %i and never reads is told at the first look after its first chance",
  async (ten) => {
    const pool = await fixture();
    const looks = await Effect.runPromise(
      Effect.gen(function* everySecond() {
        const sql = yield* SqlClient.SqlClient;
        yield* modes;
        const found: unknown[] = [];
        for (let from = ten; from < ten + 10; from += 1) {
          const messages = yield* play(pool, [{ from, to: 140, gives: never }]);
          found.push([from, messages]);
          for (const table of [
            "watch_outbox",
            "watch_incidents",
            "watch_signal_state",
            "watch_evaluation_clock",
          ]) {
            yield* sql`DELETE FROM ${sql(table)}`;
          }
        }
        return found;
      }).pipe(Effect.provide(pool.client))
    );
    assert.deepEqual(
      looks,
      Array.from({ length: 10 }, (_, second) => {
        const from = ten + second;
        // Second one itself is the next minute's, as it is for the sampler.
        return [from, [[from < 1 ? 15 : 75, "inventory"]]];
      })
    );
  }
);

const short40 = (from: number, gives = never): Run => ({
  from,
  to: from + 40,
  gives,
});
test("a pool that restarts over and over without a reading waits once and is told at the second look", async () => {
  assert.deepEqual(
    await told(short40(5), short40(185), short40(365), short40(545)),
    [[195, "inventory"]]
  );
});

test("a pool that restarts every minute is told a minute later", async () => {
  assert.deepEqual(
    await told(
      short40(5),
      short40(65),
      short40(125),
      short40(185),
      short40(245)
    ),
    [[75, "inventory"]]
  );
});

test.each([
  ["no account", [[75, `readings of ${provider}`]], [[315, "inventory"]]],
  // A writer that says nothing excuses its accounts while captures come.
  ["no answer", [], both(315)],
] as const)(
  "captures that give %s allow no second wait",
  async (gives, first, second) => {
    const runs = [5, 305].map((from) => ({
      from,
      to: from + 85,
      gives: always(gives),
    }));
    assert.deepEqual(sorted(await told(...runs)), [...first, ...second]);
  }
);

test("neither do failed ones", async () => {
  // Each run ends after its failed try and before the look that would tell it.
  assert.deepEqual(
    await told(
      { from: 5, to: 63, gives: fails },
      { from: 305, to: 363, gives: fails }
    ),
    [[315, "inventory"]]
  );
});

test("a reading does, however short the pool ran", async () => {
  assert.deepEqual(
    await told(
      { from: 5, to: 80, gives: reads },
      { from: 305, to: 380, gives: reads },
      { from: 605, to: 860, gives: reads }
    ),
    []
  );
});

test("a first start without sampling does not use up the wait", async () => {
  assert.deepEqual(
    await told(
      { from: 5, to: 80, gives: never, snapshotOnly: true },
      { from: 305, to: 560, gives: reads }
    ),
    []
  );
});

// The sampler reads at second one for the last time, then hangs. That is what
// the automatic replacement is for.
const hangs: Run["gives"] = (second) => (second <= 1 ? "read" : "none");
describe("a sampler that hangs is told", () => {
  test.each([
    ["in the third minute without a replacement", [400], 135],
    // The last reading is still young enough at the new one's first look.
    ["just as fast when it is replaced early", [65, 400], 135],
    ["just as fast when it is replaced after a look", [80, 400], 135],
    ["a minute later when that look is the new one's first", [125, 400], 195],
    ["no later than that when it is replaced again", [125, 185, 400], 195],
    ["and stays told when it is replaced after that", [140, 400], 135],
  ])("%s", async (_, ends, due) => {
    const runs = ends.map((to, index) => ({
      from: index === 0 ? -minute : (ends[index - 1] ?? 0),
      to,
      gives: hangs,
    }));
    assert.deepEqual(sorted(await told(...runs)), both(due));
  });
});

test("a try that failed before the start is told at once", async () => {
  const [first] = await told(
    { from: -minute, to: 5, gives: reads },
    { from: 5, to: 125, gives: fails },
    { from: 125, to: 150, gives: fails }
  );
  assert.deepEqual(first, [135, "inventory"]);
});

test("so is one provider that cannot be read while the other is", async () => {
  assert.deepEqual(
    await told(
      { from: -10, to: 5, gives: always("one provider") },
      { from: 5, to: 50, gives: always("one provider") }
    ),
    [[15, `readings of ${provider}`]]
  );
});

test("a start neither takes back an open message nor lets it end sooner", async () => {
  assert.deepEqual(
    await told(
      // Told, then two of the three readings that would take it back.
      { from: -595, to: -500, gives: never },
      { from: -500, to: -370, gives: reads },
      { from: 5, to: 260, gives: reads }
    ),
    [
      [-525, "inventory"],
      [195, "inventory again"],
    ]
  );
});

test("nor does it with the message about a provider", async () => {
  assert.deepEqual(
    sorted(
      await told(
        { from: -minute, to: 150, gives: hangs },
        // Again two of the three readings that would take it back.
        { from: 150, to: 260, gives: reads },
        { from: 485, to: 740, gives: reads }
      )
    ),
    [
      ...both(135),
      [675, "inventory again"],
      [675, `readings of ${provider} again`],
    ]
  );
});
