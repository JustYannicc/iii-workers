import assert from "node:assert/strict";

import { Effect, Option, Stream } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { PlanningReport } from "health-contract/planning-status";
import { fakeConsole } from "iii-effect-ui/testing";
import { createElement } from "react";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { onTestFinished, test, vi } from "vitest";

import { teamPlanningStatus } from "../src/contracts.ts";
import type { Panel } from "../ui/src/team/fresh-read.ts";
import { planning } from "../ui/src/team/planning-state.ts";

const { PlanningSummary } = await vi.importActual<{
  PlanningSummary: ComponentType<{
    panel: Panel<PlanningReport>;
    onRetry: () => void;
  }>;
}>("../ui/src/team/planning-status.tsx");

const draw = (panel: Panel<PlanningReport>) =>
  renderToStaticMarkup(
    createElement(PlanningSummary, { panel, onRetry: () => assert.fail() })
  );

const now = Date.UTC(2026, 11, 15, 8);
const report: PlanningReport = {
  expiresAt: now + 40_000,
  timing: 21,
  storage: true,
};

test("the team shows both remedies and hides a clear or unconfigured status", () => {
  const warning = draw({ kind: "shown", value: report });
  assert.match(warning, /21 s of Watch’s 25 s budget on this machine/u);
  assert.match(warning, /more CPU/u);
  assert.match(warning, /Reduce accounts or quota windows/u);
  assert.equal(
    draw({
      kind: "shown",
      value: { ...report, timing: "clear", storage: false },
    }),
    ""
  );
  assert.equal(draw({ kind: "unavailable" }), "");
  assert.equal(draw({ kind: "reading" }), "");
});

test("the independent planning read retains fresh advice during refresh but expires while waiting", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(now);
  const pending = Promise.withResolvers<PlanningReport>();
  let count = 0;
  const host = fakeConsole(async () => {
    count += 1;
    if (count === 1) {
      return report;
    }
    if (count === 2) {
      return await pending.promise;
    }
    if (count === 3) {
      throw new Error("planted");
    }
    return {
      ...report,
      timing: "clear",
      storage: false,
      expiresAt: Date.now() + 60_000,
    };
  });
  const registry = host.registry();
  onTestFinished(() => {
    registry.dispose();
    vi.useRealTimers();
  });
  registry.mount(planning.panel);
  const settled = async () =>
    Option.getOrThrow(
      await Effect.runPromise(
        AtomRegistry.toStream(registry, planning.panel).pipe(
          Stream.filter((panel) => panel.kind !== "reading"),
          Stream.runHead
        )
      )
    );
  assert.deepEqual(await settled(), { kind: "shown", value: report });
  await vi.advanceTimersByTimeAsync(30_000);
  assert.equal(host.calls.length, 2);
  assert.match(draw(registry.get(planning.panel)), /21 s/u);
  await vi.advanceTimersByTimeAsync(10_000);
  assert.doesNotMatch(draw(registry.get(planning.panel)), /21 s/u);
  pending.resolve(report);
  await vi.advanceTimersByTimeAsync(0);
  assert.match(
    draw(registry.get(planning.panel)),
    /Check Watch’s health file/u
  );
  registry.set(planning.retry, undefined);
  await vi.advanceTimersByTimeAsync(0);
  const failure = draw(registry.get(planning.panel));
  assert.match(failure, /Try again/u);
  assert.doesNotMatch(failure, /planted|21 s/u);
  await vi.advanceTimersByTimeAsync(30_000);
  assert.equal(draw(registry.get(planning.panel)), "");
  assert.deepEqual(
    host.calls,
    Array.from({ length: 4 }, () => ({
      functionId: teamPlanningStatus.id,
      payload: {},
    }))
  );
});

test("an early expiry clears the text without delaying the next scheduled read", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(now);
  const host = fakeConsole(
    async () =>
      await Promise.resolve({
        ...report,
        expiresAt: Date.now() + 20_000,
      })
  );
  const registry = host.registry();
  onTestFinished(() => {
    registry.dispose();
    vi.useRealTimers();
  });
  registry.mount(planning.panel);
  await Effect.runPromise(
    AtomRegistry.toStream(registry, planning.panel).pipe(
      Stream.filter((panel) => panel.kind === "shown"),
      Stream.runHead
    )
  );
  await vi.advanceTimersByTimeAsync(20_000);
  assert.equal(registry.get(planning.panel).kind, "failed");
  await vi.advanceTimersByTimeAsync(10_000);
  assert.equal(host.calls.length, 2);
  assert.equal(registry.get(planning.panel).kind, "shown");
});
