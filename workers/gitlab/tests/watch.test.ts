// The watches of one merge request, issue and pipeline on a test worker, with a stand-in for
// connect::request. The rules every watch keeps are tested in iii-effect-adapters; here: what is
// asked of GitLab, and what counts as news.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Answer } from "connect/testing";
import { Effect, Layer, Result, Schema } from "effect";
import { call } from "iii-effect";
import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import { issueWatch, mrWatch, pipelineWatch } from "../src/contracts/watch.ts";
import { watches } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { mergeRequest, ok, pipeline, user } from "./fixtures.ts";

const API = "/api/v4/projects";
const NOTES =
  "/notes?activity_filter=only_comments&order_by=created_at&per_page=100&sort=desc";
const OWN = user.id;
const defaults = Schema.decodeUnknownSync(settings.schema)({});

const note = (id: number, author: number, system = false) => ({
  author: { ...user, id: author },
  body: "private words",
  id,
  system,
});

const MR = {
  ...mergeRequest,
  description: "private words",
  head_pipeline: { ...pipeline, finished_at: null, status: "running" },
  title: "private title",
};
const ISSUE = {
  ...MR,
  assignees: [],
  due_date: "2026-12-30",
  iid: 7,
};

const watched = (watchId: string) => ({
  expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  watch_id: watchId,
});
const THING = { project: "team/engine" };
const watchMr = call(mrWatch.watch, {
  ...watched("m"),
  thing: { ...THING, iid: 12 },
});
const watchIssue = call(issueWatch.watch, {
  ...watched("i"),
  thing: { ...THING, iid: 7 },
});
const watchPipeline = call(pipelineWatch.watch, {
  ...watched("p"),
  thing: { ...THING, pipeline_id: 900 },
});

interface GitLab {
  readonly notes: Answer;
  readonly thing: Answer;
}
type Watch = typeof watchMr | typeof watchIssue | typeof watchPipeline;

/** GitLab with one thing and its comments, both to be changed between two looks. */
const gitlabWith = (thing: Answer, notes: readonly object[] = []) => {
  const now: GitLab = { notes: ok(notes), thing };
  const { run, sent } = withConnect(
    watches.pipe(Layer.provide(settings.of(defaults))),
    ({ path }) => {
      if (path === "/api/v4/user") {
        return ok(user);
      }
      return path.endsWith("/notes") ? now.notes : now.thing;
    },
    { account: { site: "gitlab.example.com" }, service: service.service }
  );
  /** Watched, and watched again after each change: what the last answer says. */
  const result = async (watch: Watch, ...changes: readonly Partial<GitLab>[]) =>
    await run(
      Effect.gen(function* watchAgain() {
        let answer = yield* watch;
        for (const change of changes) {
          Object.assign(now, change);
          answer = yield* watch;
        }
        return answer;
      })
    );
  const said = async (...asked: Parameters<typeof result>) =>
    Result.getOrThrow(await result(...asked));
  return { result, said, sent };
};

/** Fields of GitLab's answer that changed. */
interface Change {
  readonly assignees?: readonly { readonly id: number }[];
  readonly detailed_merge_status?: string;
  readonly due_date?: string | null;
  readonly has_conflicts?: boolean;
  readonly head_pipeline?: {
    readonly finished_at: string;
    readonly id: number;
    readonly status: string;
  };
  readonly labels?: readonly string[];
  readonly sha?: string;
  readonly state?: string;
  readonly status?: string;
  readonly title?: string;
  readonly updated_at?: string;
  readonly user_notes_count?: number;
}

const LATER = "2026-12-03T10:00:00.000Z";
const mr = (change: Change) => ({ thing: ok({ ...MR, ...change }) });
const issue = (change: Change) => ({ thing: ok({ ...ISSUE, ...change }) });

/** What an answer names as untold, by kind. */
const kindsOf = ({
  untold,
}: {
  readonly untold: readonly { readonly kind: string }[];
}) => untold.map(({ kind }) => kind);

const mrNewsAfter = async (...changes: readonly Change[]) =>
  kindsOf(await gitlabWith(ok(MR)).said(watchMr, ...changes.map(mr)));

