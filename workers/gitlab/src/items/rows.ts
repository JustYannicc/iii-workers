/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// One merge request or issue as a row, from GraphQL. Only its number, title, state, times and project
// have to be there: a row without one of the others is a row without it, never a page that fails.
import { given } from "connect/service";
import { Option, Schema } from "effect";
import type { Who } from "item-pages";
import { waitsFor } from "item-pages/format";
import type {
  Checks,
  Item,
  Kind,
  Merge,
  Person,
  Review,
} from "item-pages/format";
import { titleLine } from "linked-items";

import { OF_RESULT } from "../checks.ts";
import { maybe } from "../contracts.ts";
import { categoryOf, checksOf, Jobs, nodesOf } from "../linked.ts";
import { ifReadable, UtcTime } from "../service-time.ts";
import { idOf, labelOf } from "./address.ts";
import type { Part } from "./graph.ts";

const PEOPLE = 10;
const LABELS = 20;
const JOBS = 100;

const Named = Schema.Struct({
  avatarUrl: maybe(Schema.String),
  name: Schema.String,
  username: Schema.String,
});
export const PERSON = "username name avatarUrl";
const listOf = <S extends Schema.Top>(item: S) =>
  ifReadable(
    Schema.NullOr(
      Schema.Struct({ nodes: maybe(Schema.Array(Schema.NullOr(item))) })
    )
  );
const text = ifReadable(Schema.NullOr(Schema.String));
const whole = ifReadable(Schema.NullOr(Schema.Int));
const flag = ifReadable(Schema.NullOr(Schema.Boolean));

const Project = Schema.Struct({
  archived: flag,
  fullPath: Schema.String,
  id: text,
  visibility: text,
});
const common = {
  assignees: listOf(Named),
  author: ifReadable(Schema.NullOr(Named)),
  createdAt: UtcTime,
  id: text,
  iid: Schema.String,
  labels: listOf(
    Schema.Struct({ color: maybe(Schema.String), title: Schema.String })
  ),
  milestone: ifReadable(Schema.NullOr(Schema.Struct({ title: Schema.String }))),
  state: Schema.String,
  title: Schema.String,
  updatedAt: UtcTime,
  userNotesCount: whole,
  webUrl: Schema.String,
};
export const MrNode = Schema.Struct({
  ...common,
  anyApproval: listOf(Schema.Struct({ username: Schema.String })),
  approvalsLeft: whole,
  approved: flag,
  autoMergeEnabled: flag,
  conflicts: flag,
  detailedMergeStatus: text,
  diffHeadSha: text,
  draft: flag,
  headPipeline: ifReadable(
    Schema.NullOr(
      Schema.Struct({ jobs: maybe(Jobs), ref: text, sha: text, status: text })
    )
  ),
  project: Project,
  reviewers: listOf(
    Schema.Struct({
      ...Named.fields,
      mergeRequestInteraction: ifReadable(
        Schema.NullOr(Schema.Struct({ reviewState: text }))
      ),
    })
  ),
  sourceBranch: text,
  sourceProject: ifReadable(
    Schema.NullOr(Schema.Struct({ fullPath: Schema.String }))
  ),
  targetBranch: text,
});
export type MrNode = typeof MrNode.Type;
export const IssueNode = Schema.Struct({
  ...common,
  confidential: flag,
  dueDate: text,
});
export type IssueNode = typeof IssueNode.Type;

const COMMON = `id iid title state webUrl createdAt updatedAt userNotesCount
  author { ${PERSON} } assignees(first: ${PEOPLE}) { nodes { ${PERSON} } }
  labels(first: ${LABELS}) { nodes { title color } } milestone { title }`;

const APPROVALS: Part = { text: "approvalsLeft", uses: ["approvalsLeft"] };
/** One is enough to know that somebody approved it, asked for a review or not. */
const ANY_APPROVAL: Part = {
  text: "anyApproval: approvedBy(first: 1) { nodes { username } }",
  uses: ["approvedBy"],
};
const APPROVED: Part = { text: "approved", uses: ["approved"] };
export const STATUS: Part = {
  text: "detailedMergeStatus",
  uses: ["detailedMergeStatus"],
};
const AUTO: Part = { text: "autoMergeEnabled", uses: ["autoMergeEnabled"] };
const REVIEWED: Part = {
  text: "mergeRequestInteraction { reviewState }",
  uses: ["mergeRequestInteraction", "reviewState"],
};
const PIPELINE: Part = {
  text: `headPipeline { sha ref status jobs(retried: false, first: ${JOBS}) { count nodes { status allowFailure } } }`,
  uses: ["retried", "allowFailure"],
};

