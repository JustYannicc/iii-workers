// Merging and approving a merge request: which head it was, whether it is merged, and why not.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { approveMrAny, mergeMrAny, ServiceRefused } from "../src/contracts.ts";
import { reworded } from "../src/requests.ts";
import {
  fromSession,
  gate,
  gitlab,
  headOf,
  mergeRequest,
  ok,
  project,
  SESSION,
  versionOf,
} from "./fixtures.ts";

const mr = { iid: 12, project: "team/engine", title_now: "Fix the thing" };
const MERGE = {
  ...mr,
  checks: "none",
  into: "main",
  remove_source_branch: true,
};

type Answered = Readonly<Record<string, boolean | string>>;
const reads = ({ method }: Sent) => method === "GET";
const methods = (sent: readonly Sent[]) => sent.map(({ method }) => method);

/** The merge sent once the person approved it. */
const merge = async (
  { run }: ReturnType<typeof gitlab>,
  more: Partial<typeof mergeMrAny.input.Type> = {}
) => {
  const input = { ...MERGE, ...more };
  gate.allow(mergeMrAny, input, SESSION);
  return await run(call(mergeMrAny, input, fromSession));
};
/** The same for an approval. */
const approve = async (
  { run }: ReturnType<typeof gitlab>,
  more: Partial<typeof approveMrAny.input.Type> = {}
) => {
  const input = { ...mr, ...more };
  gate.allow(approveMrAny, input, SESSION);
  return await run(call(approveMrAny, input, fromSession));
};

/**
 * GitLab with the merge request as `now` says, answering `answer` to what changes it; `then` is what
 * somebody else made of it by that moment.
 */
const refusing = (answer: Answer, now: Answered = {}, then: Answered = {}) => {
  let isAsked = false;
  return gitlab((sent) => {
    if (sent.path.endsWith("/projects/team%2Fengine")) {
      return ok(project);
    }
    if (sent.path.endsWith("/pipelines")) {
      return ok([]);
    }
    isAsked ||= !reads(sent);
    return reads(sent)
      ? ok({ ...mergeRequest, ...now, ...(isAsked && then) })
      : answer;
  });
};

/** Why a merge GitLab refused with this status was refused, the merge request being as `now` says. */
const refusedMerge = async (
  status: number,
  now: Answered,
  sha?: string,
  then: Answered = {}
) => {
  const worker = refusing({ body: { message: "refused" }, status }, now, then);
  const result = await merge(worker, sha === undefined ? {} : { sha });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof ServiceRefused);
  assert.equal(result.failure.status, status);
  // One try and one look after it: a refused merge is never sent again.
  assert.deepEqual(methods(worker.sent), [
    "GET",
    "GET",
    "GET",
    "GET",
    "GET",
    "PUT",
    "GET",
  ]);
  return result.failure.reason;
};

test("a refused merge says why, with the status it had", async () => {
  assert.match(
    await refusedMerge(405, { detailed_merge_status: "not_approved" }),
    /still needs approvals \(not_approved\)/u
  );
  assert.match(
    await refusedMerge(422, { detailed_merge_status: "conflict" }),
    /conflicts with its target branch/u
  );
  assert.match(
    await refusedMerge(409, { sha: headOf(2) }, headOf(1)),
    /head is now 2{40}, not 1{40}/u
  );
  // Somebody merged it after it was looked at.
  assert.match(
    await refusedMerge(405, {}, undefined, { state: "merged" }),
    /merged already/u
  );
  assert.match(await refusedMerge(401, {}), /this account may not merge it/u);
  assert.match(await refusedMerge(400, {}), /give sha/u);
  // Only an approval goes by the diff: a merge of the same head is no dead end.
  assert.doesNotMatch(
    await refusedMerge(409, { sha: headOf(1) }, headOf(1)),
    /without sha/u
  );
  assert.match(
    await refusedMerge(405, { detailed_merge_status: "from_the_future" }),
    /merge status is from_the_future/u
  );
});

