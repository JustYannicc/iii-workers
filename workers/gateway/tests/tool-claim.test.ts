import assert from "node:assert/strict";

import { AccessVerificationError } from "access/client";
import type { Principal } from "access/client";
import { test } from "vitest";

import { toolIntake } from "../src/team/tool-intake.ts";
import { verificationFailure } from "../src/team/verification.ts";

test("the tools route distinguishes definite refusals from unavailable intake", () => {
  assert.equal(
    verificationFailure(new AccessVerificationError("denied")).status,
    401
  );
  assert.equal(
    verificationFailure(new AccessVerificationError("forbidden")).status,
    403
  );
  assert.equal(
    verificationFailure(new AccessVerificationError("rate_limited")).status,
    429
  );
  assert.equal(verificationFailure(new Error("count failed")).status, 503);
});

const freshSignal = () => new AbortController().signal;

// A collector that records the order of holds, losses and releases.
const loss = (invalidate: () => void, log: string[] = []) => ({
  hold: () => {
    log.push("hold");
    return {
      invalidate: () => {
        log.push("lost");
        invalidate();
      },
      release: () => {
        log.push("release");
      },
    };
  },
});

// Once Access has consumed a claim, the collector must hear that it was lost
// whenever it cannot count it, so a week that missed it is withheld.
const claimed = (onClaim = () => {}) => ({
  consumeTools: async (): Promise<Principal> => {
    await Promise.resolve();
    onClaim();
    return {
      caller: "member",
      credential: "grant",
      team: "",
      admin: false,
      expiresAt: Date.now() + 60_000,
      maxConcurrent: 1,
      entitlements: [],
      directoryRevision: 1,
      directoryHistory: "a".repeat(64),
    };
  },
});

test("a claim lost after Access consumed it is reported once and never counted", async () => {
  const stop = new AbortController();
  let invalidated = 0;
  let counted = 0;
  const lose = toolIntake(
    claimed(() => {
      stop.abort();
    }),
    async () => {
      counted += 1;
      return await Promise.resolve(true);
    },
    loss(() => {
      invalidated += 1;
    })
  );
  await assert.rejects(lose("k", [], stop.signal));
  assert.equal(counted, 0);
  assert.equal(invalidated, 1);

  let rejected = 0;
  const fail = toolIntake(
    claimed(),
    async () => {
      await Promise.resolve();
      throw new Error("readiness");
    },
    loss(() => {
      rejected += 1;
    })
  );
  await assert.rejects(
    fail("k", [], new AbortController().signal),
    /readiness/u
  );
  assert.equal(rejected, 1);
});

test("a denied claim or a counted batch reports no loss, a refused batch does", async () => {
  let invalidated = 0;
  const invalidate = () => {
    invalidated += 1;
  };
  const denied = toolIntake(
    {
      consumeTools: async () => {
        await Promise.resolve();
        throw new AccessVerificationError("denied");
      },
    },
    async () => await Promise.resolve(true),
    loss(invalidate)
  );
  await assert.rejects(denied("k", [], new AbortController().signal));
  const counted = async (outcome: boolean) =>
    await toolIntake(
      claimed(),
      async () => await Promise.resolve(outcome),
      loss(invalidate)
    )("k", [], new AbortController().signal);
  assert.equal(await counted(true), true);
  assert.equal(invalidated, 0);
  // Verified, then refused by the collector: the week must not publish without it.
  assert.equal(await counted(false), false);
  assert.equal(invalidated, 1);
});

test("an abort while the count is pending reports the loss at once, and only once", async () => {
  const stop = new AbortController();
  const pending = Promise.withResolvers<boolean>();
  const started = Promise.withResolvers<undefined>();
  let invalidated = 0;
  const intake = toolIntake(
    claimed(),
    async () => {
      started.resolve(undefined);
      return await pending.promise;
    },
    loss(() => {
      invalidated += 1;
    })
  );
  const result = intake("k", [], stop.signal);
  await started.promise;
  stop.abort();
  assert.equal(invalidated, 1);
  pending.reject(new Error("cancelled"));
  await assert.rejects(result);
  assert.equal(invalidated, 1);
});

