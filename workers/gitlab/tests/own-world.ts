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
  issue,
  job,
  mergeRequest,
  note,
  ok,
  pipeline,
  project,
  user,
} from "./fixtures.ts";

export const SITE = "gitlab.example.com";
export const NAMED = "/api/v4/projects/ada%2Fengine";
export const P = "/api/v4/projects/42";
export const mine = {
  ...project,
  ci_config_path: null,
  namespace: { id: 70, kind: "user", path: "ada" },
  owner: { id: user.id, name: user.name, username: user.username },
  path_with_namespace: "ada/engine",
  shared_with_groups: [],
};
export const there = {
  ...mergeRequest,
  merge_when_pipeline_succeeds: false,
  reviewers: [user],
  source_project_id: 42,
};
export const schedule = { active: true, description: "Nightly", id: 13 };
/** A pipeline as GitLab names a merge request's. */
export const ofMr = { ...pipeline, ref: "refs/merge-requests/12/head" };
export const refusal = (status: number): Answer => ({ body: {}, status });
export const somebody = { id: 8, name: "Grace", username: "grace" };

export type Answers = Readonly<Record<string, Answer>>;
export type Fields = Readonly<Record<string, Schema.Json>>;
export type Partly = Readonly<Record<string, Schema.Json | undefined>>;
/** An answer that leaves out the fields undefined here. */
export const says = (fields: Partly) => ok(given(fields));
/** A job as GraphQL has it, with whether it is started by hand and has an environment on record. */
export interface InGraph {
  readonly expandedEnvironmentName: string | null;
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly status: string;
}
export const inGraph = (
  id: number,
  name: string,
  status: string,
  more: Partial<InGraph> = {}
): InGraph => ({
  expandedEnvironmentName: null,
  id: `gid://gitlab/Ci::Build/${id}`,
  kind: "BUILD",
  name,
  status,
  ...more,
});
export const TEST = inGraph(5001, "test", "FAILED");
const gids = (numbers: readonly number[]) =>
  numbers.map((id) => ({ id: `gid://gitlab/Ci::Build/${id}` }));
/** The pipeline's jobs; those started by hand or after a delay are named by number. */
export const graph = (
  jobs: readonly InGraph[] = [TEST],
  more: {
    readonly byHand?: readonly number[];
    readonly delayed?: readonly number[];
    readonly errors?: readonly string[];
    readonly hasNextPage?: boolean;
  } = {}
) => {
  const { byHand = [], delayed = [], errors, hasNextPage = false } = more;
  const nodes = jobs.map((one) => ({ ...one }));
  const pipelineThere = {
    byHand: { nodes: gids(byHand) },
    delayed: { nodes: gids(delayed) },
    jobs: { nodes, pageInfo: { hasNextPage } },
  };
  return says({
    data: { projects: { nodes: [{ pipeline: pipelineThere }] } },
    errors: errors === undefined ? undefined : [...errors],
  });
};
/** Where `answering` has the folders in a folder of a branch: all its names, or the page after a cursor. */
export const inFolder = (path: string, on = "fix/thing", after = "") =>
  `folders of ${on} in ${path} after ${after}`;