test("watching a merge request reads it and its comments, and says ids and states only", async () => {
  const { sent, said } = gitlabWith(ok(MR), [note(5, 8), note(6, OWN)]);
  const answer = await said(watchMr);
  assert.deepEqual(answer.snapshot, {
    account: "work",
    iid: 12,
    last_comment_id: 5,
    merge_status: "mergeable",
    pipeline: { finished_at: null, id: 900, status: "running" },
    project_id: 42,
    standing: "mergeable",
    standing_sha: "abc123",
    state: "open",
  });
  assert.equal(answer.thing.account, "work");
  assert.deepEqual(kindsOf(answer), []);
  assert.deepEqual(sent.map(wentTo).slice(0, 2), [
    `GET ${API}/team%2Fengine/merge_requests/12`,
    `GET ${API}/team%2Fengine/merge_requests/12${NOTES}`,
  ]);
  const text = JSON.stringify({ ...answer, thing: undefined });
  for (const secret of ["private", "team/engine", "ada", "Ada"]) {
    assert.equal(text.includes(secret), false, secret);
  }
});

test("one that did not change is one request, by the project's number", async () => {
  const { sent, said } = gitlabWith(ok(MR), [note(5, 8)]);
  await said(watchMr, mr({}));
  assert.equal(sent.map(wentTo).at(-1), `GET ${API}/42/merge_requests/12`);
  assert.equal(sent.filter(({ path }) => path.endsWith("/notes")).length, 1);
});

test("a comment by somebody else is news, the account's own and GitLab's notes are not", async () => {
  const old = [note(5, 8)];
  const after = async (...added: object[]) => {
    const answer = await gitlabWith(ok(MR), old).said(watchMr, {
      ...mr({ updated_at: LATER }),
      notes: ok([...added, ...old]),
    });
    return kindsOf(answer);
  };
  assert.deepEqual(await after(note(6, 8)), ["commented"]);
  assert.deepEqual(await after(note(6, OWN)), []);
  assert.deepEqual(await after(note(6, 8, true)), []);
  assert.deepEqual(await after(), []);
});

test("a comment GitLab has not moved the change time for yet is read by the number of comments", async () => {
  const answer = await gitlabWith(ok(MR)).said(watchMr, {
    ...mr({ user_notes_count: 99 }),
    notes: ok([note(6, 8)]),
  });
  assert.deepEqual(kindsOf(answer), ["commented"]);
});

test("a review that asks for changes is news once, not again for a push", async () => {
  const asked = { detailed_merge_status: "requested_changes" };
  assert.deepEqual(await mrNewsAfter(asked), ["changes_requested"]);
  assert.deepEqual(await mrNewsAfter(asked, { ...asked, sha: "def456" }), []);
  const running = { detailed_merge_status: "ci_still_running", sha: "def456" };
  assert.deepEqual(await mrNewsAfter(asked, running, asked), []);
});

const failed = (id: number, finished: string) => ({
  head_pipeline: { ...pipeline, finished_at: finished, id, status: "failed" },
});

test("each failure of the head pipeline is news once, one that passed is not", async () => {
  assert.deepEqual(await mrNewsAfter(failed(900, LATER)), ["pipeline_failed"]);
  assert.deepEqual(
    await mrNewsAfter(failed(900, LATER), failed(900, LATER)),
    []
  );
  assert.deepEqual(await mrNewsAfter(failed(900, LATER), failed(901, LATER)), [
    "pipeline_failed",
  ]);
  assert.deepEqual(
    await mrNewsAfter(failed(900, LATER), failed(900, "2026-12-03T11:00:00Z")),
    ["pipeline_failed"],
    "its jobs ran again"
  );
  assert.deepEqual(
    await mrNewsAfter({
      head_pipeline: { ...pipeline, finished_at: LATER, status: "success" },
    }),
    []
  );
});

test("a conflict and a needed rebase are news, a draft's conflict too", async () => {
  assert.deepEqual(await mrNewsAfter({ detailed_merge_status: "conflict" }), [
    "conflict",
  ]);
  assert.deepEqual(
    await mrNewsAfter({
      detailed_merge_status: "draft_status",
      has_conflicts: true,
    }),
    ["conflict"]
  );
  assert.deepEqual(
    await mrNewsAfter({ detailed_merge_status: "need_rebase" }),
    ["needs_rebase"]
  );
});

test("a conflict is told again at a newer commit, once GitLab has tested that one", async () => {
  const conflict = { detailed_merge_status: "conflict" };
  assert.deepEqual(
    await mrNewsAfter(conflict, {
      detailed_merge_status: "checking",
      sha: "def456",
    }),
    []
  );
  assert.deepEqual(
    await mrNewsAfter(conflict, { ...conflict, sha: "def456" }),
    ["conflict"]
  );
});

