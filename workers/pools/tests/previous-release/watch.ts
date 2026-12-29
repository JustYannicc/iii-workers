// Watch keeps a reading of every account each minute, its open warnings and the notices it still
// owes. A release that takes over must see the same accounts held, must not warn twice, and must
// keep the weeks its forecast rests on.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { createLogger } from "evlog";
import type { Generation } from "iii-effect-adapters/generation";

import type { Route } from "../../../../packages/pool-routing/src/index.ts";
import type { RecordedMinute } from "../../../watch/src/contracts.ts";
import { readPool } from "../../../watch/tests/session-pools.ts";
import { file } from "./database.ts";
import type { Database } from "./database.ts";
import {
  checkForRestore,
  giveUp,
  installed,
  lease,
  monitorOf,
  people,
  takeOver,
  target,
} from "./pool.ts";
import { current } from "./release.ts";
import type { Release } from "./release.ts";
import { claudeLimits, quarter, route } from "./writer.ts";

const minute = 60_000;
const hour = 60 * minute;
const week = 7 * 1440 * minute;
const occurrence = "a".repeat(64);
const provider = "codex";

// One account in each state a reading can hold.
const capabilities = [
  { account: "serving", status: "connected" },
  {
    account: "interrupted",
    status: "unavailable",
    hold: { kind: "needs_reconciliation", occurrence },
  },
  {
    account: "signed-out",
    status: "unavailable",
    hold: { kind: "admin_disconnected" },
  },
  {
    account: "unconfirmed",
    status: "unavailable",
    unavailableReason: "writer_unconfirmed",
  },
  { account: "unread", status: "unknown_quota" },
  // Its provider refused a request, and the account takes none until it may be asked again.
  { account: "waiting", status: "connected" },
] as const;

type Observed = Omit<
  Parameters<Release["collector"]["capture"]>[2][number],
  "observedAt" | "provider"
>;
/** What the proxy reads of an account, for each of its models. */
export type Read = (account: string, now: number) => readonly Route[];
const codex: Read = (account, now) => [route(account, now)];
const observe = async (
  db: Database,
  release: Release,
  accounts: readonly Observed[] = capabilities,
  read = codex
) => {
  const now = db.now();
  const routes = accounts.flatMap(({ account }) => read(account, now));
  await db.as(
    "pool_sampler",
    release.collector.capture(
      routes,
      {
        streams: [
          { provider, account: "serving", count: 2, retryAt: 0 },
          { provider, account: "waiting", count: 0, retryAt: now + hour },
        ],
        // One request is paid for, and one is still under way.
        charges: [now, null].map((settledAt) => ({
          provider,
          bucket: "serving-week",
          unit: "requests",
          amount: 5,
          resetAt: now + 86_400_000,
          metered: false,
          settledAt,
        })),
      },
      accounts.map((row) => ({
        ...row,
        provider:
          routes.find(({ account }) => account === row.account)?.provider ??
          provider,
        observedAt: now,
      })),
      "regular"
    )
  );
};

// What the runtime's supervisor tells Watch about the Gateway's readiness.
const supervise = (token: Generation, now: number) => {
  const latest = now - (now % minute);
  writeFileSync(
    file("availability.json"),
    JSON.stringify({
      owner: token.owner,
      checkedAt: now,
      minutes: [latest - minute, latest].map((at) => ({ at, failed: false })),
    }),
    { mode: 0o600 }
  );
};

const check = async (
  db: Database,
  release: Release,
  token: Generation,
  startedAt?: number
) => {
  await db.as(
    "pool_watch",
    release.monitor.checkMinute({ ...monitorOf(token), startedAt }).pipe(
      Effect.provideService(release.iii.EvlogLogger, createLogger()),
      Effect.provide(
        Layer.merge(
          release.watchSettings.settings.of({
            reserve: 0.2,
            failureRate: 0.05,
            retentionDays: 36,
          }),
          release.iii.testLayer({ name: "watch" })
        )
      )
    )
  );
};

