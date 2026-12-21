import assert from "node:assert/strict";

import { dailyEnrollment } from "access/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import {
  call,
  CallFailed,
  CurrentInvocation,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { IIIWorker } from "iii-effect/client";
import { quarter, usageReport } from "ledger/contracts";
import { onTestFinished, test, vi } from "vitest";

import { empty } from "../../ledger/src/aggregate.ts";
import { usageHandler } from "../../ledger/src/usage.ts";
import {
  TeamNotConfigured,
  teamUsage,
  UnexpectedTeamAnswer,
} from "../src/contracts.ts";
import { teamUsageLive, usageSource } from "../src/team/panel-usage.ts";
import { notConfigured, TeamPool } from "../src/team/pending-sources.ts";
import { build, undecoded } from "./team-world.ts";

test("the dashboard contract matches Ledger's window and complete report", () => {
  assert.equal(teamUsage.readOnly, true);
  const { internal } = teamUsage;
  assert.equal(internal, true);
  assert.equal(teamUsage.callers, "app");
  assert.equal(usageSource.id, usageReport.id);
  for (const key of ["input", "output"] as const) {
    assert.equal(usageSource[key], teamUsage[key]);
    assert.deepEqual(
      Schema.toJsonSchemaDocument(teamUsage[key]),
      Schema.toJsonSchemaDocument(usageReport[key])
    );
  }
});

const cell = (team: string, measuredTokens: number) => ({
  team,
  measuredTokens,
  provider: "example",
  model: "ordinary",
  summary: {
    ...empty(),
    attempts: 3,
    requests: 3,
    input: measuredTokens,
    output: 0,
  },
});
const day = quarter * 96;
const starting = Layer.succeed(TeamPool, {
  current: Effect.succeed({ configured: true, ready: false } as const),
});

// Run Ledger's handler over synthetic intervals. The previous period has no
// certified usage. The last day either has a gap or two certified teams,
// one of which Ledger always holds back.
const world = async (
  options: {
    gap?: boolean;
    personal?: boolean;
    refuse?: boolean;
    extra?: boolean;
  } = {}
) => {
  vi.stubEnv("LEDGER_ZONE", "UTC");
  vi.stubEnv("LEDGER_BREAKDOWN", "enabled");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const enrollment = implement(dailyEnrollment, ({ windows }) =>
    Effect.succeed({
      verified: true as const,
      days: windows.map((range) => ({ ...range, total: 6 })),
    })
  );
  const source = usageHandler(({ from, to }) =>
    Effect.succeed({
      access: "absent" as const,
      lost: new Set<number>(),
      rows: new Map(
        Array.from(
          { length: (to - from) / quarter - Number(options.gap === true) },
          (_, i) => {
            const bucket = from + i * quarter;
            const active = bucket === to - quarter;
            return [
              bucket,
              {
                certificate: {
                  bucket,
                  witnessVersion: 1 as const,
                  poolSafe: active,
                  teams: active ? ["blue", "red"] : [],
                },
                cells: active ? [cell("blue", 90), cell("red", 120)] : [],
              },
            ] as const;
          }
        )
      ),
    })
  );
  const ledger = await build(
    serve(source, enrollment).pipe(
      Layer.provideMerge(
        testLayer({
          name: "ledger",
          caller: { worker: options.refuse === true ? "other" : "gateway" },
        })
      )
    )
  );
  const worker = Context.get(ledger, IIIWorker);
  const asked: string[] = [];
  const gateway = await build(
    serve(teamUsageLive).pipe(
      Layer.provide(options.personal === true ? notConfigured : starting),
      Layer.provideMerge(
        testLayer({
          name: "gateway",
          caller: { worker: "browser:console-1" },
          intercept: ({ functionId, payload }, proceed) => {
            if (functionId !== usageReport.id) {
              return proceed;
            }
            asked.push(JSON.stringify(payload));
            return worker
              .invoke({
                dispatch: "remote",
                functionId,
                payload,
                metadata: undefined,
                namespace: undefined,
                timeout: undefined,
              })
              .pipe(
                Effect.provideService(CurrentInvocation, undefined),
                Effect.map((answer) =>
                  options.extra === true
                    ? {
                        ...Schema.decodeUnknownSync(usageReport.json.output)(
                          answer
                        ),
                        requests: 42,
                      }
                    : answer
                )
              );
          },
        })
      )
    )
  );
  return { ledger, gateway, asked };
};

for (const gap of [true, false]) {
  test.each([1, 7, 30, 90] as const)(
    `%i days reach Ledger unchanged and return the same bytes (gap: ${gap})`,
    async (days) => {
      // Fix the clock beyond the release delay even when CI runs near midnight.
      vi.setSystemTime(Date.UTC(2026, 10, 20, 12));
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { ledger, gateway, asked } = await world({ gap });
      const direct = await Effect.runPromise(
        call(undecoded(usageReport), { days }).pipe(Effect.provide(ledger))
      );
      const through = await Effect.runPromise(
        call(undecoded(teamUsage), { days }).pipe(Effect.provide(gateway))
      );
      assert.deepEqual(asked, [JSON.stringify({ days })]);
      assert.equal(JSON.stringify(through), JSON.stringify(direct));
      const { current, previous } = Schema.decodeUnknownSync(
        usageReport.json.output
      )(direct);
      assert.equal(current.to - current.from, days * day);
      assert.equal(previous.state, "complete");
      assert.equal(previous.pool?.tokens, 0);
      assert.equal(current.state, gap ? "missing" : "complete");
      assert.equal(current.pool?.tokens, gap ? undefined : 210);
      assert.equal(
        current.tokensPerPersonPerDay,
        gap ? null : 210 / (6 * days)
      );
      assert.deepEqual(
        current.teams,
        gap ? [] : [{ team: "blue", totals: { tokens: 90 } }]
      );
    }
  );
}

test("no team settings makes no source call", async () => {
  const { gateway, asked } = await world({ personal: true });
  const error = await Effect.runPromise(
    call(teamUsage, { days: 7 }).pipe(Effect.flip, Effect.provide(gateway))
  );
  assert.ok(error instanceof TeamNotConfigured);
  assert.deepEqual(asked, []);
});

test("a refusal stays a refusal", async () => {
  const { gateway } = await world({ refuse: true });
  const error = await Effect.runPromise(
    call(teamUsage, { days: 1 }).pipe(Effect.flip, Effect.provide(gateway))
  );
  assert.ok(error instanceof CallFailed);
  assert.equal(error.code, "UsageUnavailable");
  assert.equal(error.functionId, usageReport.id);
});

test("a new measure fails closed instead of being trimmed", async () => {
  const { gateway } = await world({ extra: true });
  const error = await Effect.runPromise(
    call(teamUsage, { days: 1 }).pipe(Effect.flip, Effect.provide(gateway))
  );
  assert.ok(error instanceof UnexpectedTeamAnswer);
});
