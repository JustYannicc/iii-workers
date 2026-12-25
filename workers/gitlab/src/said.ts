// The words the lines share: which thing a call is about, whom GitLab tells, what may follow.
import { isString as isText } from "effect/Predicate";

import { MADE } from "./phrases.ts";
import { closesIn, mentionsIn } from "./texts.ts";
import { BRIEF, FULL, listing, quoted, SMALL, SPARE, whole } from "./words.ts";
import type { Phrase, Say } from "./words.ts";

/** People by username, whole: two may differ only in what a cut would leave out. */
export const people = (usernames: readonly string[]) =>
  usernames.length === 0
    ? "nobody"
    : usernames.map((username) => `@${username}`).join(", ");

/** The same as `listing`, after a comma when there is any. */
export const after = (...parts: readonly (string | false | undefined)[]) => {
  const said = listing(...parts);
  return said === "" ? "" : `, ${said}`;
};

type Texts = readonly (string | undefined)[];
/** How much of a call's texts is searched for names and issues, in characters. */
const SEARCHED = 10_000;
/** Dots and dashes in a row beyond the 255 characters a name of GitLab's may have, and many blanks. */
const RUNS = /(?<=[./-]{255})[./-]+|(?<=\s{8})\s+/gu;

/**
 * What is searched of the texts: their start, up to a blank, since half a name would be another's.
 * `isMore` when there is more, which a line then says.
 */
export const searched = (texts: Texts) => {
  const all = texts.filter((text) => text !== undefined).join("\n");
  const isMore = all.length > SEARCHED;
  const start = all.slice(0, SEARCHED);
  const until = Math.max(start.lastIndexOf(" "), start.lastIndexOf("\n"), 0);
  return {
    isMore,
    text: (isMore ? start.slice(0, until) : all).replaceAll(RUNS, ""),
  };
};

/** A project's path says where it is: a short line leaves out whose service it is. */
export const GITLAB: Phrase = { brief: "", full: "GitLab ", spare: "" };

type Follows = Phrase | string | false | undefined;
const isMay = (words: Follows) => isText(words) && words.startsWith("MAY ");
/**
 * What follows a call, sentence by sentence, or word by word in a short line: `. May deploy, …`. In
 * capitals one MAY stands for those after it: `MAY MERGE, DEPLOY, PAID CI`.
 */
export const ending = (say: Say, ...follows: readonly Follows[]) => {
  const said = follows
    .map((one) =>
      one === undefined || one === false || isText(one) ? one : say(one)
    )
    .filter((one) => isText(one) && one !== "");
  const once = said.map((words, at) =>
    isText(words) && isMay(words) && isMay(said[at - 1])
      ? words.slice("MAY ".length)
      : words
  );
  return once.length === 0
    ? ""
    : `. ${once.join(say({ brief: ", ", full: ". " }))}`;
};

/**
 * An issue as a text names it: in quotes where an address holds what could pass for the line's words, or
 * has another host's name before its own.
 */
