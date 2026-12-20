// The team panels' reads fail closed: a failed, refused or late read clears the panel and keeps
// nothing from before, every read ends shown, unavailable or failed, and only a fresh successful
// read shows figures again.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { onTestFinished, test, vi } from "vitest";

import { TeamNotConfigured, teamHealth } from "../src/team/panels-contract.ts";
import type { StatusView } from "../src/team/panels-contract.ts";
import { READ_TIMEOUT_MS } from "../ui/src/team/fresh-read.ts";
import type { Panel } from "../ui/src/team/fresh-read.ts";
import { health } from "../ui/src/team/panels-state.ts";

const AT = Date.UTC(2026, 11, 14, 12, 0);

const viewAt = (healthy: number): StatusView => ({
  asOf: AT,
  incidents: [],
  providers: [
    {
      deficit: 12,
      exactAt: AT,
      exhaustionAt: AT + 60_000,
      healthy,
      level: "ok",
      nextResetAt: AT + 3_600_000,
      paid: 4,
      provider: "claude",
      unit: "tokens",
    },
  ],
});

// What the gateway sends when it serves no team pool, encoded by its contract.
const encodeFailure = Schema.encodeSync(
  Schema.toCodecJson(teamHealth.error ?? Schema.Never)
);
const notConfigured = () =>
  typedFailure(teamHealth.id, encodeFailure(new TeamNotConfigured()));

type Answer = () => StatusView | Promise<never>;

/** A console tab whose gateway answers with `next()`, swapped by the test between reads. */
const tab = (first: Answer) => {
  let next = first;
  const console = fakeConsole(async (id) => {
    assert.equal(id, teamHealth.id);
    return await next();
  });
  const registry = console.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(health.panel);
  return {
    answer: (then: Answer) => {
      next = then;
    },
    console,
    registry,
  };
};

/** The panel once `settled` holds, by its own updates. */
const panelWhen = async (
  registry: AtomRegistry.AtomRegistry,
  settled: (panel: Panel<StatusView>) => boolean
) =>
  Option.getOrThrow(
    await Effect.runPromise(
      AtomRegistry.toStream(registry, health.panel).pipe(
        Stream.filter(settled),
        Stream.runHead
      )
    )
  );

const notReading = (panel: Panel<StatusView>) => panel.kind !== "reading";

test("a successful read is shown", async () => {
  const { registry, console } = tab(() => viewAt(3));
  assert.deepEqual(await panelWhen(registry, notReading), {
    kind: "shown",
    value: viewAt(3),
  });
  assert.deepEqual(console.timeouts, [READ_TIMEOUT_MS]);
});

test("a gateway with no team pool leaves the panel unavailable", async () => {
  const { registry } = tab(() => {
    throw notConfigured();
  });
  assert.deepEqual(await panelWhen(registry, notReading), {
    kind: "unavailable",
  });
});

test("a failed read after a shown one clears the panel and keeps nothing", async () => {
  const { registry, answer } = tab(() => viewAt(3));
  await panelWhen(registry, notReading);
  answer(() => {
    throw new Error("the Watch worker is not running");
  });
  const seen: Panel<StatusView>[] = [];
  const cancel = registry.subscribe(health.panel, (panel) => {
    seen.push(panel);
  });
  onTestFinished(cancel);
  registry.set(health.retry, undefined);
  assert.deepEqual(await panelWhen(registry, notReading), {
    kind: "failed",
    timedOut: false,
  });
  // Nothing from before was shown while it read again, nor after it failed.
  assert.ok(
    seen.every((panel) => panel.kind !== "shown"),
    JSON.stringify(seen)
  );
});

test("Try again recovers with a fresh read, and only that read is shown", async () => {
  const { registry, answer, console } = tab(() => {
    throw new Error("refused");
  });
  const failed = await panelWhen(registry, notReading);
  assert.equal(failed.kind, "failed");
  answer(() => viewAt(5));
  registry.set(health.retry, undefined);
  assert.deepEqual(await panelWhen(registry, notReading), {
    kind: "shown",
    value: viewAt(5),
  });
  assert.equal(console.calls.length, 2);
});

test("a read that does not answer within 25 s fails the panel instead of leaving it busy", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { registry } = tab(
    async () =>
      // oxlint-disable-next-line promise/avoid-new -- an answer that never comes.
      await new Promise<never>(() => {
        // Never settles.
      })
  );
  assert.equal(registry.get(health.panel).kind, "reading");
  await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
  assert.equal(registry.get(health.panel).kind, "reading");
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(registry.get(health.panel), {
    kind: "failed",
    timedOut: true,
  });
});
