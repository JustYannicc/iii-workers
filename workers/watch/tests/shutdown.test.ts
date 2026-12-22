import assert from "node:assert/strict";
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