const issueSaid = (issue: string) =>
  /^[\w./:@+#[\]-]+$/u.test(issue) && !/:\/\/[^/]*@/u.test(issue)
    ? issue
    : whole(issue);

/**
 * Which issues the texts may close once they are on the default branch: `Merging may close #4`. GitLab
 * reads a title as it reads a description, so both are given. From 19.8 it passes over "doesn't fix
 * #4", which an older one closes, and a line cannot know which it is.
 * https://docs.gitlab.com/user/project/issues/managing_issues/#closing-issues-automatically
 */
export const closes = (what: string, ...texts: Texts): Phrase | undefined => {
  const { isMore, text } = searched(texts);
  const issues = closesIn(text).map(issueSaid).join(", ");
  if (issues === "") {
    return isMore
      ? { brief: "MAY CLOSE ISSUES", full: `${what} may close issues` }
      : undefined;
  }
  return {
    brief: `MAY CLOSE ${issues}${isMore ? ", MAYBE MORE" : ""}`,
    full: `${what} may close ${issues}${isMore ? ", maybe more" : ""}`,
  };
};

/** Whom a text tells, in words; `isMore` when the rest of it was not searched. */
const tellsSaid = (names: readonly string[], isMore: boolean): Phrase => {
  const said = names.join(", ");
  return {
    brief: `TELLS ${said}${isMore ? ", MAYBE OTHERS" : ""}`,
    full: `Tells ${said}${isMore ? ", maybe others its long text names" : ""}`,
  };
};

/** Everyone the texts mention, whole, or nothing: `Tells @ada`. */
export const tells = (...texts: Texts): Phrase | undefined => {
  const { isMore, text } = searched(texts);
  const names = mentionsIn(text);
  if (names.length > 0) {
    return tellsSaid(names, isMore);
  }
  return isMore
    ? { brief: "MAY TELL PEOPLE", full: "Its long text may tell people" }
    : undefined;
};

/** Who is told, in words of each length: everyone the texts mention, whole, and `others`. */
export const told = (others: readonly Phrase[], ...texts: Texts): Phrase => {
  const { isMore, text } = searched(texts);
  const mentioned = mentionsIn(text);
  const names = (say: Say) => [
    ...new Set(
      [...mentioned, ...others.map(say)].filter((name) => name !== "")
    ),
  ];
  return {
    brief: tellsSaid(names(BRIEF), isMore).brief,
    full: tellsSaid(names(FULL), isMore).full,
    small: tellsSaid(names(SMALL), isMore).full,
    spare: tellsSaid(names(SPARE), isMore).full,
  };
};

/** What a pipeline that starts, or may start, can do. */
export const MAY_RUN: Phrase = {
  brief: "MAY DEPLOY, PAID CI",
  full: "May deploy, use paid CI",
};
/**
 * The same for a new pipeline of a branch, which cancels what older ones still have to do, unless the
 * project or their jobs say otherwise.
 * https://docs.gitlab.com/ci/pipelines/settings/#auto-cancel-redundant-pipelines
 */
export const MAY_START: Phrase = {
  brief: "MAY DEPLOY, PAID CI, STOP CI",
  full: "May deploy, use paid CI, stop older pipelines",
  spare: "May deploy, use paid CI, stop old CI",
};
/** What finishing a pipeline can bring: GitLab then looks at the merges set to wait for it. */
export const FOLLOWS: Phrase = {
  brief: "MAY MERGE",
  full: "A set merge may follow",
};
/** What follows when the last thing a set merge waited for is gone. */
export const MERGES: Phrase = {
  brief: "MAY MERGE",
  full: "If set to, it then merges by itself",
};
/**
 * A pipeline of a fork's merge request runs in the parent project, where the account may start one and
 * the project has not turned that off; GitLab warns of it on its page, never through its API.
 */
export const SECRETS: Phrase = {
  brief: "FORK GETS SECRETS",
  full: "Runs even a fork's code with project secrets",
};
/** The same for what already ran: only a merge request's pipeline can be a fork's. */
export const secretsOn = (ref: string) =>
  ref.startsWith("refs/merge-requests/") && SECRETS;
/** What stopping something in the middle can do. */
export const HALFWAY: Phrase = {
  brief: "HALTS A DEPLOY",
  full: "A deploy it is doing stops halfway",
};
/**
 * What a push does beside starting a pipeline: GitLab looks again at every merge request from that
 * branch and into it, and merges one that was set to wait and now can be, or no longer lets it wait
 * where the project only fast-forwards. Whoever takes part in one from it is told. None of it is in the
 * call, so every length says all of it.
 * https://docs.gitlab.com/user/project/merge_requests/auto_merge/#pipeline-success-for-auto-merge
 */
export const PUSHES = {
  brief: "MAY MERGE/CANCEL, UNAPPROVE, DEPLOY, PAID CI, STOP CI, TELL MRS",
  full: "A set merge into it may go or stop, one from it stops, approvals may go. May deploy, use paid CI, stop older pipelines. Tells who is in its MRs",
  spare:
    "May merge, cancel set merges, undo approvals, deploy, use paid CI, stop old CI, tell its MRs",
} as const satisfies Phrase;
/** The same for a branch that is new: nothing was agreed about it, and nobody is told. */
export const PUSHES_NEW = {
  brief: "MAY MERGE, DEPLOY, PAID CI",
  full: "A set merge into it may go. May deploy, use paid CI",
  spare: "May merge, deploy, use paid CI",
} as const satisfies Phrase;
/** The same for a merge, which pushes to its target. */
export const PUSHES_ON: Phrase = {
  brief: "MAY MERGE/CANCEL OTHERS, DEPLOY, PAID CI, STOP CI",
  full: "Other set merges into it may go or stop. May deploy, use paid CI, stop older pipelines",
  small: "May merge/cancel others, deploy, use paid CI, stop CI",
  spare: "May merge/cancel others, deploy, use paid CI, stop old CI",
};
export const CANCELS: Phrase = {
  brief: "CANCELS SET MERGE",
  full: "Cancels a set merge",
};

/** Names of labels, whole, or that there are none. */
export const labels = (names: readonly string[]) =>
  names.length === 0 ? "none" : names.map(whole).join(", ");

/** The same for labels put on something, of which one may be new. */
export const putOn = (say: Say, names: readonly string[]) =>
  `${labels(names)}${names.length === 0 ? "" : say(MADE)}`;

const strict = new TextDecoder("utf-8", { fatal: true });
/** How much of a file is read to show its start: more than a line has room for. */
const START = 400;

/** The start of a file's bytes, when they are a text. */
const textOf = (base64: string): string | undefined => {
  let start: string | undefined;
  try {
    const bytes = Uint8Array.from(
      atob(base64.slice(0, START)),
      (byte) => byte.codePointAt(0) ?? 0
    );
    // A character cut in half at the end of what is read is no reason to call it no text.
    const text = strict.decode(bytes, { stream: base64.length > START });
    start = text.includes("\0") ? undefined : text;
  } catch {
    // No text: its size says what can be said.
  }
  return start;
};

/** How large a file is, and how it begins when it is a text. */
export const readFile = (base64: string) => ({
  size: Math.floor((base64.replaceAll("=", "").length * 3) / 4),
  text: textOf(base64),
});
/** A file as the person reads it. */
export const fileOf = (base64: string, most: number) => {
  const { size, text } = readFile(base64);
  return `${size} bytes${text === undefined ? "" : `, ${quoted(text, most)}`}`;
};

/** CI/CD variables as the person reads them. */
export const withVariables = (
  variables: Readonly<Record<string, string>> | undefined,
  most: number
) => {
  const given = Object.entries(variables ?? {});
  return given.length === 0
    ? ""
    : ` with ${listing(...given.map(([key, value]) => `${key}=${quoted(value, most)}`))}`;
};
