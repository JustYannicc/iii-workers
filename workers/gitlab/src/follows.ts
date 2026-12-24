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

/** A label's scope: `workflow::` of `workflow::done`, all of it up to the last `::`. */
const scopeOf = (label: string) => label.slice(0, label.lastIndexOf("::") + 2);
const scopesOf = (labels: readonly string[]) =>
  labels.flatMap((label) => (label.includes("::") ? [scopeOf(label)] : []));
const wholeOnce = (names: readonly string[]) =>
  Array.from(new Set(names), whole).join(", ");

/**
 * On a paid plan a label `workflow::done` takes the place of any other `workflow::` one; which plan it
 * is GitLab does not tell.
 * https://docs.gitlab.com/user/project/labels/#scoped-labels
 */
export const replacesLabels = (
  labels: readonly string[] = []
): Phrase | undefined => {
  const said = wholeOnce(scopesOf(labels));
  return said === ""
    ? undefined
    : {
        brief: `MAY TAKE OFF OTHER ${said} LABELS`,
        full: `May take off other ${said} labels`,
      };
};
/** The same for two of one scope in one call, of which such a plan keeps one. */
export const keepsOneLabel = (
  labels: readonly string[] = []
): Phrase | undefined => {
  const scopes = scopesOf([...new Set(labels)]);
  const said = wholeOnce(
    scopes.filter((scope, at) => scopes.indexOf(scope) !== at)
  );
  return said === ""
    ? undefined
    : {
        brief: `PAID PLANS KEEP ONE ${said} LABEL`,
        full: `A paid plan keeps only one ${said} label`,
      };
};

/**
 * Without a paid plan GitLab takes the first of several assignees, and of several reviewers, and says
 * nothing (app/services/issuable_base_service.rb, app/services/merge_requests/base_service.rb).
 * https://docs.gitlab.com/user/project/issues/multiple_assignees_for_issues/
 */
export const keepsFirst = (
  ...asked: readonly (readonly string[] | undefined)[]
): Phrase | false =>
  asked.some((people) => (people?.length ?? 0) > 1) && {
    brief: "FREE PLAN KEEPS THE FIRST",
    full: "GitLab Free keeps only the first of several people",
  };

/**
 * GitLab mails everybody who takes part in an open issue the day before it is due. A line in capitals
 * leaves it out, as it does whom else GitLab tells.
 * https://docs.gitlab.com/user/project/issues/due_dates/
 */
const REMINDS: Phrase = {
  brief: "",
  full: "GitLab mails who takes part the day before it is due",
  spare: "Mails people before it is due",
};
export const reminds = (due: string | null | undefined) =>
  // Both are YYYY-MM-DD, so they sort as days.
  due !== undefined &&
  due !== null &&
  due > new Date().toISOString().slice(0, 10) &&
  REMINDS;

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
export const makesDrafts = (message: string) =>
  DRAFTS.test(message.split("\n")[0] ?? "");
export const MAKES_DRAFTS = {
  brief: "MAKES ITS MRS DRAFTS",
  full: "Makes its MRs drafts",
} as const satisfies Phrase;