test("that it can be merged comes once, whatever GitLab checks in between", async () => {
  const approved = { detailed_merge_status: "mergeable" };
  assert.deepEqual(
    await mrNewsAfter({ detailed_merge_status: "not_approved" }, approved),
    ["mergeable"]
  );
  const transient = [
    "approvals_syncing",
    "checking",
    "ci_must_pass",
    "ci_still_running",
    "preparing",
    "security_policy_pipeline_check",
    "status_checks_must_pass",
    "unchecked",
  ];
  const news = await Promise.all(
    transient.map(
      async (status) =>
        await mrNewsAfter(
          { detailed_merge_status: status, sha: "def456" },
          approved
        )
    )
  );
  assert.deepEqual(
    news,
    transient.map(() => [])
  );
});

test("it can be merged again after its pipeline failed and passed", async () => {
  assert.deepEqual(
    await mrNewsAfter(
      { ...failed(900, LATER), detailed_merge_status: "ci_must_pass" },
      { detailed_merge_status: "mergeable" }
    ),
    ["mergeable"]
  );
});

test("a merge request is done when merged, closed or no longer there", async () => {
  const ends = [
    [mr({ state: "merged" }), "merged"],
    [mr({ state: "closed" }), "closed"],
    [{ thing: { body: {}, status: 404 } }, "gone"],
  ] as const;
  for (const [change, end] of ends) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const answer = await gitlabWith(ok(MR)).said(watchMr, change);
    assert.deepEqual([answer.status, kindsOf(answer)], ["completed", [end]]);
  }
  const merging = await gitlabWith(ok(MR)).said(
    watchMr,
    mr({ state: "locked" })
  );
  assert.equal(merging.status, "active");
});

