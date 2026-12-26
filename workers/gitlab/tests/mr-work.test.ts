// A merge set to go by itself taken back, and a rebase: what each answers when it was so already, when
// somebody was quicker, and while GitLab is still at it.
import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { ServiceUnavailable } from "connect/service";
import { Effect, Fiber, Latch } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import {
  mergeMrAny,
  rebaseMrAny,
  ServiceRefused,
  stopAutoMerge,
  stopAutoMergeAny,
} from "../src/contracts.ts";
import { alone } from "../src/one-at-a-time.ts";
import { BETWEEN, LOOKS, onceRebased, outcomeOf } from "../src/rebasing.ts";
import type { Rebasing } from "../src/rebasing.ts";
import { gitlab, headOf, mergeRequest, ok } from "./fixtures.ts";
import {
  asksInstead,
  mine,
  NAMED,
  P,
  rebaseMr,
  says,
  stopAutoMerge as stops,
  there,
} from "./own-world.ts";
import type { Partly } from "./own-world.ts";
import {
  answerOf,
  approved,
  endOf,
  failureOf,
  HEAD,
  onMr,
  refused,
  world,
} from "./work-world.ts";

const SET = { merge_when_pipeline_succeeds: true };
const CANCEL = "POST /cancel_merge_when_pipeline_succeeds";
const REBASE = "PUT /rebase";
const AWAY = new ServiceUnavailable({
  reason: "it is away",
  service: "GitLab",
});

/** GitLab whose merge request is `first`, and `then` once it was asked for a change. */
const turning = (
  first: Partly,
  then: Partly,
  answer: Parameters<typeof ok>[0] = {}
) => {
  let isAsked = false;
  return world((at) => {
    if (!at.startsWith("GET")) {
      isAsked = true;
      return ok(answer);
    }
    return at === "GET "
      ? ok({ ...mergeRequest, sha: HEAD, ...first, ...(isAsked && then) })
      : undefined;
  });
};
const stop = async (worker: ReturnType<typeof world>) =>
  await approved(worker, stopAutoMergeAny, onMr);

test("a set merge is stopped, and GitLab says that it is", async () => {
  const worker = turning(SET, { merge_when_pipeline_succeeds: false });
  assert.deepEqual(answerOf(await stop(worker)), { unchanged: false });
});

test("one that was not set, or is merged, is left alone", async () => {
  const cases = [
    [{ merge_when_pipeline_succeeds: false }, /was not set/u],
    [{ ...SET, state: "merged" }, /merged already/u],
  ] as const;
  await Promise.all(
    cases.map(async ([mr, why]) => {
      const { result, went } = await stop(world(() => {}, mr));
      const { note, unchanged } = answerOf({ result });
      assert.equal(unchanged, true);
      assert.match(note ?? "", why);
      assert.deepEqual(went, ["GET "]);
    })
  );
});

test("a merge somebody else made a second earlier is done, and nothing is sent", async () => {
  const input = {
    ...onMr,
    checks: "none",
    into: "main",
    remove_source_branch: false,
    sha: HEAD,
  };
  const merged = world(() => {}, { state: "merged" });
  const { result, went } = await approved(merged, mergeMrAny, input);
  const answer = answerOf({ result });
  assert.deepEqual([answer.merged, answer.unchanged], [true, true]);
  assert.deepEqual(went, ["GET "]);
  const other = world(() => {}, { sha: headOf(9), state: "merged" });
  const { note } = answerOf(await approved(other, mergeMrAny, input));
  assert.match(note ?? "", /another head than the one given: 9{40}/u);
});

test("one that merged first says so, and is never called stopped", async () => {
  const worker = turning(SET, { state: "merged" }, { status: "error" });
  const { note, unchanged } = answerOf(await stop(worker));
  assert.equal(unchanged, true);
  assert.match(note ?? "", /merged before this could stop it/u);
});

test("GitLab answers 201 also when it stopped nothing", async () => {
  // Somebody else stopped it first.
  const first = turning(
    SET,
    { merge_when_pipeline_succeeds: false },
    { status: "error" }
  );
  assert.equal(answerOf(await stop(first)).unchanged, true);
  const failure = failureOf(await stop(turning(SET, {}, { status: "error" })));
  assert.ok(failure instanceof ServiceRefused);
  assert.match(failure.reason, /may still merge by itself/u);
});

test("where GitLab gives no word and it is still set to, it is not called stopped", async () => {
  for (const flag of [true, null]) {
    const worker = turning(SET, { merge_when_pipeline_succeeds: flag });
    // oxlint-disable-next-line no-await-in-loop -- each spends an approval of the same call.
    const failure = failureOf(await stop(worker));
    assert.ok(failure instanceof ServiceRefused, String(flag));
    assert.match(failure.reason, /may still merge by itself/u);
  }
});

test("its own word, or none and no second look, stands for stopped", async () => {
  const said = await stop(turning(SET, {}, { status: "success" }));
  assert.equal(answerOf(said).unchanged, false);
  let isAsked = false;
  const unread = world((at) => {
    if (at === CANCEL) {
      isAsked = true;
      return ok({});
    }
    return isAsked ? refused(500) : undefined;
  }, SET);
  assert.equal(answerOf(await stop(unread)).unchanged, false);
});

