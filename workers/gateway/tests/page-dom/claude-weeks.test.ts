// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
// Watch's reading of the Claude weeks holds for two minutes after its capture. A page that is left
// open goes on showing the latest one, also when the pool behind it was replaced in between.
import assert from "node:assert/strict";

import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { WeekReport } from "health-contract/claude-weeks";
import { consoleClient } from "iii-effect-ui";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { poolMode, teamClaudeWeeks } from "../../src/contracts.ts";
import { laterIfVisible } from "../../ui/src/pool/visible.ts";
import { pageDocument, weeks } from "../../ui/src/team/claude-weeks-state.ts";
import { renderModels } from "./models.ts";

const start = Date.UTC(2026, 11, 14, 8);
const second = 1000;
const minute = 60 * second;

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const open = async (captures: { at: number }) => {
  vi.useFakeTimers({
    toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
  });
  vi.setSystemTime(start);
  let calls = 0;
  const host = fakeConsole((id) => {
    if (id === poolMode.id) {
      return { mode: "team" };
    }
    if (id !== teamClaudeWeeks.id) {
      throw new Error("Unrelated source offline");
    }
    calls += 1;
    const expiresAt = captures.at + 2 * minute;
    if (expiresAt <= Date.now()) {
      throw new Error("no capture of the last two minutes");
    }
    return {
      expiresAt,
      groups: [],
      incomplete: false,
      resets: [],
    } satisfies WeekReport;
  });
  const container = await renderModels(host);
  const panel = () =>
    container.querySelector('[data-gateway-team="weeks"]')?.textContent ?? "";
  await advance(0);
  return { calls: () => calls, host, panel };
};

const shown = /No Opus, Sonnet or Fable week is used up/u;
const dead = /limits are unavailable/u;

test("a page left open follows the captures without going blank or dead", async () => {
  const captures = { at: start };
  const { calls, panel } = await open(captures);
  for (let passed = 0; passed < 10 * minute; passed += 5 * second) {
    captures.at = start + Math.floor(passed / minute) * minute;
    // oxlint-disable-next-line no-await-in-loop -- time passes in order.
    await advance(5 * second);
    assert.match(panel(), shown, `after ${passed / second} s`);
  }
  assert.ok(calls() <= 12, `${calls()} reads in ten minutes`);
});

test("after a replacement the panel comes back once the new pool has a capture", async () => {
  // As in a rehearsal: the last capture 77 s old when the tab reconnected, the next one 70 s later.
  const captures = { at: start };
  const { host, panel } = await open(captures);
  await advance(77 * second);
  await act(async () => {
    host.connection("reconnecting");
    host.connection("connected");
    await vi.advanceTimersByTimeAsync(3 * second);
  });
  assert.match(panel(), shown);
  await advance(45 * second);
  assert.match(panel(), dead);
  captures.at = Date.now() + 22 * second;
  vi.setSystemTime(captures.at);
  await advance(minute);
  assert.match(panel(), shown);
});

test("a hidden page is not read for", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const hidden = document.implementation.createHTMLDocument();
  assert.ok(hidden.hidden);
  const reads: string[] = [];
  const read = (from: string) => () => {
    reads.push(from);
  };
  laterIfVisible(hidden, minute, read("hidden"));
  laterIfVisible(document, minute, read("shown"));
  laterIfVisible(document, minute, read("called off"))();
  await vi.advanceTimersByTimeAsync(minute);
  assert.deepEqual(reads, ["shown"]);
});

test("an answer that is already too old is asked for once a minute, not at once again", async () => {
  const { calls, panel } = await open({ at: start - 10 * minute });
  assert.match(panel(), dead);
  const before = calls();
  await advance(5 * minute);
  const again = calls() - before;
  assert.ok(again >= 4 && again <= 5, `${again} reads in five minutes`);
});

/** The panel's own atom over time, with a pool that takes a moment to answer. */
const follow = async ({
  answersIn = 300,
  holds = 2 * minute,
  page = document,
  startsAt = 0,
  storedIn = 3 * second,
}: {
  readonly answersIn?: number;
  readonly holds?: number;
  readonly page?: Document;
  readonly startsAt?: number;
  /** How long after the minute its capture can be read. */
  readonly storedIn?: number;
} = {}) => {
  vi.useFakeTimers({
    toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
  });
  vi.setSystemTime(start + startsAt);
  const reads: number[] = [];
  let delay = answersIn;
  const host = fakeConsole(async () => {
    reads.push(Date.now() - start);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    setTimeout(resolve, delay, undefined);
    await promise;
    const capture = Math.floor((Date.now() - storedIn) / minute) * minute;
    return {
      expiresAt: capture + holds,
      groups: [],
      incomplete: false,
      resets: [],
    } satisfies WeekReport;
  });
  const registry = AtomRegistry.make({
    defaultIdleTTL: 400,
    initialValues: [
      [consoleClient, host.iii],
      [pageDocument, page],
    ],
  });
  onTestFinished(() => {
    registry.dispose();
    vi.useRealTimers();
  });
  const seen: { readonly at: number; readonly kind: string }[] = [];
  registry.subscribe(weeks, ({ kind }) => {
    seen.push({ at: Date.now() - start, kind });
  });
  await vi.advanceTimersByTimeAsync(answersIn);
  return {
    kind: () => registry.get(weeks).kind,
    reads,
    seen,
    slowDown: (ms: number) => {
      delay = ms;
    },
  };
};

for (const [what, options] of [
  ["opened just after the minute", { startsAt: second }],
  ["opened mid-minute", { startsAt: 30 * second }],
  [
    "whose accounts were read 20 s before the capture",
    { holds: 100 * second, startsAt: 50 * second },
  ],
] as const) {
  test(`a page ${what} never blinks and reads about once a minute`, async () => {
    const { reads, seen } = await follow(options);
    await vi.advanceTimersByTimeAsync(10 * minute);
    const first = seen.findIndex(({ kind }) => kind === "shown");
    assert.deepEqual(
      seen.slice(first).filter(({ kind }) => kind !== "shown"),
      []
    );
    assert.ok(
      reads.length >= 10 && reads.length <= 13,
      `${reads.length} reads`
    );
  });
}

test("a reading leaves the screen when it runs out, even while the next one is on its way", async () => {
  const { kind, reads, slowDown } = await follow({
    holds: 100 * second,
    startsAt: 30 * second,
  });
  slowDown(20 * minute);
  // Asked for again at 90 s, the reading runs out at 100.
  await vi.advanceTimersByTimeAsync(69 * second);
  assert.equal(reads.length, 2);
  assert.equal(kind(), "shown");
  await vi.advanceTimersByTimeAsync(2 * second);
  assert.notEqual(kind(), "shown");
});

test("the panel of a hidden page is not read for", async () => {
  const { reads } = await follow({
    page: document.implementation.createHTMLDocument(),
  });
  await vi.advanceTimersByTimeAsync(10 * minute);
  assert.equal(reads.length, 1);
});

test("a browser clock some seconds behind the pool's still shows the reading", async () => {
  const { kind } = await follow({ holds: 2 * minute + 8 * second });
  assert.equal(kind(), "shown");
});
