/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Everything about one item but its conversation, in one GraphQL query.
import { UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";

import { maybe } from "../contracts.ts";
import { ItemsFailed } from "../contracts/items-format.ts";
import { ifReadable } from "../service-time.ts";
import { labelOf } from "./address.ts";
import type { Address } from "./address.ts";
import { graph } from "./graph.ts";
import type { Part, Refusal } from "./graph.ts";
import type { Who } from "./problems.ts";
import { ISSUE_FIELDS, IssueNode, mrFields, MrNode, PERSON } from "./rows.ts";

const JOBS = 100;

const Named = MrNode.fields.author;
const People = ifReadable(
  Schema.NullOr(
    Schema.Struct({ nodes: maybe(Schema.Array(Schema.NullOr(Named))) })
  )
);
const can = ifReadable(Schema.NullOr(Schema.Boolean));
const Milestone = ifReadable(
  Schema.NullOr(Schema.Struct({ id: Schema.String, title: Schema.String }))
);

export const Job = Schema.Struct({
  allowFailure: maybe(Schema.Boolean),
  id: Schema.String,
  name: Schema.String,
  stage: maybe(Schema.Struct({ name: maybe(Schema.String) })),
  status: Schema.String,
  webPath: maybe(Schema.String),
});
export type Job = typeof Job.Type;

const MrDetail = Schema.Struct({
  ...MrNode.fields,
  approvalState: ifReadable(
    Schema.NullOr(
      Schema.Struct({
        rules: maybe(
          Schema.Array(
            Schema.Struct({
              approvalsRequired: maybe(Schema.Int),
              approvedBy: People,
              name: maybe(Schema.String),
            })
          )
        ),
      })
    )
  ),
  approvalsRequired: ifReadable(Schema.NullOr(Schema.Int)),
  approvedBy: People,
  availableAutoMergeStrategies: ifReadable(
    Schema.NullOr(Schema.Array(Schema.String))
  ),
  description: maybe(Schema.String),
  diffRefs: ifReadable(
    Schema.NullOr(Schema.Struct({ baseSha: maybe(Schema.String) }))
  ),
  diffStatsSummary: ifReadable(
    Schema.NullOr(
      Schema.Struct({
        additions: Schema.Int,
        deletions: Schema.Int,
        fileCount: Schema.Int,
      })
    )
  ),
  discussionLocked: can,
  divergedFromTargetBranch: can,
  forceRemoveSourceBranch: can,
  milestone: Milestone,
  named: ifReadable(
    Schema.NullOr(
      Schema.Struct({
        id: Schema.String,
        jobs: maybe(
          Schema.Struct({
            count: Schema.Int,
            nodes: maybe(Schema.Array(Schema.NullOr(Job))),
          })
        ),
        ref: maybe(Schema.String),
        sha: maybe(Schema.String),
      })
    )
  ),
  rebaseInProgress: can,
  squashOnMerge: can,
  userPermissions: ifReadable(
    Schema.NullOr(
      Schema.Struct({
        canApprove: can,
        canMerge: can,
        createNote: can,
        pushToSourceBranch: can,
        updateMergeRequest: can,
      })
    )
  ),
});
export type MrDetail = typeof MrDetail.Type;

const IssueDetail = Schema.Struct({
  ...IssueNode.fields,
  description: maybe(Schema.String),
  discussionLocked: can,
  milestone: Milestone,
  userPermissions: ifReadable(
    Schema.NullOr(Schema.Struct({ createNote: can, updateIssue: can }))
  ),
});
export type IssueDetail = typeof IssueDetail.Type;

const part = (text: string, ...uses: string[]): Part => ({ text, uses });
const RULES = part(
  `approvalState { rules { name approvalsRequired approvedBy { nodes { ${PERSON} } } } }`,
  "approvalState",
  "rules"
);
const REQUIRED = part("approvalsRequired", "approvalsRequired");
const LATER = part(
  "availableAutoMergeStrategies",
  "availableAutoMergeStrategies"
);
const SIZE = part(
  "diffStatsSummary { additions deletions fileCount }",
  "diffStatsSummary"
);
const SQUASHES = part("squashOnMerge", "squashOnMerge");
const DELETES = part("forceRemoveSourceBranch", "forceRemoveSourceBranch");
const BEHIND = part("divergedFromTargetBranch", "divergedFromTargetBranch");
const REBASING = part("rebaseInProgress", "rebaseInProgress");
const NAMED = part(
  `named: headPipeline { id ref sha jobs(retried: false, first: ${JOBS}) { count nodes { id name status allowFailure webPath stage { name } } } }`,
  "retried",
  "allowFailure",
  "webPath"
);
/** Newer than the rest of what an account may do. */
const MAY_MERGE = part("canMerge", "canMerge");
const MAY_APPROVE = part("canApprove", "canApprove");

/** What an item is still worth reading without. */
const HEAVY = [NAMED, RULES];
const mrQuery = (isWhole: boolean) => (text: (one: Part) => string) =>
  `query($path: ID!, $iid: String!) { project(fullPath: $path) { mergeRequest(iid: $iid) {
  ${mrFields(text, isWhole)} description discussionLocked milestone { id title } diffRefs { baseSha }
  approvedBy { nodes { ${PERSON} } }
  ${[...(isWhole ? HEAVY : []), REQUIRED, LATER, SIZE, SQUASHES, DELETES, BEHIND, REBASING].map(text).join(" ")}
  userPermissions { createNote updateMergeRequest pushToSourceBranch ${text(MAY_MERGE)} ${text(MAY_APPROVE)} }
} } }`;
const ISSUE_QUERY = `query($path: ID!, $iid: String!) { project(fullPath: $path) { issue(iid: $iid) {
  ${ISSUE_FIELDS} description discussionLocked milestone { id title } userPermissions { createNote updateIssue }
} } }`;

const notShown = ({ account, source }: Who, { iid, kind, scope }: Address) =>
  new ItemsFailed({
    account,
    code: "not_found",
    place: scope,
    said: `Not found, or the account ${account} can't see it: ${scope}${labelOf(kind, iid)}.`,
    source,
  });

/** Which part a field belongs to that GitLab failed on, by the name `unread` has for it. */
const PARTS = new Map([
  ["anyApproval", "approvals"],
  ["approvalState", "approvals"],
  ["approvalsRequired", "approvals"],
  ["approvedBy", "approvals"],
  ["headPipeline", "checks"],
  ["labels", "labels"],
  ["named", "checks"],
  ["reviewers", "reviewers"],
]);
/** Where a field of the item itself stands in the path of a failure, behind `project` and the item. */
const FIELD = 2;
/**
 * What GitLab failed on within its answer: missing there, it reads as if there were none. A field that is
 * no part of its own by GitLab's name for it, and `item` where GitLab does not say which.
 */
const lostIn = (errors: readonly Refusal[]) => [
  ...new Set(
    errors.flatMap(({ path }) => {
      const parts = (path ?? []).flatMap(
        (step) => PARTS.get(String(step)) ?? []
      );
      return parts.length > 0 ? parts : [String(path?.[FIELD] ?? "item")];
    })
  ),
];
const failed = new UnexpectedAnswer({
  reason: "GitLab failed on the item itself",
  service: "GitLab",
});
/** The item of an answer. Missing beside a failure it may be there all the same. */
const itemIn = <A>(
  who: Who,
  address: Address,
  found: A | null | undefined,
  errors: readonly Refusal[]
) => {
  if (found !== undefined && found !== null) {
    return Effect.succeed({ detail: found, lost: lostIn(errors) });
  }
  return Effect.fail(errors.length > 0 ? failed : notShown(who, address));
};

const askMr = (who: Who, address: Address, isWhole: boolean) =>
  graph(
    who,
    mrQuery(isWhole),
    { iid: String(address.iid), path: address.scope },
    Schema.Struct({
      project: maybe(Schema.Struct({ mergeRequest: maybe(MrDetail) })),
    })
  ).pipe(
    Effect.flatMap(({ data, errors }) =>
      itemIn(who, address, data.project?.mergeRequest, errors)
    ),
    Effect.map(({ detail, lost }) => ({
      lost: [...lost, ...(isWhole ? [] : ["checks", "approvals"])],
      mr: detail,
    }))
  );

/**
 * The merge request as `who` sees it, without its jobs and approval rules where GitLab finds all of it too
 * costly. GitLab answers nothing for one it does not show.
 */
export const mrDetail = (who: Who, address: Address) =>
  askMr(who, address, true).pipe(
    Effect.catchTag("TooMuch", () => askMr(who, address, false))
  );

export const issueDetail = (who: Who, address: Address) =>
  graph(
    who,
    () => ISSUE_QUERY,
    { iid: String(address.iid), path: address.scope },
    Schema.Struct({
      project: maybe(Schema.Struct({ issue: maybe(IssueDetail) })),
    })
  ).pipe(
    Effect.flatMap(({ data, errors }) =>
      itemIn(who, address, data.project?.issue, errors)
    ),
    Effect.map(({ detail, lost }) => ({ issue: detail, lost }))
  );