test("who may not stop it is told so", async () => {
  const worker = world((at) => (at === CANCEL ? refused(401) : undefined), SET);
  const failure = failureOf(await stop(worker));
  assert.ok(failure instanceof ServiceRefused);
  assert.equal(failure.status, 401);
  assert.match(failure.reason, /this account may not stop it/u);
});

test("a merge train is left only after the person was asked", async () => {
  await asksInstead(stops, {
    [NAMED]: ok({ ...mine, merge_trains_enabled: true }),
    [P]: ok({ ...mine, merge_trains_enabled: true }),
  });
  assert.equal(stops.id, stopAutoMerge.id);
});

const rebase = async (worker: ReturnType<typeof world>, sha = HEAD) =>
  await approved(worker, rebaseMrAny, { ...onMr, sha });

test("a rebase answers the head it made", async () => {
  const worker = turning({}, { sha: headOf(3) });
  assert.deepEqual(answerOf(await rebase(worker)), {
    rebasing: false,
    sha: headOf(3),
    unchanged: false,
  });
});

test("somebody pushed since it was read: nothing is rebased", async () => {
  const { result, went } = await rebase(
    world(() => {}),
    headOf(1)
  );
  const { code, reason } = endOf({ result });
  assert.equal(code, "head_moved");
  assert.match(reason, /now 2{40}, not 1{40}, and nothing was done/u);
  assert.equal(went.length, 1);
});

test("one that has all of its target, or that GitLab rebases already, is left alone", async () => {
  const current = answerOf(
    await rebase(world(() => {}, { diverged_commits_count: 0 }))
  );
  assert.deepEqual([current.unchanged, current.rebasing], [true, false]);
  const running = answerOf(
    await rebase(world(() => {}, { rebase_in_progress: true }))
  );
  assert.deepEqual([running.unchanged, running.rebasing], [true, true]);
});

test("an error from before is not this one's, and the new head may come a moment later", async () => {
  const old = { merge_error: "it failed yesterday" };
  let looks = 0;
  const worker = world((at) => {
    if (at !== "GET ") {
      return at === REBASE ? ok({}) : undefined;
    }
    looks += 1;
    // The first is before the rebase, the second right after it.
    const sha = looks > 2 ? headOf(3) : HEAD;
    return ok({ ...mergeRequest, ...old, sha });
  });
  const { rebasing, sha } = answerOf(await rebase(worker));
  assert.deepEqual([rebasing, sha], [false, headOf(3)]);
});

test("a closed one is not rebased", async () => {
  const failure = failureOf(await rebase(world(() => {}, { state: "closed" })));
  assert.ok(failure instanceof ServiceRefused);
  assert.match(failure.reason, /this one is closed\. Nothing was done/u);
});

test("a conflict is said in words, and none of GitLab's own", async () => {
  const worker = turning(
    {},
    {
      detailed_merge_status: "conflict",
      merge_error: "words of the service",
    }
  );
  const failure = failureOf(await rebase(worker));
  assert.ok(failure instanceof ServiceRefused);
  assert.match(failure.reason, /its branch is as it was: it conflicts/u);
  assert.doesNotMatch(failure.reason, /words of the service/u);
});

test.each([
  [403, /may not push to its branch, that branch is gone, or it is protected/u],
  [409, /could not start it at that moment/u],
  [
    400,
    /^GitLab did not rebase it\. As it stands now, GitLab gives no reason/u,
  ],
])("a rebase GitLab refuses with %s says why", async (status, why) => {
  const failure = failureOf(
    await rebase(world((at) => (at === REBASE ? refused(status) : undefined)))
  );
  assert.ok(failure instanceof ServiceRefused);
  assert.equal(failure.status, status);
  assert.match(failure.reason, why);
});

test("a rebase nobody knows the end of is no refusal", async () => {
  const away = endOf(
    await rebase(world((at) => (at === REBASE ? AWAY : undefined)))
  );
  assert.equal(away.code, "unavailable");
  assert.match(away.reason, /may have happened: look before/u);
  const broken = endOf(
    await rebase(world((at) => (at === REBASE ? refused(502) : undefined)))
  );
  assert.equal(broken.code, "unavailable");
});

test("a rebase that could start a pipeline, or move a set merge, asks", async () => {
  await asksInstead(rebaseMr, { [`${P}/pipelines`]: ok([{ id: 1 }]) });
  await asksInstead(rebaseMr, {
    [`${P}/merge_requests`]: ok([{ ...there, ...SET }]),
  });
  await asksInstead(rebaseMr, {
    [`${P}/merge_requests/12`]: ok({ ...there, source_project_id: 43 }),
  });
});

test("a rebase of the default branch asks, or where GitLab names none", async () => {
  await asksInstead(rebaseMr, {
    [`${P}/merge_requests/12`]: ok({ ...there, source_branch: "main" }),
  });
  await Promise.all(
    [null, undefined].map(async (default_branch) => {
      await asksInstead(rebaseMr, {
        [NAMED]: says({ ...mine, default_branch }),
      });
    })
  );
});

