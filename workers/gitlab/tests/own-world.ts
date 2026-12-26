// GitLab as it is where nothing concerns anybody but the person, for the tests of the functions that
// run without asking; each open function with a call of it, and what it means that one ran or asked.
import assert from "node:assert/strict";

import { given } from "connect/service";
import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";

import * as contracts from "../src/contracts.ts";
import {
  branch,
  commit,
  discussion,
  gitlab,
  headOf,
  issue,
  mergeRequest,
  note,
  ok,
  project,
  user,
} from "./fixtures.ts";

export const NAMED = "/api/v4/projects/ada%2Fengine";
export const P = "/api/v4/projects/42";
/** The head of the merge request, as somebody read it. */
export const HEAD = headOf(1);
export const mine = {
  ...project,
  forks_count: 0,
  auto_devops_enabled: false,
  builds_access_level: "enabled",
  ci_config_path: null,
  empty_repo: false,
  merge_commit_template: null,
  namespace: { id: 70, kind: "user", path: "ada" },
  owner: { id: user.id, name: user.name, username: user.username },
  path_with_namespace: "ada/engine",
  shared_with_groups: [],
  squash_commit_template: null,
};
export const there = {
  ...mergeRequest,
  changes_count: "1",
  force_remove_source_branch: false,
  merge_when_pipeline_succeeds: false,
  reviewers: [user],
  sha: HEAD,
  source_project_id: 42,
  target_project_id: 42,
  squash_on_merge: false,
};
export const refusal = (status: number): Answer => ({ body: {}, status });
/** GitLab sends the request on to there. */
export const sentOn = (location: string, status = 302): Answer => ({
  body: null,
  headers: { location },
  status,
});
export const somebody = { id: 8, name: "Grace", username: "grace" };

export type Answers = Readonly<Record<string, Answer>>;
export type Fields = Readonly<Record<string, Schema.Json>>;
export type Partly = Readonly<Record<string, Schema.Json | undefined>>;
/** An answer that leaves out the fields undefined here. */
export const says = (fields: Partly) => ok(given(fields));
/** Where `answering` has the files at the top of a branch, a tag or a commit, which it is asked for whole. */
export const topOf = (ref: string) => `${P}/repository/tree at ${ref}`;
/** These files, as GitLab lists them. */
export const files = (...names: readonly string[]) =>
  ok(names.map((name) => ({ name })));
/** Where `answering` has the folders in a folder of a branch: all its names, or the page after a cursor. */
export const inFolder = (path: string, on = "fix/thing", after = "") =>
  `folders of ${on} in ${path} after ${after}`;
/** What GitLab's `blobs` says of a path beside it: a folder is named there too, and a submodule. */
export const MODES = {
  file: "100644",
  folder: "40000",
  submodule: "160000",
  unsaid: null,
} as const;
type Above = readonly (readonly [string, keyof typeof MODES])[];
/** These folders, as GraphQL has them; `next` begins another page, and `above` is what it lies below. */
export const holds = (
  names: readonly string[],
  next?: string | null,
  above: Above = []
) =>
  ok({
    data: {
      projects: {
        nodes: [
          {
            repository: {
              blobs: {
                nodes: above.map(([path, what]) => ({
                  mode: MODES[what],
                  path,
                })),
              },
              tree: {
                trees: {
                  nodes: names.map((name) => ({ name })),
                  pageInfo: {
                    endCursor: next ?? null,
                    hasNextPage: next !== undefined,
                  },
                },
              },
            },
          },
        ],
      },
    },
  });
const FOLDERS =
  "query ($project: ID!, $branch: String!, $path: String!, $above: [String!]!, $after: String) { projects(ids: [$project]) { nodes { repository { tree(ref: $branch, refType: HEADS, path: $path) { trees(first: 100, after: $after) { nodes { name } pageInfo { endCursor hasNextPage } } } blobs(ref: $branch, refType: HEADS, paths: $above) { nodes { path mode } } } } } }";
export const asksFolders = Schema.is(
  Schema.Struct({
    query: Schema.String,
    variables: Schema.Struct({
      above: Schema.Array(Schema.String),
      after: Schema.NullOr(Schema.String),
      branch: Schema.String,
      path: Schema.String,
      project: Schema.Literal("gid://gitlab/Project/42"),
    }),
  })
);
const inWords = (query: string) => query.replaceAll(/\s+/gu, " ");

