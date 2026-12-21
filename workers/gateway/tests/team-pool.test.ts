import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import { Reason, status } from "managed-contract/status";
import { test } from "vitest";

import { statusLive } from "../../pools/src/status.ts";
import { teamPoolLive } from "../src/team/panel-pool.ts";
import {
  TeamNotConfigured,
  teamPool,
  UnexpectedTeamAnswer,
} from "../src/team/panels-contract.ts";
import { notConfigured, TeamPool } from "../src/team/pending-sources.ts";
import { calls } from "./differencing/drill.ts";
import { configured, undecoded } from "./team-world.ts";

type Answer = Effect.Effect<unknown, CallFailed>;

// Exercise the real Pools handler on a synthetic probe. Intercept only to record
// the payload or substitute a source whose reply violates the protocol.
const worker = (
  reason: typeof Reason.Type | undefined,
  pool: Layer.Layer<TeamPool>,
  override?: Answer
) => {
  const asked: string[] = [];
  const source = statusLive({
    status: {
      draining: false,
      probe: async () => await Promise.resolve(reason),
    },
  });
  const layer = serve(teamPoolLive, source).pipe(
    Layer.provide(pool),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "browser:console-1" },
        name: "gateway",
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId !== status.id) {
            return proceed;
          }
          asked.push(JSON.stringify(payload));
          return override ?? proceed;
        },
      })
    )
  );
  return { asked, layer };
};

const notReady = Layer.succeed(TeamPool, {
  current: Effect.succeed({ configured: true, ready: false } as const),
});

test("only the gateway page reads pool readiness", () => {
  assert.equal(teamPool.id, "gateway::team::pool");
  const { internal } = teamPool;
  assert.equal(internal, true);
  assert.equal(teamPool.readOnly, true);
  assert.equal(teamPool.callers, "app");
});

for (const reason of [undefined, ...Reason.literals]) {
  test(`the gateway passes the source bytes unchanged for ${reason ?? "ready"}`, async () => {
    // The local readiness hint deliberately disagrees with the fresh answer.
    const { layer, asked } = worker(
      reason,
      reason === undefined ? notReady : configured
    );
    const [direct, through] = await Effect.runPromise(
      Effect.all([
        call(undecoded(status), {}),
        call(undecoded(teamPool), {}),
      ]).pipe(Effect.provide(layer))
    );
    assert.equal(JSON.stringify(through), JSON.stringify(direct));
    assert.deepEqual(asked, ["{}", "{}"]);
  });
}

test("case 27: no live counts or times at any clock, including membership changes", async () => {
  const reads = calls.filter(({ fn }) => fn === status.id);
  assert.equal(reads.length, 10);
  const { layer, asked } = worker(undefined, configured);
  const sent = await Effect.runPromise(
    Effect.all(reads.map(({ input }) => call(undecoded(teamPool), input))).pipe(
      Effect.provide(layer)
    )
  );
  assert.deepEqual(
    asked,
    reads.map(() => "{}")
  );
  for (const [i, answer] of sent.entries()) {
    assert.equal(
      JSON.stringify(answer),
      '{"protocol":1,"ready":true}',
      reads[i]?.clock
    );
  }
});

test("no team settings means no source call", async () => {
  const { layer, asked } = worker(undefined, notConfigured);
  const failure = await Effect.runPromise(
    Effect.flip(call(teamPool, {})).pipe(Effect.provide(layer))
  );
  assert.ok(failure instanceof TeamNotConfigured);
  assert.deepEqual(asked, []);
});

const failed = async (answer: Answer) =>
  await Effect.runPromise(
    Effect.flip(call(teamPool, {})).pipe(
      Effect.provide(worker(undefined, configured, answer).layer)
    )
  );

test("a refusal stays a refusal without the source's message", async () => {
  const failure = await failed(
    Effect.fail(
      new CallFailed({
        code: "denied",
        functionId: status.id,
        message: "private text",
      })
    )
  );
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "denied");
  assert.doesNotMatch(JSON.stringify(failure), /private text/u);
});

for (const answer of [
  { protocol: 2, ready: true },
  { protocol: 1, ready: true, count: 1 },
  { protocol: 1, ready: false, reason: "unknown" },
  { protocol: 1, ready: "yes" },
  { protocol: 1 },
  { ready: true },
  null,
]) {
  test(`refuses an unexpected status without trimming: ${JSON.stringify(answer)}`, async () => {
    assert.ok(
      (await failed(Effect.succeed(answer))) instanceof UnexpectedTeamAnswer
    );
  });
}
