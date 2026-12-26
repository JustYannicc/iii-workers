// What follows a change of an issue or a merge request beside what its line names, each as GitLab's own
// page has it (the link beside each). Whom it tells is in `who`.
import { whole } from "./words.ts";
import type { Phrase } from "./words.ts";

/** People in words of each length, for a line's `Tells …`. */
const FOLLOWERS: Phrase = { brief: "FOLLOWERS", full: "followers" };
const WATCHERS: Phrase = { brief: "WATCHERS", full: "watchers" };
const BEFORE: Phrase = {
  brief: "FORMER",
  full: "whoever had it before",
  small: "former",
  spare: "those before",
};
const LABEL_FOLLOWERS: Phrase = {
  brief: "LABEL'S",
  full: "the labels' followers",
  spare: "label followers",
};
/**
 * A merge pushes to its target, so whoever takes part in a merge request from that branch is told, as
 * of every push to it.
 * https://docs.gitlab.com/user/profile/notifications/#issue-merge-request-and-epic-events
 */
export const TARGETS_MRS: Phrase = {
  brief: "MRS",
  full: "who is in MRs from the target",
  spare: "MRs",
};

/**
 * Whom GitLab tells of a change by a rule of its own: who is now asked or assigned, who no longer is,
 * and who follows a label that is put on. Short of room the people a call assigns or asks are not named
 * twice: the line has them already.
 * https://docs.gitlab.com/user/profile/notifications/#issue-merge-request-and-epic-events
 * https://docs.gitlab.com/user/project/labels/#receive-notifications-when-a-label-is-used
 */
export const who = (
  others: "followers" | "watchers",
  {
    changes = false,
    labels = [],
    people = [],
  }: {
    /** Whether the people take the place of those before them. */
    readonly changes?: boolean;
    readonly labels?: readonly string[] | undefined;
    readonly people?: readonly string[] | undefined;
  } = {}
): readonly Phrase[] => [
  ...[...new Set(people)].map((one) => ({
    brief: "",
    full: `@${one}`,
    spare: "",
  })),
  others === "followers" ? FOLLOWERS : WATCHERS,
  ...(labels.length === 0 ? [] : [LABEL_FOLLOWERS]),
  ...(changes ? [BEFORE] : []),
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
        brief: `MAY REPLACE ${said} LABELS`,
        full: `May take off other ${said} labels`,
        small: `May replace ${said} labels`,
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

const FIRST: Phrase = {
  brief: "FREE KEEPS FIRST",
  full: "GitLab Free keeps only the first of several people",
};
/**
 * Without a paid plan GitLab takes the first of several assignees, and of several reviewers, and says
 * nothing (app/services/issuable_base_service.rb, app/services/merge_requests/base_service.rb).
 * https://docs.gitlab.com/user/project/issues/multiple_assignees_for_issues/
 */
export const keepsFirst = (
  ...asked: readonly (readonly string[] | undefined)[]
): Phrase | false => asked.some((people) => (people?.length ?? 0) > 1) && FIRST;
type Names = readonly (readonly string[] | undefined)[];
/** The same where people may also be added to those it has, who are several then. */
export const keepsFirstOf = (asked: Names, added: Names): Phrase | false =>
  (asked.some((people) => (people?.length ?? 0) > 1) ||
    added.some((people) => (people?.length ?? 0) > 0)) &&
  FIRST;

/**
 * GitLab mails everybody who takes part in an open issue the day before it is due.
 * https://docs.gitlab.com/user/project/issues/due_dates/
 */
export const REMINDS: Phrase = {
  brief: "MAILS BEFORE DUE",
  full: "GitLab mails who takes part the day before it is due",
  small: "Mails before due",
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
    brief: "THEY CAN READ IT",
    full:
      confidential === true
        ? "Who is assigned can read it"
        : "If confidential, who is assigned can read it",
    small: "They can read it",
    spare: "Assigned can read it",
  };

/** How GitLab knows a draft: https://docs.gitlab.com/user/project/merge_requests/drafts/ */
const DRAFT = /^\s*(?:\[draft\]|\(draft\)|draft:)/iu;
export const isDraft = (title: string) => DRAFT.test(title);
/** Every such word at its start, since GitLab takes one behind another for a draft too. */
const DRAFTS_BEGIN = /^(?:\s*(?:\[draft\]|\(draft\)|draft:))+\s*/iu;
/** The title that makes it a draft, or none: GitLab knows one by its title alone. */
export const titleAs = (title: string, draft: boolean | undefined) => {
  if (draft === undefined || isDraft(title) === draft) {
    return title;
  }
  return draft ? `Draft: ${title}` : title.replace(DRAFTS_BEGIN, "");
};
/** The title an edit gives it: a new one, or the one it has as a draft or none; undefined when it stays. */
export const newTitle = ({
  draft,
  title,
  title_now,
}: {
  readonly draft?: boolean | undefined;
  readonly title?: string | undefined;
  readonly title_now: string;
}) => {
  const to = titleAs(title ?? title_now, draft);
  return title === undefined && to === title_now ? undefined : to;
};

/**
 * GitLab makes the Code Owners of what changes reviewers, where a project asks for that, of a merge
 * request that is no draft and has no reviewer.
 * https://docs.gitlab.com/user/project/merge_requests/reviews/automatic_reviewer_assignment/
 */
export const ASKS_OWNERS: Phrase = {
  brief: "MAY ASK CODE OWNERS",
  full: "May ask Code Owners for a review",
  spare: "May ask Code Owners",
};
export const READY: Phrase = {
  brief: "NO DRAFT NOW, CAN MERGE",
  full: "No longer a draft, so it can merge",
  spare: "No longer a draft, can merge",
};
export const DRAFTED: Phrase = {
  brief: "A DRAFT THEN, CANNOT MERGE",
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