/** A list whose every page is full, so there may always be more. */
export const endless = (item: Schema.Json): Answer =>
  ok(Array.from({ length: 100 }, () => item));

/** What GitLab says where nothing concerns anybody else. */
export const THEIRS = {
  "/api/v4/user": ok(user),
  "/api/v4/users": ok([user]),
  "/api/v4/merge_requests": ok([]),
  [NAMED]: ok(mine),
  [P]: ok(mine),
  [`${P}/issues/3`]: ok({ ...issue, assignees: [user], author: user }),
  [`${P}/hooks`]: ok([]),
  [`${P}/integrations`]: ok([]),
  [`${P}/invitations`]: ok([]),
  [`${P}/members/all`]: ok([user]),
  [`${P}/remote_mirrors`]: ok([]),
  [`${P}/merge_requests/12`]: ok(there),
  [`${P}/merge_requests/12/closes_issues`]: ok([{ ...issue, author: user }]),
  [`${P}/merge_requests/12/commits`]: ok([
    { id: HEAD, message: "Fix the thing" },
  ]),
  [`${P}/merge_requests/12/discussions/6a9c`]: ok(discussion),
  [`${P}/environments`]: ok([]),
  [`${P}/merge_requests/12/diffs`]: ok([
    { new_path: "src/a.ts", old_path: "src/a.ts" },
  ]),
  [`${P}/pipelines`]: ok([]),
  [`${P}/repository/branches`]: ok([{ name: "main" }, { name: "release/1.0" }]),
  [`${P}/deploy_keys`]: ok([]),
  [`${P}/deploy_tokens`]: ok([]),
  [`${P}/cluster_agents`]: ok([]),
  [`${P}/merge_requests`]: ok([there]),
  [`${P}/merge_requests/12/notes/1127`]: ok(note),
  [`${P}/protected_branches`]: ok([]),
} satisfies Answers;

/** What it was not asked for as it has to be, it does not say. */
const rightly = ({ path, query }: Sent) =>
  (path !== "/api/v4/merge_requests" ||
    (query?.state === "opened" && query.scope === "created_by_me")) &&
  (path !== `${P}/merge_requests` || query?.state === "opened") &&
  (path !== `${P}/deploy_tokens` || query?.active === "true") &&
  (path !== `${P}/environments` || query?.states === "available");

/** GitLab with these answers in place of its own, and `answer` to every write but the refused. */
export const answering = (
  answers: Answers,
  answer: Schema.Json,
  refuses = "none"
) => {
  const said = new Map<string, Answer>(
    Object.entries({ ...THEIRS, ...answers })
  );
  return (sent: Sent): Answer => {
    if (isLook(sent)) {
      if (asksFolders(sent.body) && inWords(sent.body.query) === FOLDERS) {
        const { above, after, branch: on, path } = sent.body.variables;
        return (
          said.get(inFolder(path, on, after ?? "")) ??
          holds(
            [],
            undefined,
            above.map((folder) => [folder, "folder"])
          )
        );
      }
      if (sent.path === `${P}/repository/tree`) {
        return said.get(topOf(sent.query?.ref ?? "")) ?? files("README.md");
      }
      return (rightly(sent) ? said.get(sent.path) : undefined) ?? refusal(404);
    }
    return sent.method === refuses ? refusal(403) : ok(answer);
  };
};
/** A request that only reads. */
export const isLook = ({ method, path }: Sent) =>
  method === "GET" || path === "/api/graphql";

export interface Ran {
  /** How many requests it sent to GitLab. */
  readonly sent: number;
  /** The accounts its requests were sent as, each once. */
  readonly as: readonly (string | undefined)[];
  /** The refusal, or null when it ran. */
  readonly refused: {
    readonly reason: string;
    readonly redirected_to?: string;
    readonly status: number;
  } | null;
  /** Whether it failed, also as it does when something is otherwise than the call says. */
  readonly failed: boolean;
  readonly writes: readonly string[];
}
export interface Open {
  readonly id: string;
  /** `refuses` is the method of the writes GitLab refuses. */
  readonly run: (
    answers?: Answers,
    other?: Fields,
    refuses?: string,
    /** In place of GitLab's own answer; undefined for that one. */
    instead?: (sent: Sent) => Answer | undefined
  ) => Promise<Ran>;
  /** Whether a call with these as they are fails, and how many requests it sent. */
  readonly wrong: (
    other: Fields
  ) => Promise<{ readonly failed: boolean; readonly sent: number }>;
  readonly write: string;
}

