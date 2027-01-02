// One item whole: what it takes, its newest conversation, and what can be done with it, by whom and why
// not. The merge carries what gitlab::mr::view says of it, word for word.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { wentTo } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { mergeMr, readItem } from "../src/contracts.ts";
import type { Action } from "../src/contracts/items-read.ts";
import { mergeRequest, ok, project } from "./fixtures.ts";
import {
  as,
  data,
  issueNode,
  mrNode,
  nodes,
  person,
  questionOf,
  world,
} from "./items-world.ts";
import type { Fields } from "./items-world.ts";

const HEAD = "c".repeat(40);
const ID = "pull_request:gitlab.com/acme/shop#12";

const note = (id: number, over: Fields = {}) => ({
  author: person("bob"),
  body: `Comment ${id}`,
  createdAt: "2026-12-02T10:00:00Z",
  id: `gid://gitlab/Note/${id}`,
  position: null,
  system: false,
  ...over,
});
const thread = (id: string, notes: readonly Fields[], over: Fields = {}) => ({
  id: `gid://gitlab/Discussion/${id}`,
  notes: { nodes: notes, pageInfo: { hasNextPage: false } },
  resolvable: false,
  resolved: false,
  ...over,
});

const detail = (over: Fields = {}) =>
  mrNode(12, {
    approvalsRequired: 1,
    approvedBy: nodes(),
    availableAutoMergeStrategies: [],
    description: "Fixes it.",
    diffHeadSha: HEAD,
    diffRefs: { baseSha: "ba5e" },
    diffStatsSummary: { additions: 3, deletions: 1, fileCount: 2 },
    discussionLocked: false,
    forceRemoveSourceBranch: false,
    named: null,
    squashOnMerge: false,
    title: " Fix the till ",
    userPermissions: {
      canApprove: true,
      canMerge: true,
      createNote: true,
      pushToSourceBranch: true,
      updateMergeRequest: true,
    },
    ...over,
  });

interface There {
  readonly issue?: Fields;
  readonly mr?: Fields;
  /** Answers in place of the usual ones, by the end of the path. */
  readonly rest?: Readonly<Record<string, Answer>>;
  readonly talk?: readonly Fields[];
}

const shop = {
  ...project,
  namespace: { kind: "group" },
  path_with_namespace: "acme/shop",
};

const answers =
  ({ issue, mr = detail(), rest = {}, talk = [] }: There) =>
  (sent: Sent): Answer => {
    if (sent.path === "/api/graphql") {
      const { query } = questionOf(sent);
      return query.includes("discussions(")
        ? data({
            project: {
              item: {
                discussions: {
                  nodes: talk,
                  pageInfo: { hasPreviousPage: true, startCursor: "older" },
                },
              },
            },
          })
        : data({ project: { issue: issue ?? null, mergeRequest: mr } });
    }
    const own = Object.entries(rest).find(([end]) => sent.path.endsWith(end));
    if (own !== undefined) {
      return own[1];
    }
    if (sent.path.endsWith("/approvals")) {
      return ok({ approved_by: [] });
    }
    if (sent.path.endsWith("/merge_requests/12")) {
      return ok({ ...mergeRequest, sha: HEAD, title: " Fix the till " });
    }
    return sent.path.endsWith("/projects/acme%2Fshop") ? ok(shop) : ok([]);
  };

