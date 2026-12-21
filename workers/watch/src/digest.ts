import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { readings } from "./collector.ts";
import { addLocalDays, weekStart } from "./history.ts";
import type { Target, Digest } from "./notice.ts";
import { enqueue } from "./outbox.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, withdrawnByAdmin } from "./readings.ts";
import type { Reading } from "./readings.ts";

const minute = 60_000;

// Catch up on the first check after 09:00 through the same local week.
// Calendar dates, not elapsed hours, define the week across clock changes.
export const closedWeek = (now: number, zone: string) => {
  const to = weekStart(now, zone, 1);
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    hourCycle: "h23",
  });
  if (now < addLocalDays(to, 1, zone) && Number(clock.format(now)) < 9) {
    return;
  }
  const from = addLocalDays(to, -7, zone);
  const week = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(
    from
  );
  return { week, from, to };
};

// A verdict describes scheduled connection checks only. No balance, stream,
// hold, usage counter or request-triggered extra capture participates.
export const serviceWeek = (providers: Target["providers"]) => {
  const state = providers.map((provider) => ({
    provider,
    disconnected: false,
    minutes: new Set<number>(),
  }));
  const observe = (sample: Reading) => {
    if (sample.regular !== true || sample.unavailable === true) {
      return;
    }
    for (const row of state) {
      const declared = sample.routes.filter(
        (route) => route.provider === row.provider
      );
      // A deliberate disconnect is not a broken week: the check of that
      // account still ran, and it found what the administrator asked for.
      const routes = declared.filter((route) => !withdrawnByAdmin(route));
      const current = routes.filter(
        (route) =>
          route.unavailable !== true &&
          route.observedAt <= sample.at &&
          sample.at - route.observedAt < DEFAULT_MAX_SAMPLE_GAP_MS
      );
      if (declared.length > 0 && current.length === routes.length) {
        row.minutes.add(Math.floor(sample.at / minute));
      }
      if (
        current.some(
          (route) =>
            !route.connected &&
            (!route.hold || route.hold.kind === "needs_reconciliation")
        )
      ) {
        row.disconnected = true;
      }
    }
  };
  const report = (expected: number): typeof Digest.Type.verdicts =>
    state.map((row) => ({
      provider: row.provider,
      disconnected: row.disconnected,
      coverage: row.minutes.size === expected ? "complete" : "unknown",
    }));
  return { observe, report };
};

export const queueWeek = (
  token: Generation,
  target: Target,
  zone: string,
  now: number
) =>
  Effect.gen(function* weekly() {
    const range = closedWeek(now, zone);
    if (!range) {
      return;
    }
    const sql = yield* SqlClient.SqlClient;
    const { from, to, week } = range;
    const dedupeKey = `notice:week:${week}`;
    if (
      (yield* sql`SELECT 1 FROM watch_outbox WHERE dedupe_key=${dedupeKey}`)
        .length
    ) {
      return;
    }
    const summary = serviceWeek(target.providers);
    const slice = 180 * minute;
    for (let start = from; start < to; start += slice) {
      const samples = yield* readings(start, Math.min(start + slice, to) - 1);
      for (const sample of samples) {
        summary.observe(sample);
      }
    }
    yield* fenced(
      token,
      enqueue({
        at: now,
        dedupeKey,
        kind: "digest",
        payload: { week, verdicts: summary.report((to - from) / minute) },
      })
    );
  });