export const isRefused = Schema.is(
  Schema.Struct({
    _tag: Schema.Literal("ServiceRefused"),
    redirected_to: Schema.optionalKey(Schema.String),
    reason: Schema.String,
    status: Schema.Int,
  })
);

const itsOwn = (): Answer | undefined => undefined;

/** One open function, what it is called with, the write it sends and what GitLab answers it. */
export const open = <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  write: string,
  answer: Schema.Json,
  /** What else GitLab has there, and what once it was asked to change something. */
  {
    after = {},
    has = {},
  }: { readonly after?: Answers; readonly has?: Answers } = {}
): Open => ({
  id: contract.id,
  run: async (answers = {}, other = {}, refuses = "none", instead = itsOwn) => {
    const first = answering({ ...has, ...answers }, answer, refuses);
    const then = answering({ ...has, ...answers, ...after }, answer, refuses);
    let isChanged = false;
    const worker = gitlab((sent) => {
      const said = instead(sent) ?? (isChanged ? then : first)(sent);
      isChanged ||= !isLook(sent);
      return said;
    });
    const result = await worker.run(call(contract, { ...input, ...other }));
    if (result._tag === "Failure") {
      assert.ok(
        isRefused(result.failure) ||
          result.failure instanceof contracts.NotWhatWasApproved,
        JSON.stringify(result.failure)
      );
    }
    return {
      as: [...new Set(worker.sent.map(({ account }) => account))],
      failed: result._tag === "Failure",
      sent: worker.sent.length,
      refused:
        result._tag === "Failure" && isRefused(result.failure)
          ? result.failure
          : null,
      writes: worker.sent
        .filter((sent) => !isLook(sent))
        .map(({ method, path }) => `${method} ${path}`),
    };
  },
  write,
  wrong: async (other) => {
    const worker = gitlab(ok(answer));
    // As it arrives from an agent: the contract's own input would drop a field before it is sent.
    const asked = Schema.decodeUnknownSync(
      Schema.Record(Schema.String, Schema.Json)
    )(input);
    const raw = defineFunction({
      description: contract.description,
      error: contract.error,
      id: contract.id,
      input: Schema.Record(Schema.String, Schema.Json),
      output: contract.output,
      readOnly: true,
    });
    const result = await worker.run(call(raw, { ...asked, ...other }));
    return { failed: result._tag === "Failure", sent: worker.sent.length };
  },
});

export const at = { project: "ada/engine" };
export const onIssue = { ...at, iid: 3, title_now: issue.title };
export const onMr = { ...at, iid: 12, title_now: mergeRequest.title };

