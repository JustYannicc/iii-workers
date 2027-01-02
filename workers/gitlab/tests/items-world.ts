// A GitLab for the items' tests: it answers GraphQL by what a test gives for each account, and can be
// too old for a field, find a question too costly, refuse or say how much of its limit is left.
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Effect, Schema } from "effect";
import type { Context } from "effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished } from "vitest";

import { accountAt, gitlabWith, ok } from "./fixtures.ts";

export type Fields = Readonly<Record<string, Schema.Json>>;

export const person = (username: string) => ({
  avatarUrl: `https://gitlab.com/${username}.png`,
  name: username.toUpperCase(),
  username,
});
export const nodes = (...all: readonly Schema.Json[]) => ({ nodes: all });

export const mrNode = (iid: number, over: Fields = {}) => ({
  approvalsLeft: 0,
  approved: true,
  assignees: nodes(),
  author: person("ada"),
  autoMergeEnabled: false,
  conflicts: false,
  createdAt: "2026-12-01T10:00:00Z",
  detailedMergeStatus: "MERGEABLE",
  diffHeadSha: "c0ffee",
  draft: false,
  headPipeline: null,
  id: `gid://gitlab/MergeRequest/${1000 + iid}`,
  iid: String(iid),
  labels: nodes({ color: "#ff0000", title: "bug" }),
  milestone: null,
  project: {
    archived: false,
    fullPath: "acme/shop",
    id: "gid://gitlab/Project/42",
    visibility: "private",
  },
  reviewers: nodes(),
  sourceBranch: "fix/till",
  sourceProject: { fullPath: "acme/shop" },
  state: "opened",
  targetBranch: "main",
  title: `Fix the till ${iid}`,
  updatedAt: "2026-12-02T10:00:00Z",
  userNotesCount: 2,
  webUrl: `https://gitlab.com/acme/shop/-/merge_requests/${iid}`,
  ...over,
});

export const issueNode = (iid: number, over: Fields = {}) => ({
  assignees: nodes(),
  author: person("ada"),
  confidential: false,
  createdAt: "2026-12-01T10:00:00Z",
  dueDate: null,
  id: `gid://gitlab/Issue/${2000 + iid}`,
  iid: String(iid),
  labels: nodes(),
  milestone: null,
  state: "opened",
  title: `The till is slow ${iid}`,
  updatedAt: "2026-12-02T10:00:00Z",
  userNotesCount: 0,
  webUrl: `https://gitlab.com/acme/shop/-/issues/${iid}`,
  ...over,
});

export const list = (all: readonly Fields[], hasNextPage = false) => ({
  nodes: all,
  pageInfo: { hasNextPage },
});
export const data = (
  value: Fields,
  headers?: Record<string, string>
): Answer => ({
  ...ok({ data: value }),
  ...(headers !== undefined && { headers }),
});
export const refusal = (...messages: string[]) =>
  ok({ errors: messages.map((message) => ({ message })) });

const Body = Schema.Struct({
  query: Schema.String,
  variables: Schema.Record(Schema.String, Schema.Json),
});
/** The question of one request. */
export const questionOf = (sent: Sent | undefined) =>
  Schema.decodeUnknownSync(Body)(sent?.body);

/** The projects a question is about. */
export const pathsOf = (sent: Sent) =>
  Schema.decodeUnknownSync(Schema.Array(Schema.String))(
    questionOf(sent).variables.paths
  );

/** An account of connect's called as the person is at that GitLab. */
export const as = (
  account: string,
  site: string,
  status: "connected" | "needs_sign_in" = "connected"
) => ({
  ...accountAt(account, site, status),
  identity: { id: "7", name: "ada" },
});

/**
 * The worker with these accounts, one for the whole test: what it keeps of its reads is kept from one call
 * to the next, where connect's stand-in alone makes a new worker for each.
 */
export const world = (
  answer: (sent: Sent) => Answer | ConnectFailure,
  accounts = [as("home", "gitlab.com")],
  options: Parameters<typeof gitlabWith>[2] = {}
) => {
  const { run: runOnce, sent } = gitlabWith(answer, accounts, options);
  const there = Promise.withResolvers<Context.Context<IIIWorker>>();
  const over = Promise.withResolvers<null>();
  const living = runOnce(
    Effect.gen(function* stay() {
      there.resolve(yield* Effect.context<IIIWorker>());
      yield* Effect.promise(async () => await over.promise);
    })
  );
  onTestFinished(async () => {
    over.resolve(null);
    await living;
  });
  return {
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provideContext(await there.promise))
      ),
    sent,
  };
};
