// An edit that puts one person on or takes one off, makes a draft or none, or writes over a description
// that was read: what others did meanwhile stays, or is said.
import assert from "node:assert/strict";

import { test } from "vitest";

import { editMr, editMrAny, ServiceRefused } from "../src/contracts.ts";
import { titleAs } from "../src/follows.ts";
import { mergeRequest, ok, user } from "./fixtures.ts";
import { asksInstead, editMr as edits, runs, somebody } from "./own-world.ts";
import type { Partly } from "./own-world.ts";
import {
  answerOf,
  approved,
  endOf,
  failureOf,
  onMr,
  refused,
  whyWrong,
  world,
} from "./work-world.ts";

const grace = { ...user, id: 8, username: "grace.hopper" };
const alan = { ...user, id: 9, username: "alan" };
type Input = typeof editMrAny.input.Type;

/** GitLab whose lists a write replaces, and `meanwhile` what somebody does after the first look. */
const changing = (
  mr: Partly = {},
  { after = {}, meanwhile = {} }: { after?: Partly; meanwhile?: Partly } = {}
) => {
  const bodies: unknown[] = [];
  let looks = 0;
  const worker = world((at, sent) => {
    if (at === "GET ") {
      looks += 1;
      const state = {
        ...mergeRequest,
        ...mr,
        ...(looks > 1 && meanwhile),
        ...(bodies.length > 0 && after),
      };
      return ok(state);
    }
    if (at.endsWith("/milestones")) {
      return ok([{ id: 21, title: "Q3" }]);
    }
    if (at === "GET /api/v4/users") {
      return ok(
        [user, grace, alan].filter(
          ({ username }) => username === sent.query?.username
        )
      );
    }
    if (at !== "PUT ") {
      return;
    }
    bodies.push(sent.body);
    return ok(mergeRequest);
  });
  return { bodies, worker };
};
const edit = async (worker: ReturnType<typeof world>, input: Partial<Input>) =>
  await approved(worker, editMrAny, { ...onMr, ...input });

test("somebody added meanwhile stays when another one is added", async () => {
  const both = { reviewers: [alan, grace] };
  const { bodies, worker } = changing(
    { reviewers: [] },
    { after: both, meanwhile: { reviewers: [alan] } }
  );
  const answer = answerOf(
    await edit(worker, { add_reviewers: ["grace.hopper"] })
  );
  assert.deepEqual(bodies, [{ reviewer_ids: [9, 8] }]);
  assert.deepEqual([answer.unchanged, answer.note], [false, undefined]);
});

test("somebody who came meanwhile and is to be taken off is, though they were not there at first", async () => {
  const { bodies, worker } = changing(
    { reviewers: [alan] },
    {
      after: { reviewers: [alan] },
      meanwhile: { reviewers: [alan, grace] },
    }
  );
  const answer = answerOf(
    await edit(worker, { remove_reviewers: ["grace.hopper"] })
  );
  assert.deepEqual(bodies, [{ reviewer_ids: [9] }]);
  assert.equal(answer.unchanged, false);
});

test("a milestone is put on by its title and taken out, and not twice", async () => {
  const q3 = { id: 21, title: "Q3" };
  const putOn = changing({ milestone: null });
  answerOf(await edit(putOn.worker, { milestone: "Q3" }));
  assert.deepEqual(putOn.bodies, [{ milestone_id: 21 }]);
  const takenOut = changing({ milestone: q3 });
  answerOf(await edit(takenOut.worker, { milestone: null }));
  assert.deepEqual(takenOut.bodies, [{ milestone_id: 0 }]);
  const there = changing({ milestone: q3 });
  const again = await edit(there.worker, { milestone: "Q3" });
  assert.equal(answerOf(again).unchanged, true);
});

test("one is taken off by name in any capitals, and nobody else", async () => {
  const { bodies, worker } = changing(
    { assignees: [user, grace] },
    { after: { assignees: [user] } }
  );
  const { result, went } = await edit(worker, {
    remove_assignees: ["Grace.Hopper"],
  });
  assert.equal(answerOf({ result }).note, undefined);
  assert.deepEqual(bodies, [{ assignee_ids: [7] }]);
  // Who is taken off is known from the list itself, also when that account is gone.
  assert.ok(!went.some((one) => one.includes("/users")));
});

test("lists that are not what was written are said", async () => {
  const { worker } = changing(
    { reviewers: [] },
    { after: { reviewers: [alan] } }
  );
  const { note } = answerOf(
    await edit(worker, { add_reviewers: ["grace.hopper"] })
  );
  assert.match(
    note ?? "",
    /now reviewed by @alan, which is not what was asked for: somebody else changed it at the same time, or this GitLab keeps only the first/u
  );
});