const Post = Schema.Struct({ text: Schema.String });
/** Sends what is owed, one notice at a time, and gives the texts. */
const send = async (
  db: Database,
  release: Release,
  token: Generation,
  accepted = true
) => {
  const texts: string[] = [];
  const receiver = release.iii.testLayer({
    name: "watch",
    intercept: ({ payload }) => {
      texts.push(Schema.decodeUnknownSync(Post)(payload).text);
      return Effect.succeed({
        ok: accepted,
        channel: target.channel,
        ts: "1710000000.000001",
      });
    },
  });
  await db.as(
    "pool_watch",
    release.dispatch
      .dispatchOne(token, target)
      .pipe(Effect.repeat({ times: 5 }), Effect.provide(receiver))
  );
  return texts;
};

// The accounts somebody has to look at. A release may word or add other warnings as it likes.
export const incidents = async (db: Database) =>
  await db.query(
    `SELECT signal_key, state FROM pool_watch.watch_incidents
     WHERE kind = 'disconnected' ORDER BY signal_key`
  );
export const history = async (db: Database, release: Release) =>
  await db.as("pool_watch", release.collector.readings(0, db.now()));
/** What a release makes of the one account whose limit is read. */
const serving = (readings: readonly (typeof RecordedMinute.Type)[]) => {
  const last = readings.at(-1);
  const found = last?.routes.find(({ model }) => model === "serving");
  assert.ok(last && found);
  const { streams, maxStreams, billing, windows } = found;
  return {
    streams,
    maxStreams,
    billing,
    windows: windows.map((window) => ({
      limit: window.limit,
      remaining: window.remaining,
      reserved: window.reserved,
      unit: window.unit,
      kind: window.kind,
      shared: window.shared,
      periodMs: window.periodMs,
      resetsIn: (window.resetAt ?? 0) - last.at,
      age: last.at - window.observedAt,
    })),
  };
};
const states = (readings: readonly (typeof RecordedMinute.Type)[]) =>
  readings
    .at(-1)
    ?.routes.map(({ hold, healthy, connected, unavailable, model }) => ({
      model,
      hold: hold?.kind,
      healthy,
      connected,
      unavailable,
    }));

// A copy must hold nothing seen after it was cut off. A provider's clock may run ahead of the
// reading's own time, so the bound has to look at every time a reading holds.
const laterObservation = async (
  db: Database,
  writes: Release,
  reads: Release
) => {
  db.at(db.now() + minute);
  const seenAt = db.now() + minute / 2;
  const ahead = route("serving", db.now());
  await db.as(
    "pool_sampler",
    writes.collector.capture(
      [
        {
          ...ahead,
          windows: ahead.windows.map((window) => ({
            ...window,
            observedAt: seenAt,
          })),
        },
      ],
      { streams: [], charges: [] },
      [{ provider, account: "serving", status: "connected" }],
      "extra"
    )
  );
  const bound = reads.layout.layout.get("public.watch_readings")?.observed;
  assert.deepEqual(
    await db.query(
      `SELECT max(${bound})::float8 AS last FROM public.watch_readings`
    ),
    [{ last: seenAt }]
  );
};

// One release at a time runs the pool, and hands it over when it stops.
export const ownedBy =
  (db: Database) =>
  async <A>(release: Release, use: (token: Generation) => Promise<A>) => {
    await takeOver(db, release);
    db.at(db.now() + minute);
    const token = await lease(db, release);
    await db.as("pool_watch", release.monitor.setup(monitorOf(token)));
    await db.as(
      "pool_writer",
      release.samplingMode.writeSamplingMode(token, "expected")
    );
    const result = await use(token);
    await giveUp(db, release, token);
    return result;
  };
export const ticking =
  (db: Database) =>
  async (
    release: Release,
    token: Generation,
    accounts?: readonly Observed[],
    read?: Read
  ) => {
    db.at(db.now() + minute);
    await observe(db, release, accounts, read);
    supervise(token, db.now());
    await check(db, release, token);
  };

