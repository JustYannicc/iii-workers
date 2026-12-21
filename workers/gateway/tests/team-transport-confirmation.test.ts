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

test.each([
  "denied",
  "forbidden",
  "rate_limited",
  "unavailable",
  "allowed",
  "expired",
] as const)(
  "periodic verifier outage holds output until renewal and one final answer (%s)",
  async (ending) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const stop = new AbortController();
    const renewal = Promise.withResolvers<boolean>();
    const verifying = Promise.withResolvers<undefined>();
    const answer = Promise.withResolvers<undefined>();
    let attempts = 0;
    let waits = 0;
    const output: string[] = [];
    const stream = monitor(
      {
        fresh: () => true,
        waitForConfirmation: async () => await Promise.resolve(true),
        waitForNextConfirmation: async () => {
          waits += 1;
          return await renewal.promise;
        },
        recheck: async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new AccessVerificationError("unavailable");
          }
          verifying.resolve(undefined);
          await answer.promise;
          if (ending !== "allowed" && ending !== "expired") {
            throw new AccessVerificationError(ending);
          }
        },
      },
      stop
    );
    try {
      await vi.advanceTimersByTimeAsync(25_000);
      assert.equal(waits, 1);
      assert.equal(attempts, 1);
      const release = async () => {
        await stream.beforeOutput(stop.signal);
        stream.assertCurrent();
        output.push("bytes", "response.completed");
      };
      const blocked = release();
      await Promise.resolve();
      assert.deepEqual(output, []);
      renewal.resolve(ending !== "expired");
      if (ending !== "expired") {
        await verifying.promise;
        assert.deepEqual(output, []);
        assert.throws(stream.assertCurrent, { name: "StaleOwnerError" });
        answer.resolve(undefined);
      }
      if (ending === "allowed") {
        await blocked;
        assert.deepEqual(output, ["bytes", "response.completed"]);
      } else {
        await assert.rejects(blocked, { name: "AbortError" });
        assert.ok(stop.signal.aborted);
        assert.deepEqual(output, []);
      }
      assert.equal(attempts, ending === "expired" ? 1 : 2);
      assert.equal(waits, 1);
    } finally {
      stop.abort();
      vi.useRealTimers();
    }
  }
);

test.each(["denied", "forbidden", "rate_limited", "missing"] as const)(
  "a first periodic %s is final even with a heartbeat waiter",
  async (reason) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const stop = new AbortController();
    let waits = 0;
    const stream = monitor(
      {
        waitForNextConfirmation: async () => {
          waits += 1;
          return await Promise.resolve(true);
        },
        recheck: async () => {
          await Promise.reject(new AccessVerificationError(reason));
        },
      },
      stop
    );
    try {
      await vi.advanceTimersByTimeAsync(25_000);
      assert.ok(stop.signal.aborted);
      assert.equal(waits, 0);
      await assert.rejects(stream.beforeOutput(stop.signal));
    } finally {
      stop.abort();
      vi.useRealTimers();
    }
  }
);
