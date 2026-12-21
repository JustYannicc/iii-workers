import assert from "node:assert/strict";

import { Effect, Option, Schema, Stream } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { onTestFinished, test, vi } from "vitest";

import {
  teamUsage,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "../src/contracts.ts";
import { READ_TIMEOUT_MS } from "../ui/src/team/fresh-read.ts";
import { usageDays, usageRead } from "../ui/src/team/panels-state.ts";
import type { UsageReport } from "../ui/src/team/panels-state.ts";

const report = (tokens: number): UsageReport => {
  const current = {
    from: 0,
    to: 1,
    state: "complete",
    pool: { tokens },
    tokensPerPersonPerDay: null,
    teams: [],
  } as const;
  return { current, previous: current, zone: "UTC", unequalExposure: false };
};

type Answer = () => UsageReport | Promise<UsageReport>;
const initial = () => report(900);
const tab = () => {
  let next: Answer = initial;
  const client = fakeConsole(async () => await next());
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(usageRead);
  const read = () => registry.get(usageRead);
  const settled = async () =>
    Option.getOrThrow(
      await Effect.runPromise(
        AtomRegistry.toStream(registry, read().panel).pipe(
          Stream.filter((panel) => panel.kind !== "reading"),
          Stream.runHead
        )
      )
    );
  return {
    registry,
    client,
    read,
    settled,
    retry: () => {
      registry.set(read().retry, undefined);
    },
    answer: (fn: Answer) => {
      next = fn;
    },
  };
};

const encode = Schema.encodeSync(
  Schema.toCodecJson(teamUsage.error ?? Schema.Never)
);

test("all four ranges read only the gateway and revisiting a range makes a fresh read", async () => {
  const { registry, client, settled, answer, read } = tab();
  const ranges = [90, 1, 7, 30, 90] as const;
  const select = async (days: (typeof ranges)[number], index: number) => {
    answer(() => report(index));
    registry.set(usageDays, days);
    assert.equal(registry.get(read().panel).kind, "reading");
    assert.deepEqual(await settled(), { kind: "shown", value: report(index) });
  };
  await select(90, 0);
  await select(1, 1);
  await select(7, 2);
  await select(30, 3);
  await select(90, 4);
  assert.deepEqual(
    client.calls,
    ranges.map((days) => ({ functionId: teamUsage.id, payload: { days } }))
  );
});

test.each([
  new TeamNotConfigured(),
  new UnexpectedTeamAnswer(),
  new Error("failed"),
])(
  "a failed or refused read drops the previous figure until a fresh success (%s)",
  async (failure) => {
    const { registry, read, settled, retry, answer } = tab();
    registry.mount(read().panel);
    const first = await settled();
    assert.equal(first.kind, "shown");
    answer(() => {
      throw failure instanceof TeamNotConfigured ||
        failure instanceof UnexpectedTeamAnswer
        ? typedFailure(teamUsage.id, encode(failure))
        : failure;
    });
    retry();
    assert.deepEqual(registry.get(read().panel), { kind: "reading" });
    assert.deepEqual(
      await settled(),
      failure instanceof TeamNotConfigured
        ? { kind: "unavailable" }
        : { kind: "failed", timedOut: false }
    );
    answer(() => report(0));
    retry();
    assert.deepEqual(await settled(), { kind: "shown", value: report(0) });
  }
);

test("a late response cannot replace a timeout or the next successful read", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { registry, read, settled, retry, answer } = tab();
  registry.mount(read().panel);
  const first = await settled();
  assert.equal(first.kind, "shown");
  const late = Promise.withResolvers<UsageReport>();
  answer(async () => await late.promise);
  retry();
  assert.deepEqual(registry.get(read().panel), { kind: "reading" });
  await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
  assert.deepEqual(registry.get(read().panel), {
    kind: "failed",
    timedOut: true,
  });
  answer(() => report(17));
  retry();
  const fresh = await settled();
  assert.deepEqual(fresh, { kind: "shown", value: report(17) });
  late.resolve(report(42));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual(registry.get(read().panel), fresh);
});
