// What this release makes of an account whose plan has no weekly limit for all models: as declared
// by a newer release, and in the history one has stored. It prints what it finds.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { onTestFinished, test } from "vitest";

import { proxyClient } from "../../gateway/src/proxy/client.ts";
import {
  initializeQuota,
  quotaTick,
} from "../../gateway/src/team/scheduled-quota.ts";
import { pageStatus } from "../../watch/src/page-status.ts";
import { readPageStatus } from "../../watch/src/queries.ts";
import { readPool } from "../../watch/tests/session-pools.ts";
import { samplingMode } from "../src/sampling-mode.ts";
import { file, pool } from "./previous-release/database.ts";
import type { Database } from "./previous-release/database.ts";
import { installed, lease, monitorOf } from "./previous-release/pool.ts";
import { current as release } from "./previous-release/release.ts";
import { check, send, supervise } from "./previous-release/watch.ts";
import { key, openWriter } from "./previous-release/writer.ts";

const print = (value: Schema.Json) => {
  console.log(`RESULT ${JSON.stringify(value)}`);
};
const kind = { service: false, inactive: false };
const opus = "claude-opus-5-6";
const claude = (account: string, claudeWindows: readonly string[]) => ({
  ...kind,
  account,
  provider: "claude",
  bucket: account,
  shared: false,
  models: [{ model: opus, restricted: false }],
  claudeWindows,
});
const full = claude("one", ["five_hour", "seven_day"]);
const codex = {
  ...kind,
  account: "three",
  provider: "codex",
  bucket: "three",
  shared: false,
  models: [{ model: "gpt-6-astra", restricted: false }],
};
const others = [
  { ...kind, account: "one", provider: "claude" },
  { ...kind, account: "three", provider: "codex" },
];
const seat = { ...kind, account: "seat", provider: "claude" };
// This release's proxy reads the seat and cannot use the answer.
const reported = new Map([
  ["one", ["five_hour", "seven_day"]],
  ["three", ["primary", "secondary"]],
  ["seat", []],
]);
const short = new Set(["five_hour", "primary"]);

const answer = (slots: readonly (typeof seat)[], now: number) => ({
  capabilities: slots.map(({ account, provider }) => ({
    account,
    provider,
    method: "loopback",
    status: account === seat.account ? "unknown_quota" : "connected",
    observedAt: now,
  })),
  inventory: slots.map(({ account, provider, inactive }) => {
    const names = reported.get(account) ?? [];
    return {
      account,
      provider,
      inactive,
      model: provider === "claude" ? opus : "gpt-6-astra",
      aliases: [],
      restriction: null,
      billing: "quota",
      connected: true,
      healthy: names.length > 0,
      maxStreams: 4,
      observedAt: names.length > 0 ? now : 0,
      windows: names.map((name) => ({
        bucket: `${account}-${name}`,
        unit: "basis_points",
        kind: "quota",
        cadence: "fixed",
        limit: 10_000,
        remaining: 9000,
        periodMs: short.has(name) ? 18_000_000 : 604_800_000,
        resetAt: now + 3_600_000,
        observedAt: now,
        shared: false,
      })),
    };
  }),
});

test.each([
  { name: "no seat at all", slots: others, declared: [full, codex] },
  {
    name: "seat declared without seven_day",
    slots: [...others, seat],
    declared: [full, codex, claude("seat", ["five_hour", "seven_day_fable"])],
  },
  {
    name: "declaration from before, seat still in accounts.json",
    slots: [...others, seat],
    declared: [full, codex],
  },
  {
    name: "seat declared as if it had a week",
    slots: [...others, seat],
    declared: [
      full,
      codex,
      claude("seat", ["five_hour", "seven_day", "seven_day_fable"]),
    ],
  },
])("sampler: $name", async ({ name, slots, declared }) => {
  const db = await installed();
  const { token } = await db.as("pool_writer", openWriter(release, ["free"]));
  const now = db.now();
  const reply = answer(slots, now);
  const id = randomBytes(4).toString("hex");
  const proxySocket = file(`proxy-${id}`);
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify(request.url === "/snapshot" ? reply : reply.inventory)
    );
  });
  server.listen(proxySocket);
  await once(server, "listening");
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const declaration = file(`inventory-${id}`);
  writeFileSync(
    declaration,
    JSON.stringify({
      schema: "pool-expected-inventory-v1",
      pool,
      validFrom: now - 1000,
      validUntil: now + 3_600_000,
      accounts: declared,
    }),
    { mode: 0o600 }
  );
  const credentials = randomBytes(32).toString("hex");
  const signals: string[] = [];
  await db.as(
    "pool_sampler",
    // The session settings of the sampler's own connection.
    SqlClient.SqlClient.use(
      (sql) =>
        sql`SELECT set_config('statement_timeout','750ms',false), set_config('row_security','off',false)`
    ).pipe(
      Effect.andThen(initializeQuota(token)),
      Effect.andThen(
        quotaTick(
          {
            token,
            pool,
            databaseFile: undefined,
            file: declaration,
            slots,
            key: Redacted.value(key),
            credentials,
            maxAgeMs: 120_000,
            maxWaitMs: 5000,
            maxQueue: 1,
            pinMs: 5000,
            proxySocket,
          },
          (state) => {
            signals.push(state);
          },
          Effect.succeed([])
        )
      )
    )
  );
  const stored = await db.query<{ unavailable: string | null }>(
    "SELECT payload::jsonb->>'unavailable' AS unavailable FROM watch_readings"
  );
  const page = pageStatus(await db.as("pool_watch", readPageStatus()));
  const routes = await proxyClient(proxySocket, credentials).inventory();
  const serves = routes.filter((r) => r.healthy).map((r) => r.account);
  print({
    name,
    signals,
    stored,
    page: page.providers.map((row) => [row.provider, row.healthy]),
    serves,
  });
  assert.deepEqual(serves, ["one", "three"]);
  if (slots === others) {
    // Without this the other cases would show nothing.
    assert.ok(signals.includes("recorded"));
  }
});