export const warningsAcross = async (writes: Release, reads: Release) => {
  const db = await installed();
  const owned = ownedBy(db);
  const tick = ticking(db);
  await owned(writes, async (token) => {
    await tick(writes, token);
    await tick(writes, token);
    // One notice is refused, and one is under way when this Watch stops.
    await send(db, writes, token, false);
    db.at(db.now() + 10 * minute);
    await db.as(
      "pool_watch",
      SqlClient.SqlClient.use((sql) =>
        sql.withTransaction(
          writes.watchOutbox.claim({
            owner: randomUUID(),
            now: db.now(),
            leaseMs: 30_000,
            notices: true,
          })
        )
      )
    );
  });
  const opened = await incidents(db);
  assert.equal(opened.length, 1);
  const seen = await history(db, writes);
  assert.deepEqual(await history(db, reads), seen);
  // Against the provider's own answer: both could read the same wrong figure.
  assert.deepEqual(serving(seen), {
    streams: 2,
    maxStreams: 10,
    billing: "quota",
    windows: [
      {
        limit: 100,
        remaining: 65,
        reserved: 5,
        unit: "requests",
        kind: "quota",
        shared: false,
        periodMs: week,
        resetsIn: 1440 * minute,
        age: 0,
      },
    ],
  });
  assert.deepEqual(
    states(seen),
    [
      { account: "serving", healthy: true, connected: true },
      { account: "interrupted", hold: "needs_reconciliation" },
      { account: "signed-out", hold: "admin_disconnected" },
      { account: "unconfirmed", unavailable: true },
      { account: "unread", connected: true, unavailable: true },
      { account: "waiting", connected: true },
    ].map(({ account, ...state }) => ({
      model: account,
      hold: undefined,
      healthy: false,
      connected: false,
      unavailable: undefined,
      ...state,
    }))
  );
  const texts = await owned(reads, async (token) => {
    const owed = await send(db, reads, token);
    await tick(reads, token);
    return [...owed, ...(await send(db, reads, token))];
  });
  assert.ok(texts.length > 0);
  assert.deepEqual(await incidents(db), opened);
  await checkForRestore(db, reads);
  await owned(writes, async (token) => {
    await tick(writes, token);
    assert.deepEqual(await send(db, writes, token), []);
  });
  assert.deepEqual(await incidents(db), opened);
  assert.deepEqual(await history(db, reads), await history(db, writes));
  await laterObservation(db, writes, reads);
};

// An account that is read and left out because use beyond its plan would be paid. The previous
// release knows no such state and calls the readings stale, as it always did. It must neither send
// this release's message again nor choke on it, and coming back must not tell it anew.
const saidOfAccounts = (texts: readonly string[]) =>
  texts.filter((text) =>
    /left out on purpose|Nobody can use|disconnected/u.test(text)
  );
