// A commit made without a clone, what the Web IDE does, as two functions: one for the person's own
// projects, one that asks. That one can hold more files than a line has room for, so the person reads how
// many of each there are where they do not fit, and every commit of it runs only once they were shown the
// whole call. Why it asks at all is in repo-changes.ts.
import { Schema } from "effect";
import { isString as isText } from "effect/Predicate";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import {
  askedWithTotals,
  bare,
  cut,
  elseTotals,
  exact,
  joined,
  line,
  mayGo,
  nothing,
  own,
  shorter,
  takesOnly,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { MAKES_DRAFTS, makesDrafts } from "../follows.ts";
import { beginningsOf, inGit } from "../paths.ts";
import { PUSHES, PUSHES_NEW, searched } from "../said.ts";
import { closesIn, mentionsIn } from "../texts.ts";
import {
  anyOf,
  anywhere,
  AskFailure,
  ASKS,
  inTheirOwn,
  STARTS_NOTHING,
} from "./asking.ts";
import {
  Action,
  allSaid,
  partsOf,
  refSaid,
  wrongAction,
} from "./commit-files.ts";
import type { Change } from "./commit-files.ts";
import { account, Commit, NamedProject, optional, PlainRef } from "./shapes.ts";

const Committing = Schema.Struct({
  account,
  actions: Schema.Array(Action).check(Schema.isMinLength(1)),
  branch: PlainRef.annotate({
    description:
      "The branch to commit to; it exists, unless start_branch is given.",
  }),
  message: Schema.NonEmptyString.annotate({
    description:
      "The commit message. 'Closes #4' in it closes that issue once the commit is on the default branch.",
  }),
  project: NamedProject,
  start_branch: optional(
    PlainRef,
    "Make branch new, from this one. Fails when branch exists already: leave this out to commit to it."
  ),
});
type Call = typeof Committing.Type;

/** Where a commit goes, whole: `to "fix" (new, from "main") of GitLab team/engine`. */
const whereSaid = ({ branch, project, start_branch }: Call) => {
  const of = bare(project);
  const to = refSaid(branch);
  const from =
    start_branch === undefined
      ? nothing
      : line` (new, from ${refSaid(start_branch)})`;
  return shorter(
    line`to ${to}${from} of GitLab ${of}`,
    line`to ${to}${from} of ${of}`,
    line`to ${of}@${to}${from}`
  );
};

/** Which issues the message may close, and whom it tells, as `closes` and `tells` say it elsewhere. */
const messageSaid = (message: string): readonly Said[] => {
  const { isMore, text } = searched([message]);
  const issues = closesIn(text);
  const people = mentionsIn(text);
  const said = (names: readonly string[], begins: Said, more: Said) =>
    line`${begins}${joined(names.map(bare))}${isMore ? more : nothing}`;
  const mayClose = own("On the default branch it may close ");
  const others = own(", maybe others its long text names");
  const unread = [
    issues.length === 0 &&
      shorter(
        line`${mayClose}issues`,
        line`${mayClose}issues`,
        own("MAY CLOSE ISSUES")
      ),
    people.length === 0 &&
      shorter(
        own("Its long text may tell people"),
        own("Its long text may tell people"),
        own("MAY TELL PEOPLE")
      ),
  ];
  return [
    issues.length > 0 &&
      said(
        issues,
        shorter(mayClose, mayClose, own("MAY CLOSE ")),
        shorter(own(", maybe more"), own(", maybe more"), own(", MAYBE MORE"))
      ),
    people.length > 0 &&
      said(
        people,
        shorter(own("Tells "), own("Tells "), own("TELLS ")),
        shorter(others, others, own(", MAYBE OTHERS"))
      ),
    ...(isMore ? unread : []),
  ].filter((each) => each !== false);
};

const DRAFTS = shorter(
  own(MAKES_DRAFTS.full),
  own(MAKES_DRAFTS.full),
  own(MAKES_DRAFTS.brief)
);
const PUSH = shorter(own(PUSHES.full), own(PUSHES.spare), own(PUSHES.brief));
const PUSH_NEW = shorter(
  own(PUSHES_NEW.full),
  own(PUSHES_NEW.spare),
  own(PUSHES_NEW.brief)
);

/** What follows a commit, one piece for the full line and the totals: none of it is in the call. */
const followsSaid = ({ message, start_branch }: Call) => {
  const isNew = start_branch !== undefined;
  const all = [
    ...messageSaid(message),
    ...(!isNew && makesDrafts(message) ? [DRAFTS] : []),
    isNew ? PUSH_NEW : PUSH,
  ];
  return line`. ${joined(all, shorter(own(". "), own(". "), own(", ")))}`;
};

/**
 * The most a commit may hold, a little under what Inbox's page shows of a call: 100,000 characters of
 * names and texts (MOST_SHOWN in workers/inbox/src/decide/shown.ts). Nobody could allow a larger one.
 */
const MOST = 95_000;
const lengthOf = (fields: Call | Change) => {
  let length = 0;
  for (const [name, value] of Object.entries(fields)) {
    length += name.length + (isText(value) ? value.length : 0);
  }
  return length;
};
const tooLarge = (call: Call) => {
  let length = lengthOf(call);
  for (const file of call.actions) {
    length += lengthOf(file);
  }
  return length > MOST
    ? "it holds more than the 95,000 characters a person can be shown of it, names of fields counted: split the commit, or push it with git"
    : undefined;
};

const accountSaid = ({ account: as }: Call) =>
  as === undefined
    ? shorter(own("default account"), own("default"))
    : shorter(line`account ${exact(as)}`, exact(as));

/**
 * Whether a path lies below another that the same commit writes a file to, whatever comes first: Gitaly
 * writes such a file without its content, and beside another one Git takes it (MODE in commit-files.ts).
 */
const isBelowItsOwn = (actions: Call["actions"]) => {
  const written = new Set(
    actions
      .filter(({ action }) => action !== "delete")
      .map(({ file_path }) => inGit(file_path))
  );
  return actions.some(({ file_path }) =>
    beginningsOf(file_path)
      .slice(0, -1)
      .some((folder) => written.has(folder))
  );
};

/** What neither function takes. */
const wrongly = ({ actions, branch, start_branch }: Call) =>
  // GitLab makes no branch then: the commit goes to the one that is there.
  branch === start_branch
    ? "start_branch is the branch itself: leave it out to commit to the branch as it is"
    : (actions.map(wrongAction).find((why) => why !== undefined) ??
      (isBelowItsOwn(actions)
        ? "one of its paths lies below another that it writes a file to, and a name is a file or a folder, not both: leave one out, or make two commits"
        : undefined));

const commit = askedWithTotals(
  Committing,
  (call) => {
    const { account: as, actions, message } = call;
    const where = whereSaid(call);
    const follows = followsSaid(call);
    return elseTotals(
      // What goes into the files goes first, then the message: the files are named as long as they fit.
      line`Commit ${mayGo(2, line`${cut(message)} `)}${where}${allSaid(actions)}${follows}. As ${accountSaid(call)}`,
      {
        actsFor: { account: as },
        always: line`Commit ${mayGo(1, line`${cut(message)} `)}${where}${follows}`,
        parts: partsOf(actions),
      }
    );
  },
  (call) => wrongly(call) ?? tooLarge(call),
  "make fewer kinds of change in one commit, name fewer people and issues in its message, or give the branch a shorter name"
);

const id = "gitlab::repo::commit";
const DOES =
  "Commits changes to files of a GitLab repository without a clone, as the Web IDE does: create, update, delete, move or chmod, in one commit on a branch, which it can start from another. Each path names one file: one that is a folder there, or below a file, is refused, unless GitLab does not say so.";

/** Nobody has to read this one, so it holds as many files as a message of iii's does (64 MiB). */
export const commitFiles = inTheirOwn({
  title: "Commit files",
  description: DOES,
  id,
  input: takesOnly(Committing).check(
    Schema.makeFilter((call: Call) => wrongly(call) ?? true)
  ),
  output: Commit,
  when: `${STARTS_NOTHING}, the branch is not the default one, no open merge request is set to merge by itself, no path has the name of a YAML file in it, none is a folder or below a file there, and the message names nobody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20)`,
});

export const commitFilesAny = defineFunction({
  title: "Commit files (asks)",
  approvalDescribe: describeId({ id: anyOf(id) }),
  description: `${DOES} ${anywhere(id)} ${ASKS} It runs only if they were shown the whole call, which nobody can be with what looks like a credential in it: push that with git. One above 95,000 characters, about 28 for each file beside its path and content, is refused: split it, or push it with git.`,
  error: AskFailure,
  id: anyOf(id),
  input: commit.input,
  onBehalf: "sends",
  output: Commit,
});
export const describeCommitFilesAny = Object.assign(
  describeContract({ ...commitFilesAny, input: commit.described }),
  { line: commit.line }
);