test("an edit that finds it so already sends nothing", async () => {
  const same: readonly Partial<Input>[] = [
    { add_assignees: ["ada"] },
    { remove_reviewers: ["alan"] },
    { draft: false },
    { add_labels: ["bug"], remove_labels: ["later"], title: "Fix the thing" },
    { description: "Fixes the thing.", was: "What it was once" },
    { state: "reopen", target_branch: "main" },
  ];
  await Promise.all(
    same.map(async (input) => {
      const { bodies, worker } = changing();
      const { result } = await edit(worker, input);
      assert.equal(answerOf({ result }).unchanged, true, JSON.stringify(input));
      assert.deepEqual(bodies, []);
    })
  );
});

test("a description somebody changed since is not written over", async () => {
  const { bodies, worker } = changing({ description: "Somebody's words" });
  const { result } = await edit(worker, {
    description: "Mine",
    was: "Fixes the thing.",
  });
  const { code, message } = endOf({ result });
  assert.equal(code, "changed");
  assert.doesNotMatch(message, /Somebody's words/u);
  assert.deepEqual(bodies, []);
});

/** The count of its texts has gone on. */
const OVERTAKEN = { lock_version: 5 };
/** GitLab that refuses the write with 409, and has the merge request as `then` says after. */
const conflict = (then: Partly = OVERTAKEN) => {
  let isAsked = false;
  return world((at) => {
    if (at === "PUT ") {
      isAsked = true;
      return refused(409);
    }
    return at === "GET "
      ? ok({ ...mergeRequest, lock_version: 4, ...(isAsked && then) })
      : undefined;
  });
};
const text = { description: "Mine", was: "Fixes the thing." };
test("one changed between the look and the write is GitLab's to refuse, from 19.7 on", async () => {
  assert.equal(endOf(await edit(conflict(), text)).code, "changed");
  const more = { ...text, add_labels: ["later"] };
  const half = endOf(await edit(conflict(), more));
  assert.equal(half.code, "half_done");
  assert.match(half.reason, /labels or the state all the same/u);
  // Without was nobody said what was read, so the refusal stays as it came.
  const plain = await edit(conflict(), { description: "Mine" });
  assert.ok(failureOf(plain) instanceof ServiceRefused);
});

test("a 409 of a text nobody touched is no change of it, whatever else it is", async () => {
  // Such as another open merge request of the same two branches.
  const failure = failureOf(
    await edit(conflict({}), { ...text, target_branch: "next" })
  );
  assert.ok(failure instanceof ServiceRefused);
  assert.equal(failure.status, 409);
});

test("a draft is one by its title, whatever words GitLab takes for it", () => {
  assert.deepEqual(
    [
      titleAs("Fix", true),
      titleAs("[Draft] Fix", true),
      titleAs("Draft: (draft) Fix", false),
      titleAs("Fix the draft: now", false),
      titleAs("Draft: Fix", undefined),
    ],
    ["Draft: Fix", "[Draft] Fix", "Fix", "Fix the draft: now", "Draft: Fix"]
  );
});

test("marked ready, only the start of its title goes", async () => {
  const { bodies, worker } = changing({ draft: true, title: "Draft: Fix" });
  const result = await approved(worker, editMrAny, {
    ...onMr,
    draft: false,
    title_now: "Draft: Fix",
  });
  assert.equal(answerOf(result).unchanged, false);
  assert.deepEqual(bodies, [{ title: "Fix" }]);
});

test("a call that says two things of the same people is refused before anything is read", async () => {
  const wrong: readonly (readonly [Partial<Input>, RegExp])[] = [
    [{ add_reviewers: ["ada"], reviewers: [] }, /not both/u],
    [
      { add_assignees: ["ada"], remove_assignees: ["Ada"] },
      /name the same person/u,
    ],
    [{ state: "close", was: "x" }, /was goes with description/u],
  ];
  await Promise.all(
    wrong.flatMap(([input, why]) =>
      [editMr, editMrAny].map(async (contract) => {
        assert.match(await whyWrong(contract, { ...onMr, ...input }), why);
      })
    )
  );
});

test("in the person's own project, one of somebody else asks and one of theirs runs", async () => {
  for (const field of [
    "add_assignees",
    "add_reviewers",
    "remove_assignees",
    "remove_reviewers",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other says which one it was.
    await asksInstead(edits, {}, { [field]: [somebody.username] });
  }
  await runs(edits, {}, { remove_reviewers: ["ada"] });
});