const inOwn = { project: "ada/engine", title_now: "Fix the thing" };
const LOCKED = [contracts.rebaseMr, rebaseMrAny].map((contract) => ({
  id: contract.id,
  run: async (worker: ReturnType<typeof world>, iid: number) => {
    await approved(worker, contract, { ...inOwn, iid, sha: HEAD });
  },
}));
for (const contract of [stopAutoMerge, stopAutoMergeAny]) {
  LOCKED.push({
    id: contract.id,
    run: async (worker, iid) => {
      await approved(worker, contract, { ...inOwn, iid });
    },
  });
}
test.each(LOCKED)(
  "$id waits while a merge or an edit of that merge request runs",
  async ({ run }) => {
    const ends = Latch.makeUnsafe();
    const other = Effect.runPromise(ends.await.pipe(alone({ iid: 12 })));
    const held = gitlab(refused(404));
    const waiting = run(held, 12);
    // One of another merge request comes to its end meanwhile, so this one had its chance.
    const free = gitlab(refused(404));
    await run(free, 13);
    assert.ok(free.sent.length > 0);
    assert.equal(held.sent.length, 0);
    ends.openUnsafe();
    await Promise.all([other, waiting]);
    assert.ok(held.sent.length > 0);
  }
);

const BEFORE = { merge_error: "from yesterday", sha: HEAD };
/** The looks one after the other, and what they come to. */
const after = (...looks: readonly Rebasing[]) =>
  Effect.gen(function* wait() {
    const left = [...looks];
    const last = looks.at(-1) ?? {};
    const look = Effect.sync(() => left.shift() ?? last);
    const waiting = yield* Effect.forkChild(onceRebased(look, BEFORE));
    yield* TestClock.adjust(`${BETWEEN * (LOOKS - 1)} seconds`);
    return yield* Fiber.join(waiting);
  });

it.effect("the old head without a new error is no end of a rebase", () =>
  Effect.gen(function* ends() {
    const same = { ...BEFORE, rebase_in_progress: false };
    const none = { rebase_in_progress: false, sha: HEAD };
    const unsaid = { merge_error: "from yesterday" };
    for (const quiet of [same, none, unsaid]) {
      const looked = yield* after(quiet);
      assert.deepEqual(looked, { last: quiet, over: undefined });
      const { note, rebasing, unchanged } = yield* outcomeOf(BEFORE, looked);
      assert.deepEqual([rebasing, unchanged], [true, false]);
      // Only where GitLab says that it is not at it, and the old failure stands there still.
      assert.equal(
        /still shows the same failure as before.*most likely failed again/u.test(
          note ?? ""
        ),
        quiet === same
      );
    }
    const moved = { ...same, sha: headOf(3) };
    const { over } = yield* after(same, none, moved);
    assert.equal(over, moved);
    const failed = { ...same, merge_error: "of now" };
    const looked = yield* after(same, failed);
    assert.equal(looked.over, failed);
    const { reason } = yield* Effect.flip(outcomeOf(BEFORE, looked));
    assert.match(reason, /could not rebase it, and its branch is as it was/u);
  })
);

test("a head somebody pushed while the rebase failed is not the rebase's", async () => {
  const worker = turning(
    {},
    { merge_error: "words of the service", sha: headOf(3) }
  );
  const failure = failureOf(await rebase(worker));
  assert.ok(failure instanceof ServiceRefused);
  assert.match(
    failure.reason,
    /could not rebase it: .*Somebody pushed meanwhile, so its head is now 3{40}/u
  );
  assert.doesNotMatch(failure.reason, /as it was|words of the service/u);
});

it.effect("a rebase is waited for, but not without end", () =>
  Effect.gen(function* waits() {
    let looks = 0;
    const running = Effect.sync(() => {
      looks += 1;
      return { rebase_in_progress: true };
    });
    const waiting = yield* Effect.forkChild(onceRebased(running, BEFORE));
    yield* TestClock.adjust(`${BETWEEN * (LOOKS - 1)} seconds`);
    const looked = yield* Fiber.join(waiting);
    assert.equal(looked.over, undefined);
    assert.equal(looks, LOOKS);
    const { note, rebasing, unchanged } = yield* outcomeOf(BEFORE, looked);
    assert.deepEqual([rebasing, unchanged], [true, false]);
    assert.match(note ?? "", /do not send this again/u);
  })
);

it.effect("a look that fails meanwhile is made again", () =>
  Effect.gen(function* again() {
    let looks = 0;
    const look = Effect.suspend(() => {
      looks += 1;
      return looks < 3 ? Effect.fail("away") : Effect.succeed({ sha: "x" });
    });
    const waiting = yield* Effect.forkChild(onceRebased(look, BEFORE));
    yield* TestClock.adjust(`${BETWEEN * 2} seconds`);
    const { over } = yield* Fiber.join(waiting);
    assert.deepEqual(over, { sha: "x" });
  })
);