const knowsPaidUsage = (release: Release) => release === current;
interface PaidUsage {
  /** Claude's extra usage, else the credits of ChatGPT. */
  readonly claude: boolean;
  /** Whether its message went out before the takeover. */
  readonly sent: boolean;
  /** Whether it is the provider's only account. */
  readonly alone: boolean;
}
const claudeAccount: Read = (account, now) => [
  {
    ...route(account, now),
    provider: "claude",
    windows: claudeLimits(account, now),
  },
];
export const paidUsageAcross = async (
  writes: Release,
  reads: Release,
  { claude, sent, alone }: PaidUsage
) => {
  const db = await installed();
  const owned = ownedBy(db);
  const tick = ticking(db);
  const read = claude ? claudeAccount : undefined;
  const serves = { account: "serving", status: "connected" };
  const beside = alone ? [] : [serves];
  const out = [...beside, { account: "paid", status: "paid_usage" }];
  // Without any other account it is also said that nobody can use the provider.
  const told = alone ? 2 : 1;
  const minutes = async (
    release: Release,
    token: Generation,
    accounts = out
  ) => {
    await tick(release, token, accounts, read);
    await tick(release, token, accounts, read);
    await tick(release, token, accounts, read);
  };
  const open = async () =>
    await db.query(
      `SELECT incident_id FROM pool_watch.watch_incidents WHERE kind = 'paid_usage' AND state = 'open' ORDER BY incident_id`
    );

  const first = await owned(writes, async (token) => {
    await minutes(writes, token);
    return sent ? await send(db, writes, token) : [];
  });
  assert.equal(
    saidOfAccounts(first).length,
    sent && knowsPaidUsage(writes) ? told : 0
  );
  const opened = await open();
  assert.equal(opened.length, knowsPaidUsage(writes) ? told : 0);
  assert.deepEqual(await history(db, reads), await history(db, writes));
  assert.deepEqual(
    states(await history(db, reads))?.map(({ model, hold, unavailable }) => [
      model,
      hold,
      unavailable,
    ]),
    [
      ...beside.map(({ account }) => [account, undefined, undefined]),
      knowsPaidUsage(writes)
        ? ["paid", "paid_usage", undefined]
        : ["paid", undefined, true],
    ]
  );

  const second = await owned(reads, async (token) => {
    const owed = await send(db, reads, token);
    await minutes(reads, token);
    return [...owed, ...(await send(db, reads, token))];
  });
  // Told once: by whichever of the two knows it, or late by the one that has only to pass it on.
  assert.equal(
    saidOfAccounts(second).length,
    sent && knowsPaidUsage(writes) ? 0 : told
  );
  await checkForRestore(db, reads);

  const third = await owned(writes, async (token) => {
    await minutes(writes, token);
    return await send(db, writes, token);
  });
  assert.deepEqual(saidOfAccounts(third), []);
  const still = await open();
  assert.equal(still.length, told);
  if (knowsPaidUsage(writes)) {
    assert.deepEqual(still, opened);
  }
  // Nothing was refused or given up on the way.
  assert.deepEqual(
    await db.query(
      `SELECT count(*)::int AS failed FROM pool_watch.watch_outbox
       WHERE failed_at IS NOT NULL OR status = 'dead'`
    ),
    [{ failed: 0 }]
  );

  const back = await owned(current, async (token) => {
    await minutes(current, token, [
      ...beside,
      { account: "paid", status: "connected" },
    ]);
    return await send(db, current, token);
  });
  assert.equal(back.filter((text) => text.includes("used again")).length, 1);
  assert.equal(
    back.filter((text) => text.includes("serves again")).length,
    alone ? 1 : 0
  );
  assert.deepEqual(await open(), []);
};

const about = (texts: readonly string[]) =>
  texts.filter((text) =>
    /left out|used again|Nobody can use|serves again|disconnected|reconnected/u.test(
      text
    )
  );

// The account is used again while the previous release runs. That one closes what it does not know
// and keeps the news to itself. This release must not tell it days later, and must tell the next
// time as if it were the first.
export const paidUsageEndsBetween = async (previous: Release) => {
  const db = await installed();
  const owned = ownedBy(db);
  const tick = ticking(db);
  const serves = { account: "serving", status: "connected" };
  const minutes = async (release: Release, token: Generation, now: string) => {
    const accounts = [serves, { account: "paid", status: now }];
    await tick(release, token, accounts);
    await tick(release, token, accounts);
    await tick(release, token, accounts);
    // Readings that were called stale are news as well, and go out first.
    return [
      ...(await send(db, release, token)),
      ...(await send(db, release, token)),
    ];
  };
  const incident = async () =>
    await db.query(
      `SELECT state FROM pool_watch.watch_incidents WHERE kind = 'paid_usage' ORDER BY opened_at`
    );

  const first = await owned(
    current,
    async (token) => await minutes(current, token, "paid_usage")
  );
  assert.equal(about(first).length, 1);
  const between = await owned(previous, async (token) => [
    ...(await minutes(previous, token, "paid_usage")),
    ...(await minutes(previous, token, "connected")),
  ]);
  assert.deepEqual(about(between), []);
  assert.deepEqual(await incident(), [{ state: "closed" }]);
  // The news it never sends.
  const unsent = async () =>
    await db.query(
      `SELECT kind, status, attempts, failed_at FROM pool_watch.watch_outbox
       WHERE dedupe_key NOT LIKE 'notice:%'`
    );
  const left = [
    { kind: "recovery", status: "pending", attempts: 0, failed_at: null },
  ];
  assert.deepEqual(await unsent(), left);

  db.at(db.now() + 3 * 1440 * minute);
  const later = await owned(current, async (token) => {
    const quiet = await minutes(current, token, "connected");
    assert.equal(
      await db.as("pool_watch", current.dispatch.deliveryFailed),
      false
    );
    return {
      quiet,
      again: await minutes(current, token, "paid_usage"),
      over: await minutes(current, token, "connected"),
    };
  });
  assert.deepEqual(about(later.quiet), []);
  assert.equal(about(later.again).length, 1);
  assert.match(about(later.again)[0] ?? "", /is left out on purpose/u);
  assert.equal(about(later.over).length, 1);
  assert.match(about(later.over)[0] ?? "", /is used again/u);
  assert.deepEqual(await incident(), [
    { state: "closed" },
    { state: "closed" },
  ]);
  assert.deepEqual(await unsent(), left);
};

