import assert from "node:assert/strict";

import { AccessVerificationError } from "access/client";
import { test, vi } from "vitest";

import { confirmFresh, monitor } from "../src/team/stream-guard.ts";
import type { StreamAuthority } from "../src/team/stream-guard.ts";

test("parks a periodic verifier read and stream output through suspension", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const stop = new AbortController();
  let fresh = false;
  let rechecks = 0;
  const waiting = Promise.withResolvers<undefined>();
  const renewal = Promise.withResolvers<boolean>();
  const authority: StreamAuthority = {
    fresh: () => fresh,
    waitForConfirmation: async (signal) => {
      if (fresh) {
        return true;
      }
      signal.addEventListener(
        "abort",
        () => {
          renewal.resolve(false);
        },
        { once: true }
      );
      waiting.resolve(undefined);
      return await renewal.promise;
    },
    recheck: async (signal) => {
      await Promise.resolve();
      signal.throwIfAborted();
      rechecks += 1;
      assert.equal(fresh, true);
    },
  };
  const stream = monitor(authority, stop);
  try {
    await vi.advanceTimersByTimeAsync(25_000);
    await waiting.promise;
    let outputReady = false;
    const beforeOutput = stream.beforeOutput(stop.signal).then(() => {
      outputReady = true;
      return outputReady;
    });
    await Promise.resolve();
    assert.equal(outputReady, false);
    assert.equal(rechecks, 0);
    fresh = true;
    renewal.resolve(true);
    assert.equal(await beforeOutput, true);
    stream.assertCurrent();
    assert.equal(rechecks, 1);
  } finally {
    stop.abort();
    vi.useRealTimers();
  }
});

test("a denied periodic recheck aborts output even during suspension", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const stop = new AbortController();
  let fresh = true;
  const authority: StreamAuthority = {
    fresh: () => fresh,
    waitForConfirmation: async () => {
      await Promise.resolve();
      return true;
    },
    recheck: async () => {
      fresh = false;
      await Promise.reject(new AccessVerificationError("denied"));
    },
  };
  const stream = monitor(authority, stop);
  try {
    await vi.advanceTimersByTimeAsync(25_000);
    assert.equal(stop.signal.aborted, true);
    await assert.rejects(stream.beforeOutput(stop.signal), {
      name: "AbortError",
    });
  } finally {
    stop.abort();
    vi.useRealTimers();
  }
});

test("a lying confirmation cannot bypass the synchronous freshness check", async () => {
  const authority: StreamAuthority = {
    fresh: () => false,
    waitForConfirmation: async () => await Promise.resolve(true),
    recheck: async () => {
      await Promise.resolve();
    },
  };
  await assert.rejects(confirmFresh(authority, new AbortController().signal), {
    name: "StaleOwnerError",
  });
});
