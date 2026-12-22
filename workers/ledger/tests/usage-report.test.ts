import assert from "node:assert/strict";
import { inspect } from "node:util";

import { dailyEnrollment, DailyEnrollmentError } from "access/contracts";
import type { EnrollmentWindow } from "access/contracts";
import { Effect, Layer, Tracer } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call, eventText, implement, serve, testLayer } from "iii-effect";
import { test, vi } from "vitest";

import { empty } from "../src/aggregate.ts";
import { quarter, UsageUnavailable, usageReport } from "../src/contracts.ts";
import { day } from "../src/ingest.ts";
import { usageHandler } from "../src/usage.ts";

const now = Date.UTC(2026, 2, 30, 10);
const end = Date.UTC(2026, 2, 29, 22);
const hour = 4 * quarter;
const marker = "planted-row-987654321";
const run = async (options: {
  days: 1 | 7 | 30 | 90;
  caller?: string;
  at?: number;
  open?: boolean;
  includeEarlier?: boolean;
  missingClaim?: boolean;
  dailyFailure?: DailyEnrollmentError["reason"];
  failure?: "missing" | "wrong" | "short" | "defect";
}) => {
  const events: WideEvent[] = [];
  const spans: Tracer.NativeSpan[] = [];
  const tracer = Tracer.make({
    span: (settings) => {
      const span = new Tracer.NativeSpan(settings);
      spans.push(span);
      return span;
    },
  });
  const seen: EnrollmentWindow[] = [];
  let detailReads = 0;
  const enrollment = implement(dailyEnrollment, ({ windows }) => {
    seen.push(...windows);
    if (options.dailyFailure !== undefined) {
      return Effect.fail(
        new DailyEnrollmentError({ reason: options.dailyFailure })
      );
    }
    if (options.failure === "missing") {
      return Effect.fail(
        new DailyEnrollmentError({ reason: "incomplete_history" })
      );
    }
    const days = windows.map((range, i) => ({
      ...range,
      total: i + 4,
      to: range.to + Number(options.failure === "wrong"),
    }));
    return Effect.succeed({
      verified: true as const,
      days: options.failure === "short" ? days.slice(1) : days,
    });
  });
  let reads = 0;
  let readTo = 0;
  const usage = usageHandler(({ from, to }) => {
    reads += 1;
    readTo = to;
    if (options.failure === "defect") {
      return Effect.die(new Error(marker));
    }
    const until = options.open === true ? Math.min(to, end - quarter) : to;
    return Effect.succeed({
      access:
        options.missingClaim === true
          ? ("claim" as const)
          : ("absent" as const),
      lost: new Set<number>(),
      rows: new Map(
        Array.from({ length: (until - from) / quarter }, (_, i) => {
          const bucket = from + i * quarter;
          const active =
            bucket === end - quarter ||
            (options.includeEarlier === true &&
              bucket === end - 23 * hour - quarter);
          return [
            bucket,
            {
              certificate: {
                bucket,
                witnessVersion: 1 as const,
                poolSafe: active,
                teams: [],
              },
              cells: active
                ? [
                    {
                      team: "red",
                      provider: "example",
                      model: "ordinary",
                      measuredTokens: 90,
                      summary: {
                        ...empty(),
                        attempts: 5,
                        requests: 5,
                        input: 80,
                        output: 10,
                        cacheRead: 40,
                        cacheWrite: 5,
                      },
                    },
                  ]
                : [],
            },
          ] as const;
        })
      ),
    });
  });
  const worker = serve(usage, enrollment).pipe(
    Layer.provideMerge(
      testLayer({
        name: "ledger",
        caller: { worker: options.caller ?? "gateway" },
        intercept: ({ functionId }, proceed) => {
          // Only Ledger serves a detail route here. Access's lookup will miss.
          if (functionId === "access::failure-detail") {
            detailReads += 1;
          }
          return proceed;
        },
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  vi.stubEnv("LEDGER_ZONE", "Europe/Paris");
  if (options.dailyFailure !== undefined) {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", "redacted");
  }
  try {
    const result = await Effect.runPromise(
      TestClock.setTime(options.at ?? now).pipe(
        Effect.andThen(call(usageReport, { days: options.days })),
        Effect.tap(() =>
          options.missingClaim === true
            ? call(usageReport, { days: options.days })
            : Effect.void
        ),
        Effect.result,
        Effect.provide(worker.pipe(Layer.provideMerge(TestClock.layer()))),
        Effect.withTracer(tracer)
      )
    );
    return { result, seen, events, spans, reads, readTo, detailReads };
  } finally {
    vi.unstubAllEnvs();
  }
};

test.each([1, 7, 30, 90] as const)(
  "reads both periods in local days (%i)",
  async (days) => {
    const { result, seen } = await run({ days });
    assert.equal(result._tag, "Success");
    const { current, previous, unequalExposure, zone } = result.success;
    assert.equal(zone, "Europe/Paris");
    assert.equal(unequalExposure, true);
    assert.equal(seen.length, days * 2);
    assert.deepEqual(seen.at(-1), { from: end - 23 * hour, to: end });
    assert.equal(previous.to, current.from);
    assert.equal(current.to, end);
    assert.equal(current.from, end - days * day + hour);
    assert.equal(
      previous.from,
      current.from - days * day - (days === 90 ? hour : 0)
    );
    assert.equal(
      current.tokensPerPersonPerDay,
      90 / ((days * (7 + 3 * days)) / 2)
    );
    assert.equal(previous.tokensPerPersonPerDay, 0);
    assert.deepEqual(previous.pool, { tokens: 0 });
    assert.deepEqual(current.pool, { tokens: 90 });
    assert.deepEqual(current.teams, []);
  }
);

test.each(["missing", "wrong", "short"] as const)(
  "rejects %s enrollment",
  async (failure) => {
    const { result } = await run({ days: 1, failure });
    assert.equal(result._tag, "Failure");
    assert.ok(result.failure instanceof UsageUnavailable);
    assert.equal(result.failure.reason, "unavailable");
  }
);

test.each([
  "invalid_range",
  "range_too_long",
  "incomplete_history",
  "unavailable",
] as const)(
  "redacted Access %s with missing detail closes usage",
  async (dailyFailure) => {
    const { result, seen, detailReads } = await run({ days: 1, dailyFailure });
    assert.equal(seen.length, 2);
    assert.equal(detailReads, 1);
    assert.equal(result._tag, "Failure");
    assert.ok(result.failure instanceof UsageUnavailable);
    assert.equal(result.failure.reason, "unavailable");
  }
);

test("the caller name check runs before either read", async () => {
  const { result, seen, reads } = await run({ days: 1, caller: "other" });
  assert.equal(result._tag, "Failure");
  assert.ok(result.failure instanceof UsageUnavailable);
  assert.equal(reads, 0);
  assert.deepEqual(seen, []);
});

test("a driver defect reaches neither the failure, wide event nor Effect spans", async () => {
  const { result, events, spans, reads } = await run({
    days: 7,
    failure: "defect",
  });
  assert.equal(reads, 1);
  assert.equal(result._tag, "Failure");
  assert.ok(result.failure instanceof UsageUnavailable);
  assert.equal(result.failure.message, "The usage report is unavailable");
  assert.ok(!inspect(result.failure, { depth: 10 }).includes(marker));
  assert.ok(eventText(events).includes("UsageUnavailable"));
  assert.ok(!eventText(events).includes(marker));
  assert.ok(spans.some((span) => span.name === usageReport.id));
  assert.ok(!inspect(spans, { depth: 10 }).includes(marker));
});

// Midnight in Paris after a 23-hour day. The published delay is elapsed time.
const release = end + 65 * 60_000;
const timed = async (days: 1 | 7 | 30 | 90, at: number, open: boolean) => {
  const { result, readTo } = await run({
    days,
    at,
    open,
    includeEarlier: true,
  });
  assert.equal(result._tag, "Success");
  return { report: result.success, readTo };
};

test.each([1, 7, 30, 90] as const)(
  "a sealed day and an open stream give identical %i-day reports until release",
  async (days) => {
    const before = await timed(days, release - 1, false);
    const open = await timed(days, release - 1, true);
    assert.deepEqual(before.report, open.report);
    assert.equal(before.readTo, end - 23 * hour);
    const { current, previous } = before.report;
    assert.equal(current.to, end);
    if (days === 1) {
      assert.equal(current.state, "missing");
      assert.equal(current.pool, null);
      assert.equal(current.tokensPerPersonPerDay, null);
      assert.deepEqual(previous.pool, { tokens: 90 });
    } else {
      assert.equal(current.state, "complete");
      assert.deepEqual(current.pool, { tokens: 90 });
    }
    const released = await timed(days, release, false);
    assert.equal(released.readTo, end);
    assert.deepEqual(released.report.previous, previous);
    assert.equal(released.report.current.state, "complete");
    assert.deepEqual(released.report.current.pool, {
      tokens: days === 1 ? 90 : 180,
    });
    const after = await timed(days, release + 1, false);
    assert.deepEqual(after.report, released.report);
    // The writer can catch up after the budget. Until then a gap remains.
    const late = await timed(days, release + 1, true);
    assert.deepEqual(late.report, before.report);
  }
);

test("an unreadable claim leaves the day missing and warns once without an activity marker", async () => {
  const { result, events, reads } = await run({
    days: 1,
    open: true,
    missingClaim: true,
    includeEarlier: true,
  });
  assert.equal(reads, 2);
  assert.equal(result._tag, "Success");
  assert.equal(result.success.current.state, "missing");
  assert.equal(result.success.current.pool, null);
  const text = eventText(events);
  assert.equal(
    text.split(
      "Restart coverage unavailable. Ledger cannot read the writer claim."
    ).length,
    2
  );
  assert.ok(text.includes('"restartCoverage":false'));
});
