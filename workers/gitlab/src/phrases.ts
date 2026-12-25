// What a change does or sets off, in words of each length. The words get fewer, and end in capitals the
// README explains, but every length says all of it: what follows is not in the call, and nothing in a
// line would show that some of it is missing. tests/phrases.test.ts holds each to its facts.
import type { Phrase } from "./words.ts";

/** What happens to its commits. Left out, the project, the target branch or the merge request decides. */
export const MAY_SQUASH: Phrase = { brief: "SQUASH?", full: "may squash" };
export const NOT_SQUASHED: Phrase = {
  brief: "NO SQUASH",
  full: "not squashed",
  spare: "no squash",
};
/** GitLab passes over it, and says nothing, where a rule of the target branch forbids it, which its API does not tell. */
export const SQUASHED: Phrase = {
  brief: "SQUASH ON?",
  full: "squashed unless a rule forbids it",
  small: "squash on?",
  spare: "squashed if allowed",
};
/** The same for one that is only opened: a rule of its target branch, which GitLab does not tell, goes first. */
export const TO_SQUASH: Phrase = {
  brief: "SQUASH ON?",
  full: "to be squashed unless a rule forbids it",
};
export const NOT_TO_SQUASH: Phrase = {
  brief: "SQUASH OFF?",
  full: "not to be squashed unless a rule says so",
};

/**
 * What a merge ends and moves: its branch, the issues it closes, its environments, and the merge
 * requests that were to go into the deleted branch.
 */
export const DELETES: Phrase = {
  brief: "ENDS BRANCH+ISSUES+ENVS, RETARGETS+CANCELS OTHER MRS",
  full: "Deletes its branch, retargets up to 4 MRs into that, cancels set merges into it. Closes issues, stops environments",
  small: "Ends branch, issues, envs, moves/cancels MRs",
  spare:
    "Deletes branch, retargets MRs, cancels set merges. Closes issues, stops environments",
};
/** The same where even that has no room. */
export const DELETES_TIGHT: Phrase = {
  ...DELETES,
  brief: "ENDS BRANCH+ISSUES+ENVS, MOVES+CANCELS MRS",
};
export const KEEPS: Phrase = {
  brief: "KEEPS BRANCH, ENDS ISSUES+ENVS",
  full: "Keeps its branch. Closes issues, stops environments",
  small: "Keeps branch, ends issues, envs",
};
/** What becomes of the branch of one that is only opened. */
export const THEN_DELETES: Phrase = {
  brief: "MERGE DELETES BRANCH",
  full: "once merged deletes its branch",
  spare: "merging deletes its branch",
};
export const THEN_KEEPS: Phrase = {
  brief: "KEEPS BRANCH",
  full: "once merged keeps its branch",
  spare: "keeps its branch",
};
/** What a change of a merge request's state or target does. */
export const STOPS: Phrase = {
  brief: "STOPS ENVS",
  full: "Stops its environments",
};
export const UNAPPROVES: Phrase = {
  brief: "REMOVES APPROVALS",
  full: "Removes its approvals",
};
export const RETARGETS: Phrase = {
  brief: "UNDOES SET MERGE+APPROVALS",
  full: "Cancels a set merge. May undo approvals",
};

/** Who can read an issue that is not confidential, which is what the word means. */
export const OPEN_TO_ALL: Phrase = {
  brief: "NOT CONFIDENTIAL",
  full: "not confidential: all who see the project read it",
  spare: "not confidential",
};
/** What an issue without a description gets, through the API as on its page. */
export const TEMPLATE: Phrase = {
  brief: "ADDS ANY TEMPLATE, MAY TELL PEOPLE, RUN COMMANDS",
  full: "Adds the project's own template, if any, which may tell people and run /commands",
  small: "Adds any template, may tell people, run /commands",
  spare: "Adds any project template, may tell people, run /commands",
};

/** What a deleted branch takes along. */
export const LOST: Phrase = {
  brief: "MRS FROM IT CLOSE, MRS INTO IT LOSE TARGET, STOPS ENVS",
  full: "MRs from it close, those into it lose their target, its environments stop",
};

/** A label put on something: GitLab makes one that does not exist yet. */
export const MADE: Phrase = {
  brief: " (NEW?)",
  full: " (made if missing)",
  small: " (new?)",
};

/** Which branches' pipelines get a variable, what becomes of a $ in it, and who can read it in a log. */
export const PROTECTED: Phrase = {
  brief: "PROTECTED BRANCHES ONLY",
  full: "only for protected branches",
};
export const UNPROTECTED: Phrase = {
  brief: "FOR EVERY BRANCH",
  full: "NOT protected: every branch gets it",
};
export const KEPT: Phrase = { brief: "KEEPS $", full: "$ in it kept" };
export const EXPANDED: Phrase = {
  brief: "EXPANDS $",
  full: "$ in it expanded",
};
export const LOGGED: Phrase = {
  brief: "SHOWN IN LOGS",
  full: "shown in job logs",
};
export const REPLACED: Phrase = {
  brief: "; REPLACES A VALUE FOR GOOD",
  full: "; the value it REPLACES is gone for good",
};
export const USED: Phrase = {
  brief: "ALL NEXT PIPELINES USE IT",
  full: "Everyone's next pipelines use it",
};
/**
 * One of the same name for all environments, or a group's or the instance's, is used once this is gone.
 * https://docs.gitlab.com/ci/variables/#cicd-variable-precedence
 */
export const UNUSED: Phrase = {
  brief: "ALL NEXT PIPELINES TAKE ANOTHER OF THAT NAME, OR NONE",
  full: "Everyone's next pipelines do without it, or take another of that name",
};