/** The fields of a merge request's row; without its jobs where all of it costs too much. */
export const mrFields = (
  part: (one: Part) => string,
  withJobs: boolean
) => `${COMMON} draft conflicts diffHeadSha sourceBranch targetBranch
  project { id fullPath visibility archived } sourceProject { fullPath }
  ${part(APPROVED)} ${part(ANY_APPROVAL)} ${part(APPROVALS)} ${part(STATUS)} ${part(AUTO)}
  reviewers(first: ${PEOPLE}) { nodes { ${PERSON} ${part(REVIEWED)} } }
  ${withJobs ? part(PIPELINE) : ""}`;
export const ISSUE_FIELDS = `${COMMON} confidential dueDate`;

/** A picture by its whole address. Without a host a page would look for it on its own. */
export const pictureAt = (url: string | null | undefined) =>
  /^https?:\/\//u.test(url ?? "") ? (url ?? undefined) : undefined;

export const personOf = ({
  avatarUrl,
  name,
  username,
}: typeof Named.Type): Person => {
  const avatar_url = pictureAt(avatarUrl);
  return avatar_url === undefined
    ? { id: username, name }
    : { avatar_url, id: username, name };
};

/**
 * Whether a pipeline is the head's: after a push GitLab can name the one before. One of the result runs on
 * a commit GitLab makes, never on the head itself.
 */
export const isOfHead = (
  pipeline:
    | {
        readonly ref?: string | null | undefined;
        readonly sha?: string | null | undefined;
      }
    | null
    | undefined,
  { diffHeadSha }: MrNode
) =>
  (pipeline?.sha ?? undefined) === undefined ||
  pipeline?.sha === diffHeadSha ||
  OF_RESULT.test(pipeline?.ref ?? "");

/** The counts of the newest pipeline's jobs, and how many of them wait for a person. */
const checksIn = (mr: MrNode): Checks | undefined => {
  const { headPipeline } = mr;
  const checks = isOfHead(headPipeline, mr)
    ? checksOf(headPipeline?.jobs)
    : undefined;
  const waiting = (headPipeline?.jobs?.nodes ?? []).filter(
    (job) => job?.status === "MANUAL"
  ).length;
  return checks === undefined || waiting === 0
    ? checks
    : { ...checks, waiting };
};

const branchFrom = Schema.decodeUnknownOption(
  Schema.Struct({
    base: Schema.NonEmptyString,
    head: Schema.NonEmptyString,
    head_sha: Schema.NonEmptyString,
  })
);

/** Asked for a review, and not done with it. */
const OPEN_REVIEWS = new Set(["REVIEW_STARTED", "UNAPPROVED", "UNREVIEWED"]);

const reviewIn = (mr: MrNode, me: string): Review => {
  const reviewers = nodesOf(mr.reviewers);
  const states = new Set(
    reviewers.map(
      ({ mergeRequestInteraction }) => mergeRequestInteraction?.reviewState
    )
  );
  const mine = reviewers.find(({ username }) => username === me);
  const own = mine?.mergeRequestInteraction?.reviewState;
  const left = mr.approvalsLeft ?? undefined;
  const wants_me =
    mine === undefined || own === undefined || own === null
      ? mine !== undefined
      : OPEN_REVIEWS.has(own);
  const standing = (): Review["state"] => {
    if (states.has("REQUESTED_CHANGES")) {
      return "changes_requested";
    }
    // GitLab calls one approved, too, that needs nobody's approval and has none.
    const isApproved =
      states.has("APPROVED") || nodesOf(mr.anyApproval).length > 0;
    if (isApproved && mr.approved !== false && (left ?? 0) === 0) {
      return "approved";
    }
    return reviewers.length > 0 || (left ?? 0) > 0 ? "waiting" : "none";
  };
  return {
    state: standing(),
    ...(left !== undefined && { left }),
    ...(wants_me && { wants_me }),
  };
};

// https://docs.gitlab.com/api/graphql/reference/enums/#detailedmergestatus
const UNSETTLED = new Set(["CHECKING", "NOT_OPEN", "PREPARING", "UNCHECKED"]);
/** Machines are at it, and nobody has to do anything. */
const WAITS = new Set([
  "APPROVALS_SYNCING",
  "CI_STILL_RUNNING",
  "EXTERNAL_STATUS_CHECKS",
  "SECURITY_POLICY_PIPELINE_CHECK",
]);
const GOES_ON = new Set([
  "CREATED",
  "PENDING",
  "PREPARING",
  "RUNNING",
  "SCHEDULED",
  "WAITING_FOR_CALLBACK",
  "WAITING_FOR_RESOURCE",
]);

export const mergeState = (
  mr: Pick<MrNode, "conflicts" | "detailedMergeStatus" | "headPipeline">
): Merge["state"] => {
  const status = mr.detailedMergeStatus;
  // GitLab says no conflict while it has not looked, and draft for a draft that has one.
  if (status !== undefined && status !== null && UNSETTLED.has(status)) {
    return "unknown";
  }
  if (status === "CONFLICT" || mr.conflicts === true) {
    return "conflict";
  }
  if (status === undefined || status === null) {
    return "unknown";
  }
  if (status === "MERGEABLE") {
    return "ready";
  }
  return WAITS.has(status) ||
    (status === "CI_MUST_PASS" && GOES_ON.has(mr.headPipeline?.status ?? ""))
    ? "waiting"
    : "blocked";
};