test("a start with snapshots only needs no declaration", () => {
  const mode = samplingMode({ POOLS_SAMPLING_MODE: "snapshot_only" });
  print({ name: "mode", mode });
  assert.equal(mode, "snapshot_only");
});

const minute = 60_000;
const quarter = 15 * minute;
const week = 7 * 1440 * minute;
const asStored = Schema.decodeUnknownSync(
  Schema.fromJsonString(release.watchContracts.RecordedMinute)
);
const measured = readPool({
  accounts: 3,
  people: 3,
  weeks: 2,
  late: (end) => minute - (end % minute),
}).history;
/** Two weeks of two ordinary accounts, and of the seat until a share of that time has passed. */
const history = (until: number, ordinary: boolean) =>
  measured.map((reading, index) =>
    asStored(
      JSON.stringify({
        ...reading,
        routes: reading.routes.flatMap((route, at) => {
          if (at < 2) {
            return [route];
          }
          if (index >= until * measured.length) {
            return [];
          }
          if (ordinary) {
            return [route];
          }
          const windows = route.windows
            .filter((w) => w.claudeWindow !== "seven_day")
            .map((w) =>
              w.claudeWindow === "seven_day_opus"
                ? { ...w, claudeWindow: "seven_day_fable" }
                : w
            );
          return [{ ...route, windows }];
        }),
      })
    )
  );

const record = async (db: Database, rows: ReturnType<typeof history>) => {
  await db.as(
    "pool_sampler",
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
    })
  );
};
const seal = async (db: Database, from: number, to: number) => {
  await db.query(`INSERT INTO ledger_intervals(bucket, certificate, cells)
    SELECT t, jsonb_build_object('bucket',t,'poolSafe',false,'teams','[]'::jsonb), '[]'::jsonb
    FROM generate_series(${from}::bigint,${to}::bigint,${quarter}) t`);
};

test.each([
  { name: "never a seat", until: 0 },
  { name: "a seat all the time", until: 1 },
  { name: "a seat until a day ago", until: 13 / 14 },
  { name: "a seat in the first week only", until: 0.5 },
  { name: "an ordinary account all the time", until: 1, ordinary: true },
  {
    name: "an ordinary account until a day ago",
    until: 13 / 14,
    ordinary: true,
  },
  {
    name: "an ordinary account in the first week only",
    until: 0.5,
    ordinary: true,
  },
])("history: $name", async ({ name, until, ordinary = false }) => {
  const db = await installed();
  const rows = history(until, ordinary);
  const now = rows.at(-1)?.at ?? 0;
  const last = now - (now % quarter) - quarter;
  db.at(now);
  await record(db, rows);
  await db.as(
    "pool_watch",
    release.watchPolicy.savePolicy({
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
  await seal(db, last - 2 * week - quarter, last);
  const { stages } = await db.as(
    "pool_watch",
    release.watchQueries.readProject({ teamSizes: [3] })
  );
  const page = pageStatus(await db.as("pool_watch", readPageStatus()));
  const dial = await db.as("pool_watch", release.watchQueries.readGauges);
  print({
    name,
    dial: dial.providers,
    forecast: stages[0]?.providers,
    page: page.providers.map((row) => [row.provider, row.healthy]),
  });
  assert.ok(stages.length > 0);
});

const hour = 60 * minute;
// The minute check and its messages over the last four days, every six hours for three minutes.
test.each([
  { name: "never a seat", until: 0 },
  { name: "a seat all the time", until: 1 },
  { name: "a seat in the first week only", until: 0.5 },
])("alarms: $name", async ({ name, until }) => {
  const db = await installed();
  const rows = history(until, false);
  const first = rows[0]?.at ?? 0;
  const end = rows.at(-1)?.at ?? 0;
  const opening = first - (first % quarter) - 2 * quarter;
  db.at(end - 4 * 24 * hour);
  const token = await lease(db, release);
  await db.as("pool_watch", release.monitor.setup(monitorOf(token)));
  await db.as(
    "pool_writer",
    release.samplingMode.writeSamplingMode(token, "expected")
  );
  let recorded = 0;
  let sealed = opening - quarter;
  const messages: { readonly hours: number; readonly text: string }[] = [];
  const minuteCheck = async (at: number) => {
    const next = rows.findIndex((row) => row.at > at);
    const upTo = next === -1 ? rows.length : next;
    db.at(at + 14_000);
    await record(db, rows.slice(recorded, upTo));
    recorded = upTo;
    const closed = at - (at % quarter) - quarter;
    if (closed > sealed) {
      await seal(db, sealed + quarter, closed);
      sealed = closed;
    }
    supervise(token, db.now());
    await check(db, release, token);
    for (const text of await send(db, release, token)) {
      messages.push({
        hours: Math.round((at - end) / hour) + 4 * 24,
        text: text.slice(0, 400),
      });
    }
  };
  const times = Array.from(
    { length: 17 },
    (_, i) => end - (96 - 6 * i) * hour
  ).flatMap((at) => [at - 2 * minute, at - minute, at]);
  await Effect.runPromise(
    Effect.forEach(
      times,
      (at) =>
        Effect.promise(async () => {
          await minuteCheck(at);
        }),
      { concurrency: 1, discard: true }
    )
  );
  const incidents = await db.query<Schema.JsonObject>(
    "SELECT kind, state, signal_key FROM pool_watch.watch_incidents ORDER BY 1, 3"
  );
  print({ name: `alarms: ${name}`, messages, incidents });
});