// Two Claude accounts over two weeks and half an hour, as a provider really answers: a session is
// dated up to a minute late, and now and then an account's reading is missing for a minute.
const asStored = Schema.decodeUnknownSync(
  Schema.fromJsonString(current.watchContracts.RecordedMinute)
);
const pattern = readPool({
  accounts: 2,
  people: people.length,
  weeks: 2,
  late: (end) => minute - (end % minute),
  unread: (index, account) => account === 1 && index % 1440 === 720,
}).history.map((reading) => asStored(JSON.stringify(reading)));

// Written as the sampler writes them, but in bulk: `capture` would take minutes for this many.
/** A seat without a weekly limit for all models. The previous release has none, and has to keep
 * the reading and everything beside it all the same. */
export const seatAcross = async (writes: Release, reads: Release) => {
  const db = await installed();
  await takeOver(db, writes);
  const now = db.now();
  const seat = route("seat", now);
  const limits = ["five_hour", "seven_day_fable"];
  await db.as(
    "pool_sampler",
    writes.collector.capture(
      [
        {
          ...seat,
          provider: "claude",
          windows: limits.map((name) => ({
            bucket: `seat-${name}`,
            unit: "basis_points",
            kind: "quota",
            cadence: "fixed",
            shared: false,
            limit: 10_000,
            remaining: 9000,
            observedAt: now,
            resetAt: now + 60 * minute,
            periodMs: name === "five_hour" ? 300 * minute : week,
          })),
        },
        route("other", now),
      ],
      { streams: [], charges: [] },
      [
        { account: "seat", provider: "claude" },
        { account: "other", provider },
      ].map((row) => ({ ...row, status: "connected", observedAt: now })),
      "regular"
    )
  );
  const seen = await history(db, writes);
  assert.deepEqual(
    seen
      .at(-1)
      ?.routes.map(({ connected, windows }) => [
        connected,
        windows.map(({ claudeWindow }) => claudeWindow),
      ]),
    [
      [true, limits],
      [true, [undefined]],
    ]
  );
  await takeOver(db, reads);
  assert.deepEqual(await history(db, reads), seen);
  await checkForRestore(db, reads);
};

const record = (release: Release, rows: typeof pattern) =>
  Effect.gen(function* recordMinutes() {
    const sql = yield* SqlClient.SqlClient;
    const names = yield* release.aliases.aliases;
    const written = rows.map((reading) => {
      const { at, routes } = reading;
      const payload = release.captureLayout.encodeCapture(reading);
      const order = routes.map((_, rank) => rank);
      return { at, payload, proof: names.order.seal(at, payload, order) };
    });
    yield* sql`INSERT INTO watch_readings(at_ms,payload,proof)
      SELECT (r->>'at')::bigint, r->>'payload', r->>'proof'
      FROM jsonb_array_elements(${JSON.stringify(written)}::jsonb) r`;
  });