/** What REST, and so every other function here, calls by another name. */
const IN_REST = new Map([
  ["BLOCKED_STATUS", "merge_request_blocked"],
  ["EXTERNAL_STATUS_CHECKS", "status_checks_must_pass"],
  ["JIRA_ASSOCIATION", "jira_association_missing"],
  ["SECURITY_POLICIES_VIOLATIONS", "security_policy_violations"],
  ["TITLE_NOT_MATCHING", "title_regex"],
]);
const wordOf = (status: string | undefined) =>
  IN_REST.get(status ?? "") ?? status?.toLowerCase();

const mergeIn = (mr: MrNode): Merge => ({
  ...given({ name: wordOf(mr.detailedMergeStatus ?? undefined) }),
  ...(mr.autoMergeEnabled === true && { auto: {} }),
  state: mergeState(mr),
});

const fieldsIn = (
  node: { readonly dueDate?: string | null | undefined } & Pick<
    IssueNode,
    "milestone"
  >
) => {
  const all = [
    { name: "Milestone", value: node.milestone?.title },
    { name: "Due", value: node.dueDate?.slice(0, 10) },
  ].flatMap(({ name, value }) =>
    value === undefined ? [] : [{ name, value }]
  );
  return all.length === 0 ? undefined : all;
};

/** What a row of either kind has. */
const rowOf = (
  who: Who,
  kind: Kind,
  scope: string,
  node: IssueNode | MrNode
) => {
  const { author, iid, labels } = node;
  return {
    ...given({
      author: author ? personOf(author) : undefined,
      comments: node.userNotesCount ?? undefined,
      fields: fieldsIn(node),
      ref: node.id ?? undefined,
    }),
    account: who.account,
    assignees: nodesOf(node.assignees).map(personOf),
    created_at: node.createdAt,
    host: who.host,
    id: idOf({ host: who.host, iid: Number(iid), kind, scope }),
    key: iid,
    kind,
    label: labelOf(kind, iid),
    labels: nodesOf(labels).map(({ color, title }) =>
      color === undefined || color === null
        ? { name: title }
        : { color, name: title }
    ),
    provider: "gitlab" as const,
    scope,
    title: titleLine(node.title),
    updated_at: node.updatedAt,
    url: node.webUrl,
  };
};

/** Missing where GitLab does not say all of it, as when the branch it came from is gone. */
const branchIn = (mr: MrNode): Item["branch"] => {
  const { diffHeadSha: head_sha, sourceBranch: head, targetBranch: base } = mr;
  const known = Option.getOrUndefined(branchFrom({ base, head, head_sha }));
  const from = mr.sourceProject?.fullPath;
  return known === undefined ||
    from === undefined ||
    from === mr.project.fullPath
    ? known
    : { ...known, fork: true };
};

export const mrRow = (who: Who, mr: MrNode): Item => {
  const { fullPath: scope, visibility } = mr.project;
  const category = categoryOf(mr.state, mr.draft === true);
  const isOpen = category === "open" || category === "draft";
  const row = {
    ...rowOf(who, "pull_request", scope, mr),
    ...given({
      branch: branchIn(mr),
      checks: checksIn(mr),
      private:
        visibility === undefined || visibility === null
          ? undefined
          : visibility !== "public",
    }),
    ...(isOpen && { merge: mergeIn(mr) }),
    review: reviewIn(mr, who.me),
    state: { category, ...(mr.state === "locked" && { name: "Merging" }) },
  };
  return {
    ...row,
    waits_for: waitsFor(row, row.merge?.name === "need_rebase"),
  };
};

/** The project of an issue, which GraphQL names only in its address. */
const SCOPE =
  /^https?:\/\/[^/]+\/(?<scope>.+?)\/-\/(?:issues|work_items)\/\d+/u;

/** The project's path as an issue's address has it; undefined for one of a group. */
const scopeOf = ({ webUrl }: IssueNode) => {
  const scope = SCOPE.exec(webUrl)?.groups?.scope;
  return scope?.startsWith("groups/") === true ? undefined : scope;
};

export const issueRow = (who: Who, issue: IssueNode, scope: string): Item => ({
  ...rowOf(who, "issue", scope, issue),
  ...(issue.confidential === true && { private: true }),
  state: { category: categoryOf(issue.state, false) },
  waits_for: null,
});
/** Undefined for one whose address names no project. */
export const listedIssue = (who: Who, issue: IssueNode): Item | undefined => {
  const scope = scopeOf(issue);
  return scope === undefined ? undefined : issueRow(who, issue, scope);
};