test("a refusal stays as it came when the merge request can't be read, or when it is about something else", async () => {
  const looks = [
    ok(mergeRequest),
    ok([]),
    { body: {}, status: 403 },
    ok(project),
    ok(mergeRequest),
  ];
  const unread = await merge(
    gitlab((sent) =>
      reads(sent)
        ? (looks.pop() ?? { body: {}, status: 500 })
        : { body: {}, status: 405 }
    )
  );
  assert.ok(unread._tag === "Failure");
  assert.deepEqual(refusedWith(unread.failure), { code: "other", status: 405 });
  const busy = refusing({ body: {}, status: 429 });
  const limited = await merge(busy);
  assert.ok(limited._tag === "Failure");
  assert.deepEqual(refusedWith(limited.failure), {
    code: "other",
    status: 429,
  });
  assert.deepEqual(methods(busy.sent), [
    "GET",
    "GET",
    "GET",
    "GET",
    "GET",
    "PUT",
  ]);
});

/** What a merge answers when GitLab answers it with this. */
const merging = async (answered: Answered, when_pipeline_succeeds: boolean) => {
  const result = await merge(refusing(ok({ ...mergeRequest, ...answered })), {
    sha: headOf(1),
    when_pipeline_succeeds,
  });
  assert.ok(result._tag === "Success");
  // What GitLab answered is there as before.
  assert.equal(result.success.sha, "abc123");
  return result.success;
};

test("a merge says it is merged only when it is, and else what it waits for", async () => {
  const done = await merging({ state: "merged" }, false);
  assert.equal(done.merged, true);
  assert.equal(Object.hasOwn(done, "why_not"), false);
  // A pipeline that had passed already: merged at once, though asked for later.
  const atOnce = await merging({ state: "merged" }, true);
  assert.equal(atOnce.merged, true);
  const still = await merging({ state: "locked" }, false);
  assert.equal(still.merged, false);
  assert.match(still.why_not ?? "", /is merging it right now/u);
  const slow = await merging({ state: "opened" }, false);
  assert.match(slow.why_not ?? "", /still opened/u);
  const failed = await merging({ merge_error: "Rebase first" }, false);
  assert.equal(failed.merged, false);
  assert.match(failed.why_not ?? "", /^Nothing is merged: Rebase first$/u);
});

/** Why a merge asked for later is not made yet, by GitLab's answer. */
const why = async (answered: Answered) => {
  const { merged, why_not } = await merging(answered, true);
  assert.equal(merged, false);
  return why_not ?? "";
};

test("a merge asked for later says whether GitLab set it, whatever error is left from before", async () => {
  assert.match(
    await why({ merge_when_pipeline_succeeds: true }),
    /is set to merge by itself.*holds it up\.$/u
  );
  assert.match(
    await why({
      merge_error: "Rebase first",
      merge_when_pipeline_succeeds: true,
    }),
    /is set to merge by itself.*can be from an earlier try: Rebase first$/u
  );
  assert.match(
    await why({ merge_when_pipeline_succeeds: false }),
    /did not set it to merge by itself/u
  );
  // It began, so whether it is set for later is no longer the question.
  assert.match(
    await why({ merge_when_pipeline_succeeds: false, state: "locked" }),
    /is merging it right now/u
  );
  // An answer without the field says neither.
  assert.match(await why({}), /does not say whether it will/u);
});

test("a refusal in words keeps GitLab's code and how long it asked to wait", async () => {
  const result = await merge(
    refusing({ body: {}, headers: { "retry-after": "30" }, status: 409 }),
    { sha: headOf(1) }
  );
  assert.ok(result._tag === "Failure");
  const { failure } = result;
  assert.ok(failure instanceof ServiceRefused);
  assert.match(failure.reason, /head is now abc123/u);
  assert.equal(failure.retry_after, 30);
  // GitLab's own code stays too, where it gave one.
  const coded = new ServiceRefused({
    code: "some_code",
    reason: "x",
    service: "GitLab",
    status: 409,
  });
  assert.equal(reworded(coded, "In words.").code, "some_code");
});