/**
 * What `reads` plans when `writes` measured the second of its two weeks. Held against its plan
 * from two weeks of its own, so a better rule changes both.
 */
export const forecastAcross = async (writes: Release, reads: Release) => {
  const db = await installed();
  await takeOver(db, reads);
  const now = pattern.at(-1)?.at ?? 0;
  const first = now - (now % quarter) - 2 * week - 2 * quarter;
  const half = pattern.findIndex(({ at }) => at >= now - week);
  const measure = async (release: Release, rows: typeof pattern) => {
    db.at(now);
    await db.as("pool_sampler", record(release, rows));
  };
  const forecast = async () => {
    db.at(now);
    await db.as(
      "pool_watch",
      reads.watchPolicy.savePolicy({
        ...monitorOf({ generation: 1, owner: "", pool: "" }).policy,
        prices: [
          {
            provider: "claude",
            priceAsOf: now,
            monthlyUsdPerAccount: 100,
            fixedMonthlyUsd: 0,
          },
        ],
        reserve: 0.2,
        failureRate: 0.05,
      })
    );
    // Quarters nobody used. A writer would refuse to start beside quarters it never sealed.
    await db.query(`INSERT INTO ledger_intervals(bucket, certificate, cells)
      SELECT t, jsonb_build_object('bucket',t,'poolSafe',false,'teams','[]'::jsonb), '[]'::jsonb
      FROM generate_series(${first}::bigint,${now - (now % quarter) - quarter}::bigint,${quarter}) t`);
    const { stages } = await db.as(
      "pool_watch",
      reads.watchQueries.readProject({ teamSizes: [3] })
    );
    await db.query("DELETE FROM ledger_intervals");
    return stages;
  };
  await measure(reads, pattern);
  const own = await forecast();
  // One that lost a week would be learning again.
  assert.deepEqual(
    own[0]?.providers.map((row) => [row.provider, row.quality]),
    [["claude", "ready"]]
  );
  await db.query(
    `DELETE FROM watch_readings WHERE at_ms >= ${pattern[half]?.at}`
  );
  await takeOver(db, writes);
  await measure(writes, pattern.slice(half));
  await takeOver(db, reads);
  assert.deepEqual(await forecast(), own);
};

// A start that finds only readings from before it waits for the next one, once, and Watch keeps
// that in a row beside its clocks. The previous release knows no such row: it has to go on telling
// and recovering as it always did, and a pool that comes back has to wait again after a reading.
const inventory = (texts: readonly string[]) =>
  texts.filter((text) => /inventory/iu.test(text)).length;
export const waitAcross = async (previous: Release) => {
  const db = await installed();
  const owned = ownedBy(db);
  const tick = ticking(db);
  const wait = async () =>
    await db.query<{ at: number }>(
      `SELECT at_ms::float8 AS at FROM pool_watch.watch_evaluation_clock WHERE provider = '/start'`
    );
  /** The first look of a start at second five. No reading was possible before it. */
  const firstLook = async (release: Release, token: Generation) => {
    const startedAt = db.now() - (db.now() % minute) + 6 * minute + 5000;
    db.at(startedAt + 10_000);
    await check(db, release, token, startedAt);
    return inventory(await send(db, release, token));
  };

  await owned(current, async (token) => {
    assert.equal(await firstLook(current, token), 0);
    assert.deepEqual(await wait(), [{ at: db.now() }]);
  });
  const waited = await wait();
  await owned(previous, async (token) => {
    assert.equal(await firstLook(previous, token), 1);
    await tick(previous, token);
    await tick(previous, token);
    await tick(previous, token);
    assert.equal(inventory(await send(db, previous, token)), 1);
  });
  assert.deepEqual(await wait(), waited);
  await checkForRestore(db, previous);
  await owned(current, async (token) => {
    await tick(current, token);
    assert.deepEqual(await wait(), [{ at: 0 }]);
  });
  await checkForRestore(db, current);
  await owned(current, async (token) => {
    assert.equal(await firstLook(current, token), 0);
  });
};
