// What follows a change of an issue or a merge request beside what its line names, each as GitLab's own
// page has it (the link beside each). Whom it tells is in `who`.
import { whole } from "./words.ts";
import type { Phrase } from "./words.ts";

/**
 * Whom GitLab tells of a change by a rule of its own: who is now asked or assigned, who no longer is,
 * and who follows a label that is put on.
 * https://docs.gitlab.com/user/profile/notifications/#issue-merge-request-and-epic-events
 * https://docs.gitlab.com/user/project/labels/#receive-notifications-when-a-label-is-used
 */
export const who = (
  others: string,
  {
    changes = false,
    labels = [],
    people = [],
  }: {
    /** Whether the people take the place of those before them. */
    readonly changes?: boolean;
    readonly labels?: readonly string[] | undefined;
    readonly people?: readonly string[] | undefined;
  }
): readonly string[] => [
  ...people.map((username) => `@${username}`),
  ...(changes ? ["whoever had it before"] : []),
  others,
  ...(labels.length === 0 ? [] : ["the labels' followers"]),
];

/**
 * A label `workflow::done` takes the place of any other `workflow::` one; its key is all before the
 * last `::`.
 * https://docs.gitlab.com/user/project/labels/#scoped-labels
 */
export const replacesLabels = (
  labels: readonly string[] = []
): Phrase | undefined => {
  const keys = new Set(
    labels.flatMap((label) =>
      label.includes("::") ? [label.slice(0, label.lastIndexOf("::") + 2)] : []
    )
  );
  const said = Array.from(keys, whole).join(", ");
  return said === ""
    ? undefined
    : {
        brief: `TAKES OFF OTHER ${said} LABELS`,
        full: `Takes off any other ${said} label`,
      };
};

/**
 * GitLab mails everybody who takes part in an open issue the day before it is due.
 * https://docs.gitlab.com/user/project/issues/due_dates/
 */
const REMINDS: Phrase = {
  brief: "MAILS PEOPLE BEFORE IT IS DUE",
  full: "GitLab mails who takes part the day before it is due",
  spare: "Mails people before it is due",
};
export const reminds = (due: string | null | undefined) =>
  due !== undefined && due !== null && REMINDS;

/**
 * Somebody assigned to a confidential issue can read it, a guest and who is no member too.
 * https://docs.gitlab.com/user/project/issues/confidential_issues/#who-can-see-confidential-issues
 */
export const letsRead = (
  people: readonly string[] | undefined,
  confidential: boolean | undefined
): Phrase | false =>
  people !== undefined &&
  people.length > 0 &&
  confidential !== false && {
    brief: "ASSIGNED CAN READ IT",
    full:
      confidential === true
        ? "Who is assigned can read it, member or not"
        : "If confidential, who is assigned can read it, member or not",
    spare: "Assigned can read it",
  };

/** How GitLab knows a draft: https://docs.gitlab.com/user/project/merge_requests/drafts/ */
const DRAFT = /^\s*(?:\[draft\]|\(draft\)|draft:)/iu;
export const isDraft = (title: string) => DRAFT.test(title);

/**
 * GitLab makes the Code Owners of what changes reviewers, where a project asks for that, of a merge
 * request that is no draft and has no reviewer.
 * https://docs.gitlab.com/user/project/merge_requests/reviews/automatic_reviewer_assignment/
 */
export const ASKS_OWNERS: Phrase = {
  brief: "",
  full: "May ask Code Owners for a review",
  spare: "",
};
const READY: Phrase = {
  brief: "NO LONGER A DRAFT",
  full: "No longer a draft, so it can merge. May ask Code Owners for a review",
  spare: "No longer a draft",
};
const DRAFTED: Phrase = {
  brief: "A DRAFT THEN",
  full: "A draft then, which cannot merge",
};
/** What a new title does to whether it is a draft. */
export const drafted = (before: string, after: string | undefined) => {
  if (after === undefined || isDraft(before) === isDraft(after)) {
    return false;
  }
  return isDraft(after) ? DRAFTED : READY;
};

/** GitLab looks at the first line of a commit's message (app/models/commit.rb, `draft?`). */
const DRAFTS = /^\s*(?:\[draft\]|\(draft\)|draft:)|(?:fixup!|squash!)\s/iu;
/**
 * A commit whose message begins like a draft's title makes the merge requests from its branch drafts.
 * https://docs.gitlab.com/user/project/merge_requests/drafts/#mark-merge-requests-as-drafts
 */
export const makesDrafts = (message: string): Phrase | false =>
  DRAFTS.test(message.split("\n")[0] ?? "") && {
    brief: "MAKES ITS MRS DRAFTS",
    full: "Makes its MRs drafts",
  };