/** These folders, as GraphQL has them; `next` begins another page. */
export const holds = (names: readonly string[], next?: string | null) =>
  ok({
    data: {
      projects: {
        nodes: [
          {
            repository: {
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
  "query ($project: ID!, $ref: String!, $path: String!, $after: String) { projects(ids: [$project]) { nodes { repository { tree(ref: $ref, path: $path) { trees(first: 100, after: $after) { nodes { name } pageInfo { endCursor hasNextPage } } } } } } }";
export const asksFolders = Schema.is(
  Schema.Struct({
    query: Schema.String,
    variables: Schema.Struct({
      after: Schema.NullOr(Schema.String),
      path: Schema.String,
      project: Schema.Literal("gid://gitlab/Project/42"),
      ref: Schema.String,
    }),
  })
);
const inWords = (query: string) => query.replaceAll(/\s+/gu, " ");

/** The query the worker sends for them, word for word but for blanks. */
const QUERY =
  'query ($project: ID!, $pipeline: CiPipelineID!) { projects(ids: [$project]) { nodes { pipeline(id: $pipeline) { jobs(retried: false, first: 100) { pageInfo { hasNextPage } nodes { id name status kind expandedEnvironmentName } } byHand: jobs(retried: false, whenExecuted: ["manual"], first: 100) { nodes { id } } delayed: jobs(retried: false, whenExecuted: ["delayed"], first: 100) { nodes { id } } } } } }';
const isQuery = Schema.is(
  Schema.Struct({
    query: Schema.String,
    variables: Schema.Struct({
      pipeline: Schema.Literal("gid://gitlab/Ci::Pipeline/900"),
      project: Schema.Literal("gid://gitlab/Project/42"),
    }),
  })
);

/**
 * The configuration at the pipeline's commit: each job with its environment, and what else it says
 * of one, written out as GitLab does.
 */
export const lint = (
  jobs: Fields = {},
  {
    keywords = {},
    valid = true,
  }: {
    readonly keywords?: Readonly<Record<string, string>>;
    readonly valid?: boolean;
  } = {}
) => {
  const all = Object.entries({ deploy: null, test: null, ...jobs });
  const written = all.map(
    ([name]) =>
      `${name}:\n  stage: test\n  script:\n  - |\n    release: none\n${keywords[name] ?? ""}`
  );
  return ok({
    jobs: all.map(([name, environment]) => ({ environment, name })),
    merged_yaml: `---\nstages:\n- test\n${written.join("")}`,
    valid,
  });
};
/** A list whose every page is full, so there may always be more. */
export const endless = (item: Schema.Json): Answer =>
  ok(Array.from({ length: 100 }, () => item));

/** What GitLab says where nothing concerns anybody else. */
export const THEIRS = {
  "/api/v4/user": ok(user),
  "/api/v4/users": ok([user]),
  [NAMED]: ok(mine),
  [P]: ok(mine),
  [`${P}/issues/3`]: ok({ ...issue, assignees: [user], author: user }),
  [`${P}/jobs/5001`]: ok(job),
  [`${P}/hooks`]: ok([]),
  [`${P}/integrations`]: ok([]),
  [`${P}/invitations`]: ok([]),
  [`${P}/members/all`]: ok([user]),
  [`${P}/remote_mirrors`]: ok([]),
  [`${P}/merge_requests/12`]: ok(there),
  [`${P}/merge_requests/12/discussions/6a9c`]: ok(discussion),
  [`${P}/pipelines/900`]: ok(ofMr),
  [`${P}/merge_requests`]: ok([there]),
  [`${P}/pipeline_schedules`]: ok([{ ...schedule, ref: "refs/heads/main" }]),
  [`${P}/ci/lint`]: lint(),
  [`${P}/variables`]: ok([]),
  "/api/graphql": graph(),
} satisfies Answers;

/** What it was not asked for as it has to be, it does not say. */
const rightly = ({ body, path, query }: Sent) => {
  if (path === "/api/graphql") {
    return isQuery(body) && inWords(body.query) === QUERY;
  }
  if (path === `${P}/ci/lint`) {
    return query?.content_ref === ofMr.sha && query.include_jobs === "true";
  }
  return path !== `${P}/merge_requests` || query?.state === "opened";
};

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
        const { after, path, ref } = sent.body.variables;
        const on = ref.replace(/^refs\/heads\//u, "");
        const key = inFolder(path, on, after ?? "");
        return said.get(key) ?? holds([]);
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
  readonly refused: { readonly reason: string; readonly status: number } | null;
  readonly writes: readonly string[];
}
export interface Open {
  readonly id: string;
  /** `refuses` is the method of the writes GitLab refuses. */
  readonly run: (
    answers?: Answers,
    other?: Fields,
    refuses?: string,
    /** The setting: the GitLabs somebody checked. */
    checked?: readonly string[]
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
    reason: Schema.String,
    status: Schema.Int,
  })
);

/** One open function, what it is called with, the write it sends and what GitLab answers it. */
export const open = <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  write: string,
  answer: Schema.Json
): Open => ({
  id: contract.id,
  run: async (answers = {}, other = {}, refuses = "none", checked = [SITE]) => {
    const worker = gitlab(answering(answers, answer, refuses), {
      gitlabsWithoutInstanceVariables: checked,
    });
    const result = await worker.run(call(contract, { ...input, ...other }));
    if (result._tag === "Failure") {
      assert.ok(isRefused(result.failure), JSON.stringify(result.failure));
    }
    return {
      as: [...new Set(worker.sent.map(({ account }) => account))],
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
export const onJob = { ...at, job_id: 5001, name: job.name, ref: job.ref };
export const onPipeline = { ...at, pipeline_id: 900, ref: ofMr.ref };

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
  { ...onMr, add_labels: ["bug"] },
  `PUT ${P}/merge_requests/12`,
  mergeRequest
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
export const retryJob = open(
  contracts.retryJob,
  onJob,
  `POST ${P}/jobs/5001/retry`,
  job
);
export const cancelJob = open(
  contracts.cancelJob,
  onJob,
  `POST ${P}/jobs/5001/cancel`,
  job
);
export const retryPipeline = open(
  contracts.retryPipeline,
  onPipeline,
  `POST ${P}/pipelines/900/retry`,
  pipeline
);
export const cancelPipeline = open(
  contracts.cancelPipeline,
  onPipeline,
  `POST ${P}/pipelines/900/cancel`,
  pipeline
);

export const all = [
  createIssue,
  editIssue,
  closeIssue,
  commentIssue,
  createMr,
  editMr,
  approveMr,
  commentMr,
  replyMr,
  commitFiles,
  createBranch,
  retryJob,
  cancelJob,
  retryPipeline,
  cancelPipeline,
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
