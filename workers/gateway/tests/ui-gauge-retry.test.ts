import assert from "node:assert/strict";

import { Effect, Option, Schema, Stream } from "effect";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { onTestFinished, test, vi } from "vitest";

import {
  ForecastRetry,
  GaugeRetry,
  teamForecast,
  teamGauges,
} from "../src/team/panels-contract.ts";
import { READ_TIMEOUT_MS } from "../ui/src/team/fresh-read.ts";
import type { Panel } from "../ui/src/team/fresh-read.ts";
import {
  forecastFor,
  gauges,
  gaugeRetryText,
} from "../ui/src/team/panels-state.ts";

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
  test(`a ${reason} gauge clears old rows and offers a manual retry after bounded attempts`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const encode = Schema.encodeSync(
      Schema.toCodecJson(teamGauges.error ?? Schema.Never)
    );
    let calls = 0;
    let blocked = false;
    const host = fakeConsole((id) => {
      assert.equal(id, teamGauges.id);
      calls += 1;
      if (blocked) {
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
      vi.useRealTimers();
    });
    registry.mount(gauges.panel);
    const initial = await settle(registry);
    assert.equal(initial.kind, "shown");
    blocked = true;
    registry.set(gauges.retry, undefined);
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    const failure = await settle(registry);
    assert.ok(failure.kind === "failed");
    assert.ok(!("value" in failure));
    assert.equal(
      gaugeRetryText(failure),
      reason === "busy"
        ? "The capacity planner is busy. Try again in a moment."
        : "The capacity check took too long. Try again."
    );
    const attempts = reason === "busy" ? 2 : 1;
    assert.equal(calls, attempts + 1);
    blocked = false;
    registry.set(gauges.retry, undefined);
    const recovered = await settle(registry);
    assert.equal(recovered.kind, "shown");
    assert.equal(calls, attempts + 2);
  });
}

const busy = (id: string) => {
  if (id === teamGauges.id) {
    const encode = Schema.encodeSync(
      Schema.toCodecJson(teamGauges.error ?? Schema.Never)
    );
    return typedFailure(id, encode(new GaugeRetry({ reason: "busy" })));
  }
  assert.equal(id, teamForecast.id);
  const encode = Schema.encodeSync(
    Schema.toCodecJson(teamForecast.error ?? Schema.Never)
  );
  return typedFailure(id, encode(new ForecastRetry({ reason: "busy" })));
};

for (const page of ["gauges", "forecast"] as const) {
  for (const outcome of ["released", "busy", "stalled"] as const) {
    test(`${page} keeps one deadline when the monitor slot is ${outcome}`, async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const pending = Promise.withResolvers<never>();
      let held = true;
      const host = fakeConsole(async (id) => {
        if (held) {
          throw busy(id);
        }
        if (outcome === "stalled") {
          return await pending.promise;
        }
        return page === "gauges"
          ? { providers: [] }
          : { asOf: null, enrolled: null, stages: [] };
      });
      const registry = host.registry();
      onTestFinished(() => {
        registry.dispose();
        vi.useRealTimers();
      });
      const panel: Atom.Atom<Panel<unknown>> =
        page === "gauges" ? gauges.panel : registry.get(forecastFor(0)).panel;
      registry.mount(panel);
      await vi.advanceTimersByTimeAsync(8000);
      assert.deepEqual(registry.get(panel), { kind: "reading" });
      assert.equal(host.calls.length, 1);
      held = outcome === "busy";
      await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 8000);
      const result = registry.get(panel);
      if (outcome === "released") {
        assert.equal(result.kind, "shown");
      } else {
        assert.ok(result.kind === "failed");
        assert.equal(result.timedOut, outcome === "stalled");
        assert.equal(result.busy === true, outcome === "busy");
      }
      await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
      assert.equal(host.calls.length, 2);
    });
  }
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

test("an older gateway can reject the new fields and still show an ordinary estimate", async () => {
  const host = fakeConsole((id, input) => {
    if (Schema.is(Schema.Struct({ speed: Schema.Literal(true) }))(input)) {
      throw typedFailure(id, {
        _tag: "CallFailed",
        code: "invalid_input",
        functionId: id,
        message: "Unknown fields",
      });
    }
    return { providers: [] };
  });
  const registry = host.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(gauges.panel);
  const result = await settle(registry);
  assert.equal(result.kind, "shown");
  assert.deepEqual(
    host.calls.map(({ payload }) => payload),
    [
      {
        accounts: true,
        apart: true,
        bounds: true,
        gaps: true,
        largeRequests: true,
        live: true,
        severalRequests: true,
        speed: true,
        subscriptions: true,
      },
      {},
    ]
  );
});
