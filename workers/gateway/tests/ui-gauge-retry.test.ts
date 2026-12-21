import assert from "node:assert/strict";

import { Effect, Option, Schema, Stream } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { onTestFinished, test, vi } from "vitest";

import { GaugeRetry, teamGauges } from "../src/team/panels-contract.ts";
import { READ_TIMEOUT_MS } from "../ui/src/team/fresh-read.ts";
import { gauges, gaugeRetryText } from "../ui/src/team/panels-state.ts";

const settle = async (registry: AtomRegistry.AtomRegistry) =>
  Option.getOrThrow(
    await Effect.runPromise(
      AtomRegistry.toStream(registry, gauges.panel).pipe(
        Stream.filter((panel) => panel.kind !== "reading"),
        Stream.runHead
      )
    )
  );

for (const reason of ["busy", "timeout"] as const) {
  test(`a ${reason} gauge clears old rows, explains the wait and retries only on request`, async () => {
    const encode = Schema.encodeSync(
      Schema.toCodecJson(teamGauges.error ?? Schema.Never)
    );
    let calls = 0;
    const host = fakeConsole((id) => {
      assert.equal(id, teamGauges.id);
      calls += 1;
      if (calls === 2) {
        throw typedFailure(id, encode(new GaugeRetry({ reason })));
      }
      return {
        providers: [
          { provider: "example", state: "waiting", observedAt: null },
        ],
      };
    });
    const registry = host.registry();
    onTestFinished(() => {
      registry.dispose();
    });
    registry.mount(gauges.panel);
    const initial = await settle(registry);
    assert.equal(initial.kind, "shown");
    registry.set(gauges.retry, undefined);
    const failure = await settle(registry);
    assert.ok(failure.kind === "failed");
    assert.ok(!("value" in failure));
    assert.equal(
      gaugeRetryText(failure),
      reason === "busy"
        ? "The capacity planner is busy. Try again in a moment."
        : "The capacity check took too long. Try again."
    );
    assert.equal(calls, 2);
    registry.set(gauges.retry, undefined);
    const recovered = await settle(registry);
    assert.equal(recovered.kind, "shown");
    assert.equal(calls, 3);
  });
}

test("the dashboard deadline also explains that the gauge can be retried", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const pending = Promise.withResolvers<never>();
  const registry = fakeConsole(async () => await pending.promise).registry();
  onTestFinished(() => {
    registry.dispose();
    vi.useRealTimers();
  });
  registry.mount(gauges.panel);
  await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
  const panel = registry.get(gauges.panel);
  assert.ok(panel.kind === "failed");
  assert.equal(
    gaugeRetryText(panel),
    "The capacity check took too long. Try again."
  );
});