test("a confirmed claim holds the week until it is counted, and reports a loss before letting go", async () => {
  const log: string[] = [];
  const noted = () => loss(() => {}, log);
  await toolIntake(
    claimed(),
    async () => {
      log.push("count");
      return await Promise.resolve(true);
    },
    noted()
  )("k", [], freshSignal());
  assert.deepEqual(log, ["hold", "count", "release"]);

  log.length = 0;
  await assert.rejects(
    toolIntake(
      claimed(),
      async () => {
        log.push("count");
        await Promise.resolve();
        throw new Error("readiness");
      },
      noted()
    )("k", [], freshSignal())
  );
  assert.deepEqual(log, ["hold", "count", "lost", "release"]);

  // A count that never settles cannot keep the week held past an abort.
  log.length = 0;
  const stop = new AbortController();
  const never = Promise.withResolvers<boolean>();
  const counting = Promise.withResolvers<undefined>();
  const stalled = toolIntake(
    claimed(),
    async () => {
      log.push("count");
      counting.resolve(undefined);
      return await never.promise;
    },
    noted()
  )("k", [], stop.signal);
  await counting.promise;
  stop.abort();
  assert.deepEqual(log, ["hold", "count", "lost", "release"]);
  never.reject(new Error("cancelled"));
  await assert.rejects(stalled);
  assert.deepEqual(log, ["hold", "count", "lost", "release"]);

  // A denied claim consumed nothing: its reservation ends with no loss.
  log.length = 0;
  await assert.rejects(
    toolIntake(
      {
        consumeTools: async () => {
          await Promise.resolve();
          throw new AccessVerificationError("denied");
        },
      },
      async () => await Promise.resolve(true),
      noted()
    )("k", [], freshSignal())
  );
  assert.deepEqual(log, ["hold", "release"]);
});

// The week is reserved before Access is asked, so a claim Access commits just
// before the cutoff cannot miss its week however late the reply arrives.
test("a claim reserves its week before Access answers, and only a definitive refusal frees it without loss", async () => {
  const log: string[] = [];
  const refusal = async (answer: Error) => {
    log.length = 0;
    let seen: string[] = [];
    await assert.rejects(
      toolIntake(
        {
          consumeTools: async () => {
            seen = [...log];
            await Promise.resolve();
            throw answer;
          },
        },
        async () => await Promise.resolve(true),
        loss(() => {}, log)
      )("k", [], freshSignal())
    );
    assert.deepEqual(seen, ["hold"]);
    return [...log];
  };
  const freed = ["hold", "release"];
  const lostThenFreed = ["hold", "lost", "release"];
  assert.deepEqual(await refusal(new AccessVerificationError("denied")), freed);
  assert.deepEqual(
    await refusal(new AccessVerificationError("forbidden")),
    freed
  );
  assert.deepEqual(
    await refusal(new AccessVerificationError("rate_limited")),
    freed
  );
  assert.deepEqual(
    await refusal(new AccessVerificationError("unavailable")),
    lostThenFreed
  );
  assert.deepEqual(
    await refusal(new AccessVerificationError("missing")),
    lostThenFreed
  );
  assert.deepEqual(await refusal(new Error("socket hang up")), lostThenFreed);

  // A caller that leaves while Access is answering does not decide the
  // outcome: the reservation waits for Access's answer.
  const leaving = async (
    answerWith: (answer: PromiseWithResolvers<Principal>) => void
  ) => {
    log.length = 0;
    let counted = false;
    const stop = new AbortController();
    const answer = Promise.withResolvers<Principal>();
    const waiting = toolIntake(
      { consumeTools: async () => await answer.promise },
      async () => {
        counted = true;
        return await Promise.resolve(true);
      },
      loss(() => {}, log)
    )("k", [], stop.signal);
    stop.abort();
    assert.deepEqual(log, ["hold"]);
    answerWith(answer);
    await assert.rejects(waiting);
    assert.equal(counted, false);
    return [...log];
  };
  assert.deepEqual(
    await leaving((answer) => {
      answer.reject(new AccessVerificationError("denied"));
    }),
    ["hold", "release"]
  );
  assert.deepEqual(
    await leaving((answer) => {
      answer.reject(new AccessVerificationError("unavailable"));
    }),
    ["hold", "lost", "release"]
  );
  const consumed = await claimed().consumeTools();
  assert.deepEqual(
    await leaving((answer) => {
      answer.resolve(consumed);
    }),
    ["hold", "lost", "release"]
  );
});

test("an Access call that never answers ends its reservation at the deadline, and a late success is never counted", async () => {
  const log: string[] = [];
  const late = Promise.withResolvers<Principal>();
  let counted = false;
  await assert.rejects(
    toolIntake(
      // Ignores its signal: only the intake's own deadline can end the wait.
      { consumeTools: async () => await late.promise },
      async () => {
        counted = true;
        return await Promise.resolve(true);
      },
      loss(() => {}, log),
      10
    )("k", [], freshSignal())
  );
  assert.deepEqual(log, ["hold", "lost", "release"]);
  late.resolve(await claimed().consumeTools());
  await late.promise;
  await Promise.resolve();
  assert.equal(counted, false);
  assert.deepEqual(log, ["hold", "lost", "release"]);
});

test("a reply that arrives after the deadline is never counted, whichever settled first", async () => {
  const log: string[] = [];
  let counted = false;
  await assert.rejects(
    toolIntake(
      claimed(),
      async () => {
        counted = true;
        return await Promise.resolve(true);
      },
      loss(() => {}, log),
      // No time at all: any reply is past the deadline.
      0
    )("k", [], freshSignal())
  );
  assert.equal(counted, false);
  assert.deepEqual(log, ["hold", "lost", "release"]);
});