test("a merge request that is done starts nothing, however often it is watched", async () => {
  for (const end of [
    mr({ state: "merged" }),
    { thing: { body: {}, status: 404 } },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const again = await gitlabWith(ok(MR)).said(watchMr, end, {});
    assert.deepEqual(
      [again.status, again.stopped_because, again.untold],
      ["completed", "done", []]
    );
  }
});

test("a path that leads to another project by now is watched as it is now", async () => {
  let isReplaced = false;
  const { run } = withConnect(
    watches.pipe(Layer.provide(settings.of(defaults))),
    ({ path }) => {
      if (path === "/api/v4/user" || path.endsWith("/notes")) {
        return ok(path.endsWith("/notes") ? [] : user);
      }
      if (!isReplaced) {
        return ok(MR);
      }
      return path.startsWith(`${API}/42/`)
        ? { body: {}, status: 404 }
        : ok({ ...MR, project_id: 43 });
    },
    { account: { site: "gitlab.example.com" }, service: service.service }
  );
  const result = await run(
    Effect.gen(function* watchTheSamePath() {
      yield* watchMr;
      isReplaced = true;
      return yield* call(mrWatch.watch, {
        ...watched("other"),
        thing: { ...THING, iid: 12 },
      });
    })
  );
  const answer = Result.getOrThrow(result);
  assert.deepEqual(
    [answer.status, answer.snapshot.project_id, answer.untold],
    ["active", 43, []]
  );
});

test("what GitLab does not know, or GitLab not answering, starts no watch", async () => {
  const answers = await Promise.all(
    [404, 503].map(
      async (status) =>
        await gitlabWith({ body: {}, status }).result(watchPipeline)
    )
  );
  for (const answer of answers) {
    assert.equal(
      Result.getOrThrow(Result.flip(answer))._tag,
      "WatchUnreadable"
    );
  }
});

test("comments GitLab does not find are a failed look, not a merge request that is gone", async () => {
  const answer = await gitlabWith(ok(MR)).result(watchMr, {
    ...mr({ updated_at: LATER }),
    notes: { body: {}, status: 404 },
  });
  assert.equal(Result.getOrThrow(Result.flip(answer))._tag, "WatchUnreadable");
});

const issueNewsAfter = async (
  change: Change,
  notes: readonly object[] = []
) => {
  const answer = await gitlabWith(ok(ISSUE)).said(watchIssue, {
    ...issue({ updated_at: LATER, ...change }),
    notes: ok(notes),
  });
  return kindsOf(answer);
};

test("an issue: assigned to the account, another day and a comment are news, a label is not", async () => {
  assert.deepEqual(await issueNewsAfter({ assignees: [user] }), ["assigned"]);
  assert.deepEqual(
    await issueNewsAfter({ assignees: [{ ...user, id: 8 }] }),
    []
  );
  assert.deepEqual(await issueNewsAfter({ due_date: null }), ["rescheduled"]);
  assert.deepEqual(await issueNewsAfter({}, [note(9, 8)]), ["commented"]);
  assert.deepEqual(await issueNewsAfter({}, [note(9, OWN)]), []);
  assert.deepEqual(
    await issueNewsAfter({ labels: ["other"], title: "other" }),
    []
  );
});

test("an issue is done when closed or gone, and its answers hold ids, states and days", async () => {
  const { sent, said } = gitlabWith(ok(ISSUE));
  const answer = await said(watchIssue, issue({ state: "closed" }));
  assert.deepEqual([answer.status, kindsOf(answer)], ["completed", ["closed"]]);
  assert.deepEqual(answer.snapshot, {
    account: "work",
    assigned_to_me: false,
    due: "2026-12-30",
    iid: 7,
    last_comment_id: null,
    project_id: 42,
    state: "closed",
  });
  assert.deepEqual(sent.map(wentTo), [
    `GET ${API}/team%2Fengine/issues/7`,
    `GET ${API}/team%2Fengine/issues/7${NOTES}`,
    `GET ${API}/42/issues/7`,
  ]);
  const gone = await gitlabWith(ok(ISSUE)).said(watchIssue, {
    thing: { body: {}, status: 404 },
  });
  assert.deepEqual([gone.status, kindsOf(gone)], ["completed", ["gone"]]);
});

const RUNNING = { ...pipeline, status: "running" };
const pipelineAfter = async (...changes: Change[]) =>
  await gitlabWith(ok(RUNNING)).said(
    watchPipeline,
    ...changes.map((change) => ({ thing: ok({ ...RUNNING, ...change }) }))
  );

test("a pipeline waiting for a person is news each time it does", async () => {
  const manual = { status: "manual", updated_at: LATER };
  const waits = await pipelineAfter(manual);
  assert.deepEqual(
    [waits.status, kindsOf(waits)],
    ["active", ["waits_for_person"]]
  );
  const still = await pipelineAfter(manual, manual);
  assert.deepEqual(kindsOf(still), []);
  const again = await pipelineAfter(manual, {
    status: "manual",
    updated_at: "2026-12-03T11:00:00Z",
  });
  assert.deepEqual(kindsOf(again), ["waits_for_person"]);
  const pending = await pipelineAfter({ status: "pending" });
  assert.deepEqual([pending.status, kindsOf(pending)], ["active", []]);
});

test("a pipeline is done however it ended, and says neither its branch nor who ran it", async () => {
  for (const status of ["success", "failed", "canceled", "skipped"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const answer = await pipelineAfter({ status });
    assert.deepEqual([answer.status, kindsOf(answer)], ["completed", [status]]);
  }
  const canceling = await pipelineAfter({ status: "canceling" });
  assert.deepEqual(canceling.snapshot, {
    account: "work",
    pipeline_id: 900,
    project_id: 42,
    status: "canceling",
    waiting_since: null,
  });
  assert.equal(canceling.status, "active");
});

test.each([
  {
    id: "gitlab::mr",
    thing: { iid: 12, project: "team/engine" },
    watch: mrWatch,
  },
  {
    id: "gitlab::issue",
    thing: { iid: 7, project: "team/engine" },
    watch: issueWatch,
  },
  {
    id: "gitlab::pipeline",
    thing: { pipeline_id: 900, project: "team/engine" },
    watch: pipelineWatch,
  },
])(
  "a field $id's watch does not take is refused by its name",
  ({ id, thing, watch }) => {
    const sent = { expires_at: "2026-12-30T12:00:00Z", thing, watch_id: "w1" };
    const calls = {
      [`${id}::unwatch`]: { watch_id: "w1" },
      [`${id}::watch`]: sent,
      [`${id}::watch-look`]: {},
    };
    const exported = Object.values(watch);
    assert.deepEqual(droppedByWrites({ calls, exported }), []);
    const inside = { ...sent, thing: { ...thing, branch: "x" } };
    assert.throws(
      () => Schema.decodeUnknownSync(watch.watch.input)(inside),
      /it takes no field thing\.branch/u
    );
  }
);