export const createIssue = open(
  contracts.createIssue,
  { ...at, assignees: ["ada"], description: "It stops.", title: "Broken" },
  `POST ${P}/issues`,
  issue
);
export const editIssue = open(
  contracts.editIssue,
  { ...onIssue, title: "Still broken" },
  `PUT ${P}/issues/3`,
  issue
);
export const closeIssue = open(
  contracts.closeIssue,
  onIssue,
  `PUT ${P}/issues/3`,
  {
    ...issue,
    ...note,
  }
);
export const commentIssue = open(
  contracts.commentIssue,
  { ...onIssue, body: "Seen." },
  `POST ${P}/issues/3/notes`,
  note
);
export const createMr = open(
  contracts.createMr,
  {
    ...at,
    description: "Closes #4",
    reviewers: ["Ada"],
    source_branch: "fix/thing",
    title: "Fix",
  },
  `POST ${P}/merge_requests`,
  mergeRequest
);
export const editMr = open(
  contracts.editMr,
  { ...onMr, add_labels: ["later"] },
  `PUT ${P}/merge_requests/12`,
  mergeRequest
);
export const mergeMr = open(
  contracts.mergeMr,
  {
    ...onMr,
    checks: "none",
    deploys_to: [],
    into: "main",
    remove_source_branch: false,
    sha: HEAD,
  },
  `PUT ${P}/merge_requests/12/merge`,
  { ...there, state: "merged" }
);
export const approveMr = open(
  contracts.approveMr,
  onMr,
  `POST ${P}/merge_requests/12/approve`,
  {}
);
export const commentMr = open(
  contracts.commentMr,
  { ...onMr, body: "Seen." },
  `POST ${P}/merge_requests/12/discussions`,
  discussion
);
export const replyMr = open(
  contracts.replyMr,
  {
    ...onMr,
    body: "Done.",
    discussion_id: "6a9c",
    thread_author: "ada",
    thread_starts_with: "Why this?",
  },
  `POST ${P}/merge_requests/12/discussions/6a9c/notes`,
  note
);
export const commitFiles = open(
  contracts.commitFiles,
  {
    ...at,
    actions: [
      { action: "update" as const, content: "x", file_path: "src/a.ts" },
    ],
    branch: "fix/thing",
    message: "Fix the thing",
  },
  `POST ${P}/repository/commits`,
  commit
);
export const createBranch = open(
  contracts.createBranch,
  { ...at, name: "fix/thing", ref: "main" },
  `POST ${P}/repository/branches`,
  branch
);
/** A change of a comment on the merge request, which the account wrote. */
export const editComment = open(
  contracts.editComment,
  {
    ...onMr,
    body: "Looks good now",
    comment_id: 1127,
    kind: "merge_request" as const,
    was: note.body,
  },
  `PUT ${P}/merge_requests/12/notes/1127`,
  note
);
/** An approval alone, which writes once: the comments of a review are in review.test.ts. */
export const reviewMr = open(
  contracts.reviewMr,
  { ...onMr, approve: true, sha: HEAD },
  `POST ${P}/merge_requests/12/approve`,
  {}
);
export const stopAutoMerge = open(
  contracts.stopAutoMerge,
  onMr,
  `POST ${P}/merge_requests/12/cancel_merge_when_pipeline_succeeds`,
  { status: "success" },
  // Set to merge by itself, or there is nothing to stop.
  {
    has: {
      [`${P}/merge_requests/12`]: ok({
        ...there,
        merge_when_pipeline_succeeds: true,
      }),
    },
  }
);
export const rebaseMr = open(
  contracts.rebaseMr,
  { ...onMr, sha: HEAD },
  `PUT ${P}/merge_requests/12/rebase`,
  { rebase_in_progress: true },
  { after: { [`${P}/merge_requests/12`]: ok({ ...there, sha: headOf(3) }) } }
);
/** A change of a comment on an issue. */
export const editIssueComment = open(
  contracts.editComment,
  {
    ...onIssue,
    body: "Looks good now",
    comment_id: 1127,
    kind: "issue" as const,
    was: note.body,
  },
  `PUT ${P}/issues/3/notes/1127`,
  note,
  { has: { [`${P}/issues/3/notes/1127`]: ok(note) } }
);
export const archiveProject = open(
  contracts.archiveProject,
  at,
  `POST ${P}/archive`,
  { archived: true }
);
export const editProject = open(
  contracts.editProject,
  { ...at, name: "Engine 2027", name_now: "engine" },
  `PUT ${P}`,
  project
);
export const protectBranch = open(
  contracts.protectBranch,
  {
    ...at,
    allow_force_push: false,
    covers_default: false,
    merge: "developers",
    name: "release/*",
    other_rules: [],
    push: "nobody",
  },
  `POST ${P}/protected_branches`,
  {
    allow_force_push: false,
    merge_access_levels: [
      {
        access_level: 30,
        access_level_description: "Developers + Maintainers",
      },
    ],
    name: "release/*",
    push_access_levels: [
      { access_level: 0, access_level_description: "No one" },
    ],
  }
);
export const all = [
  protectBranch,
  archiveProject,
  editProject,
  createIssue,
  editIssue,
  closeIssue,
  commentIssue,
  createMr,
  editMr,
  mergeMr,
  approveMr,
  commentMr,
  replyMr,
  reviewMr,
  rebaseMr,
  stopAutoMerge,
  editComment,
  commitFiles,
  createBranch,
];

/** It wrote nothing, and said which function asks. */
export const asksInstead = async (
  one: Open,
  ...told: Parameters<Open["run"]>
) => {
  const { refused, writes } = await one.run(...told);
  assert.deepEqual(writes, [], one.id);
  assert.equal(refused?.status, 403, one.id);
  assert.ok(
    refused.reason.includes(`use ${one.id}-any with the same input`),
    refused.reason
  );
};
export const runs = async (one: Open, ...told: Parameters<Open["run"]>) => {
  const { refused, writes } = await one.run(...told);
  assert.deepEqual([refused, writes], [null, [one.write]], one.id);
};
