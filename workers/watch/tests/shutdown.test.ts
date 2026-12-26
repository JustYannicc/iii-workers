import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Socket } from "node:net";

import { test, vi } from "vitest";

import { requireServing, watchShutdown } from "../src/shutdown.ts";

test("Watch only cuts remaining sockets five seconds after the first stop", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const shutdown = watchShutdown();
    const pending = shutdown.open(() => new Socket());
    const active = shutdown.open(() => new Socket());
    const thread = structuredClone(shutdown.flag);
    vi.advanceTimersByTime(60_000);
    assert.equal(active.destroyed, false);
    requireServing(thread);
    assert.equal(shutdown.signal.aborted, false);
    shutdown.begin();
    assert.equal(shutdown.signal.aborted, true);
    assert.throws(() => {
      requireServing(thread);
    }, /Watch is stopping/u);
    let attempted = false;
    const connect = () => {
      attempted = true;
      return new Socket();
    };
    assert.throws(() => shutdown.open(connect), /Watch is stopping/u);
    vi.advanceTimersByTime(4999);
    shutdown.begin();
    assert.equal(active.destroyed, false);
    assert.equal(pending.destroyed, false);
    vi.advanceTimersByTime(1);
    assert.equal(active.destroyed, true);
    assert.equal(pending.destroyed, true);
    assert.throws(() => shutdown.open(connect), /Watch is stopping/u);
    assert.equal(attempted, false);
  } finally {
    vi.useRealTimers();
  }
});

const source = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf-8");
const numbers = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((match) => Number(match.groups?.limit));

// When Watch dies, the managed pool's supervisor keeps the writer's lease for
// POST_SECONDS, so that a post already handed over ends before a successor.
test("the supervisor waits out the longest post a dead Watch can leave behind", () => {
  const [wait, ...others] = numbers(
    source("../../../examples/pool-runtime/managed/launch.py"),
    /^POST_SECONDS = (?<limit>\d+)$/gmu
  );
  assert.ok(wait !== undefined && others.length === 0);
  const dispatch = source("../src/dispatch.ts");
  const margins = [
    ...numbers(dispatch, /interval '(?<limit>\d+) milliseconds'/gu),
    ...numbers(dispatch, /\*1000\+(?<limit>\d+)/gu),
  ];
  assert.equal(margins.length, 2, "the lease and the claim each have a margin");
  const calls = numbers(
    source("../src/delivery.ts"),
    /"(?<limit>\d+) seconds"/gu
  );
  assert.equal(calls.length, 2, "the call and its effect each have a limit");
  // Watch's own limit dies with it. Then only the Slack worker's is left.
  const slack = numbers(
    source("../../../examples/pool-runtime/managed/slack_alarms.py"),
    /timeout_ms: (?<limit>\d+)/gu
  );
  assert.equal(slack.length, 1, "the Slack worker has one limit");
  const posts = [...calls.map((seconds) => seconds * 1000), ...slack];
  for (const margin of margins) {
    assert.ok(margin <= wait * 1000, "raise POST_SECONDS with Watch's margin");
    for (const post of posts) {
      assert.ok(post < margin, "a post outlives Watch's margin");
    }
  }
});