test("an approval answers which head it was", async () => {
  // Given a head, GitLab holds the approval to it: nothing more is read, and that is the answer.
  const given = refusing(ok({}));
  const held = await approve(given, { sha: headOf(2) });
  assert.ok(held._tag === "Success");
  assert.deepEqual(held.success, { approved: true, sha: headOf(2) });
  assert.deepEqual(methods(given.sent), ["GET", "POST"]);
  const approving = async (versions: readonly number[]) => {
    const left = [...versions];
    const result = await approve(
      gitlab((sent) =>
        sent.path.endsWith("/versions")
          ? ok([versionOf(left.shift() ?? 0)])
          : ok(mergeRequest)
      )
    );
    assert.ok(result._tag === "Success");
    return result.success;
  };
  assert.deepEqual(await approving([2, 2]), { approved: true, sha: headOf(2) });
  // Somebody pushed meanwhile: approved, but nobody can tell which head.
  assert.deepEqual(await approving([2, 3]), { approved: true });
  const back = await approve(refusing(ok({})), { revoke: true });
  assert.ok(back._tag === "Success");
  assert.deepEqual(back.success, { approved: false });
});

/** Why an approval of `sha` GitLab refused with this status was refused, the head being `now`. */
const refusedApproval = async (status: number, now: string, sha: string) => {
  const result = await approve(refusing({ body: {}, status }, { sha: now }), {
    sha,
  });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof ServiceRefused);
  return result.failure.reason;
};

test("a refused approval says why", async () => {
  assert.match(
    await refusedApproval(409, headOf(2), headOf(1)),
    /head is now 2{40}, not 1{40}/u
  );
  assert.match(
    await refusedApproval(409, headOf(1), headOf(1)),
    /sha is refused every time.*mr::diff.*ask the person.*without sha/u
  );
  assert.match(
    await refusedApproval(401, headOf(1), headOf(1)),
    /may not approve it/u
  );
});

const credited = "Fix the till\n\nGenerated by Codex";

for (const option of [
  {},
  { without_agent_credits: false },
  { without_agent_credits: true },
]) {
  test(`a supplied message follows the switch without forwarding it: ${String(option.without_agent_credits)}`, async () => {
    const worker = refusing(ok({ ...mergeRequest, state: "merged" }));
    const result = await merge(worker, {
      ...option,
      merge_commit_message: credited,
    });
    assert.ok(result._tag === "Success");
    const removed = option.without_agent_credits === true;
    assert.equal(result.success.agent_credits_removed, removed || undefined);
    assert.equal(
      Object.hasOwn(result.success, "agent_credits_removed"),
      removed
    );
    assert.deepEqual(worker.sent.at(-1)?.body, {
      merge_commit_message: removed ? "Fix the till" : credited,
      should_remove_source_branch: true,
    });
  });
}

const withDefaults = (diffHeadSha: string) =>
  gitlab((sent) => {
    if (sent.path === "/api/graphql") {
      return ok({
        data: {
          project: {
            mergeRequest: {
              defaultMergeCommitMessage: credited,
              defaultSquashCommitMessage: "Squash\nGenerated with Cursor",
              diffHeadSha,
            },
          },
        },
      });
    }
    if (sent.path.endsWith("/projects/team%2Fengine")) {
      return ok(project);
    }
    return sent.path.endsWith("/merge_requests/12") || sent.method === "PUT"
      ? ok({ ...mergeRequest, squash_on_merge: true })
      : ok([]);
  });

test("a later merge cleans both GitLab defaults for the same head", async () => {
  const worker = withDefaults(mergeRequest.sha);
  const result = await merge(worker, {
    deploys_to: [],
    when_pipeline_succeeds: true,
    without_agent_credits: true,
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.agent_credits_removed, true);
  assert.deepEqual(worker.sent.at(-1)?.body, {
    auto_merge: true,
    merge_commit_message: "Fix the till",
    merge_when_pipeline_succeeds: true,
    should_remove_source_branch: true,
    squash_commit_message: "Squash",
  });
});

test("messages read from another head never reach the merge", async () => {
  const worker = withDefaults(headOf(2));
  const result = await merge(worker, {
    deploys_to: [],
    without_agent_credits: true,
  });
  assert.ok(result._tag === "Failure");
  assert.equal(methods(worker.sent).includes("PUT"), false);
});