const readAs = async (there: There, id = ID) => {
  const made = world(answers(there));
  const result = await made.run(call(readItem, { id }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { ...made, whole: result.success };
};
test("a single read names the rebase GitLab requires", async () => {
  const { whole } = await readAs({
    mr: detail({ detailedMergeStatus: "NEED_REBASE" }),
  });
  assert.equal(whole.item.waits_for, "behind");
});

const find = (can: readonly Action[], action: string) =>
  can.find((one) => one.action === action);

test("a merge request in one read: text, size, base, checks by name and who approves", async () => {
  const { whole } = await readAs({
    mr: detail({
      approvedBy: nodes(person("eve")),
      named: {
        id: "gid://gitlab/Ci::Pipeline/900",
        jobs: {
          count: 2,
          nodes: [
            {
              allowFailure: true,
              id: "gid://gitlab/Ci::Build/1",
              name: "lint",
              stage: { name: "test" },
              status: "FAILED",
              webPath: "/acme/shop/-/jobs/1",
            },
            {
              allowFailure: false,
              id: "gid://gitlab/Ci::Build/2",
              name: "deploy",
              stage: null,
              status: "MANUAL",
            },
          ],
        },
        ref: "fix/till",
      },
    }),
    rest: {
      "/closes_issues": ok([
        {
          iid: 7,
          state: "opened",
          title: "Slow",
          web_url: "https://gitlab.com/acme/shop/-/issues/7",
        },
      ]),
    },
  });
  assert.deepEqual(whole.body, {
    base_url: "https://gitlab.com/acme/shop/-/blob/main/",
    markup: "markdown",
    uploads_url: "https://gitlab.com/acme/shop",
    value: "Fixes it.",
  });
  assert.deepEqual(whole.item.size, { additions: 3, deletions: 1, files: 2 });
  assert.equal(whole.item.branch?.base_sha, "ba5e");
  assert.deepEqual(
    whole.checks?.map(({ name, optional, state, url }) => [
      name,
      state,
      optional,
      url,
    ]),
    [
      ["lint", "failed", true, "https://gitlab.com/acme/shop/-/jobs/1"],
      ["deploy", "waiting", undefined, undefined],
    ]
  );
  assert.deepEqual(whole.approvals?.[0]?.needed, 1);
  assert.equal(whole.approvals?.[0]?.by[0]?.id, "eve");
  assert.deepEqual(
    whole.ties?.map(({ item, relation }) => [relation, item.id]),
    [["closes", "issue:gitlab.com/acme/shop#7"]]
  );
  assert.deepEqual(whole.unread, []);
});

test("the conversation is read from its end, and says what is a thread, an event or a review", async () => {
  const { sent, whole } = await readAs({
    talk: [
      thread("a1", [note(1)]),
      thread("a2", [
        note(2, { body: "approved this merge request", system: true }),
      ]),
      thread("a3", [note(3, { body: "added 2 commits\n\n* x", system: true })]),
      thread(
        "a4",
        [
          note(4, {
            position: {
              diffRefs: { headSha: "0ld" },
              filePath: "b.ts",
              newLine: 3,
              newPath: "b.ts",
              oldLine: null,
              oldPath: "a.ts",
            },
          }),
          note(5),
        ],
        { resolvable: true }
      ),
    ],
  });
  const asked = sent.map((one) =>
    one.path === "/api/graphql" ? questionOf(one).query : ""
  );
  assert.ok(
    asked.some((query) => query.includes("last: $count, before: $from"))
  );
  assert.equal(whole.earlier, "older");
  assert.deepEqual(
    whole.talk.map(({ kind, name }) => [kind, name]),
    [
      ["comment", undefined],
      ["review", "approved"],
      ["event", "added 2 commits"],
      ["thread", undefined],
    ]
  );
  const last = whole.talk.at(-1);
  assert.deepEqual(last?.on, {
    head_sha: "0ld",
    new_line: 3,
    old_path: "a.ts",
    outdated: true,
    path: "b.ts",
  });
  assert.equal(last?.replies?.length, 1);
  const resolve = find(last?.can ?? [], "resolve");
  assert.deepEqual(resolve?.input, {
    account: "home",
    discussion_id: "a4",
    iid: 12,
    project: "acme/shop",
    resolve: true,
    thread_author: "bob",
    thread_starts_with: "Comment 4",
    title_now: " Fix the till ",
  });
});

test("a merge names what was read, and with other people in the project it waits for approval", async () => {
  const { whole } = await readAs({
    mr: detail({ forceRemoveSourceBranch: true }),
    rest: {
      "/environments": ok([
        { name: "staging", tier: "staging" },
        { name: "production", tier: "production" },
      ]),
      "/pipelines": ok([]),
    },
  });
  const merge = find(whole.can, "merge");
  assert.equal(merge?.function_id, "gitlab::mr::merge-any");
  assert.equal(merge?.asks, true);
  assert.equal(merge?.blocked?.name, "needs_approval");
  assert.match(merge?.also?.[0] ?? "", /^Can deploy to production and 1 more/u);
  assert.deepEqual(merge?.input, {
    account: "home",
    checks: "none",
    deploys_to: ["production", "staging"],
    iid: 12,
    into: "main",
    may_rebase: false,
    project: "acme/shop",
    sha: HEAD,
    title_now: " Fix the till ",
  });
  assert.deepEqual(
    merge?.choices?.map(({ id, input }) => [id, input]),
    [
      ["merge", { squash: false }],
      ["squash", { squash: true }],
    ]
  );
  const [branch] = merge?.needs ?? [];
  assert.equal(branch?.name, "Delete the branch fix/till");
  assert.equal(branch?.value, true);
  // What a page puts together is a call the function takes.
  const taken = Schema.decodeUnknownExit(mergeMr.input)({
    ...merge?.input,
    ...merge?.choices?.[0]?.input,
    remove_source_branch: true,
  });
  assert.equal(taken._tag, "Success");
  assert.equal(find(whole.can, "auto_merge"), undefined);
});

test("while something is missing it says what, and can be set to merge later", async () => {
  const { whole } = await readAs({
    mr: detail({
      availableAutoMergeStrategies: ["merge_when_checks_pass"],
      detailedMergeStatus: "CI_STILL_RUNNING",
    }),
  });
  const merge = find(whole.can, "merge");
  assert.deepEqual(merge?.blocked, {
    name: "ci_still_running",
    why: "It can't go in: its pipeline is still running.",
  });
  const later = find(whole.can, "auto_merge");
  assert.equal(later?.asks, true);
  assert.equal(later?.input.when_pipeline_succeeds, true);
});

test("a reason GraphQL has another word for is said in words too", async () => {
  const { whole } = await readAs({
    mr: detail({ detailedMergeStatus: "BLOCKED_STATUS" }),
  });
  assert.deepEqual(find(whole.can, "merge")?.blocked, {
    name: "merge_request_blocked",
    why: "It can't go in: another merge request blocks it.",
  });
});

test("somebody pushed between two looks: no merge is offered for a commit nobody read", async () => {
  const { whole } = await readAs({
    rest: {
      "/merge_requests/12": ok({ ...mergeRequest, sha: "d".repeat(40) }),
    },
  });
  const merge = find(whole.can, "merge");
  assert.match(merge?.blocked?.why ?? "", /Read it again/u);
  assert.equal(merge?.input.sha, undefined);
});

test("what this account may never do is not there, and nothing is in an archived project", async () => {
  const { whole } = await readAs({
    mr: detail({
      userPermissions: {
        canApprove: false,
        canMerge: false,
        createNote: true,
        pushToSourceBranch: false,
        updateMergeRequest: false,
      },
    }),
  });
  assert.deepEqual(
    whole.can.map(({ action }) => action),
    ["comment", "review", "watch"]
  );
  const archived = await readAs({
    rest: { "/projects/acme%2Fshop": ok({ ...shop, archived: true }) },
  });
  assert.deepEqual(archived.whole.can, []);
});

test("one that somebody else merged meanwhile says so, and offers no merge", async () => {
  const { sent, whole } = await readAs({ mr: detail({ state: "merged" }) });
  assert.equal(whole.item.state.category, "merged");
  assert.equal(whole.item.merge, undefined);
  const offered = new Set(whole.can.map(({ action }) => action));
  for (const gone of ["merge", "auto_merge", "approve", "close", "watch"]) {
    assert.ok(!offered.has(gone), gone);
  }
  // Nor is it asked how it would merge.
  assert.ok(sent.every((one) => !wentTo(one).includes("/approvals")));
});

test("nothing is offered that would write over what somebody else changed", async () => {
  const { whole } = await readAs({});
  const labels = find(whole.can, "labels");
  assert.deepEqual(
    labels?.needs?.map(({ field, removes }) => [field, removes]),
    [
      ["add_labels", undefined],
      ["remove_labels", true],
    ]
  );
  // Their functions take only the whole list of people.
  const fields = new Set(
    whole.can.flatMap(({ needs }) => (needs ?? []).map(({ field }) => field))
  );
  assert.ok(!fields.has("assignees") && !fields.has("reviewers"));
});

test("a part GitLab refuses is named, and the rest is there; 401 there signs nobody out", async () => {
  const { whole } = await readAs({
    rest: {
      "/approvals": { body: {}, status: 401 },
      "/closes_issues": { body: {}, status: 500 },
    },
  });
  assert.deepEqual(whole.unread, ["ties", "merge"]);
  assert.equal(whole.item.key, "12");
  const refused = world(() => ({ body: {}, status: 401 }));
  const result = await refused.run(call(readItem, { id: ID }));
  assert.ok(result._tag === "Failure");
  assert.match(String(result.failure), /forbidden: /u);
});

test("one that is not shown says whose eyes looked, and no other GitLab is asked", async () => {
  const there = world(
    () => data({ project: null }),
    [as("home", "gitlab.com"), as("work", "git.example.com")]
  );
  const result = await there.run(call(readItem, { id: ID }));
  assert.ok(result._tag === "Failure");
  assert.match(String(result.failure), /not_found: .*home can't see it/u);
  assert.ok(there.sent.every(({ account }) => account === "home"));
  const none = await there.run(
    call(readItem, { id: "issue:gitlab.other.com/acme/shop#1" })
  );
  assert.match(JSON.stringify(none), /not_signed_in/u);
});

test("an issue: the merge requests that close it, and what is linked", async () => {
  const { sent, whole } = await readAs(
    {
      issue: issueNode(7, {
        description: null,
        discussionLocked: true,
        userPermissions: { createNote: false, updateIssue: true },
      }),
      rest: {
        "/closed_by": ok([
          {
            draft: true,
            iid: 12,
            state: "opened",
            title: "Fix",
            web_url: "https://gitlab.com/acme/shop/-/merge_requests/12",
          },
        ]),
        "/links": ok([
          {
            iid: 8,
            link_type: "is_blocked_by",
            state: "closed",
            title: "First",
            web_url: "https://gitlab.com/acme/shop/-/issues/8",
          },
        ]),
      },
    },
    "issue:gitlab.com/acme/shop#7"
  );
  assert.deepEqual(
    whole.ties?.map(({ item, relation }) => [
      relation,
      item.label,
      item.state.category,
    ]),
    [
      ["closed_by", "!12", "draft"],
      ["blocked_by", "#8", "closed"],
    ]
  );
  assert.equal(
    find(whole.can, "comment")?.blocked?.why,
    "Its conversation is locked."
  );
  assert.equal(
    find(whole.can, "close")?.function_id,
    "gitlab::issue::close-any"
  );
  assert.ok(sent.every((one) => !wentTo(one).includes("merge_requests")));
});
