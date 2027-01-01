// What a run's steps must look like before anything is sent. A run's effect is read from its
// steps: a read never acts. A write marks the one step that makes it happen (commits), shows the
// person its previews before that step and never after it, and reads what the person pays (or to
// whom it goes) last, as the step right before the commit, so what was read is what is committed.
// Steps that build the cart come before it, are read by it, and only prepare.
import { actStepsRefusal, isAct } from "./act.ts";
import type { Intent, Step } from "./contracts.ts";
import { acts, commitsAt, termFields, unreadRequest } from "./step-shape.ts";

/** Whether a preview names what a spend pays, to whom a send goes, or what it publishes. */
const namesTerms = (step: Step) => termFields(step).length > 0;

/** Why a write's commit and previews are refused, or nothing. */
const commitRefusal = (steps: readonly Step[]): string | undefined => {
  const commits = commitsAt(steps);
  const [commit] = commits;
  // Where the point of no return is, the worker that owns the site says: without it a failure
  // after the click would read as nothing done, and could be run again.
  if (commit === undefined) {
    return "a write run marks the step that makes it happen (commits: true), so a failure after it is MaybeDone rather than nothing done";
  }
  if (commits.length > 1) {
    return `steps ${commits.map((at) => at + 1).join(" and ")} are both marked commits; mark only the one that makes the write happen`;
  }
  const marked = steps[commit];
  if (marked !== undefined && !acts(marked)) {
    return `step ${commit + 1} is marked commits but does not act on the site`;
  }
  // A step before the commit runs before the person approves (the preview run runs it): its
  // author says it only builds what the commit acts on, or it is refused.
  const unprepared = steps
    .slice(0, commit)
    .findIndex((step) => acts(step) && !("prepares" in step && step.prepares));
  if (unprepared !== -1) {
    return `step ${unprepared + 1} acts before the commit (step ${commit + 1}), before the person approves; mark it prepares: true if it only builds what the commit acts on and changes only what the person alone sees, deleting nothing for good, or move it after the commit`;
  }
  const both = steps.findIndex(
    (step) =>
      "prepares" in step && step.prepares && "commits" in step && step.commits
  );
  if (both !== -1) {
    return `step ${both + 1} is marked both commits and prepares; a step either makes the write happen or builds what it acts on`;
  }
  // Refused before the preview, too: the person would be asked for what no approval lets run.
  const unread = unreadRequest(steps);
  if (unread !== undefined) {
    return `step ${unread + 1} sends a request nothing compares with what the person is to approve: a write commits on the page its preview read, or goes through approvedJson`;
  }
  const firstPreview = steps.findIndex((step) => step.do === "preview");
  if (firstPreview === -1 || firstPreview >= commit) {
    return `a write run shows the person a preview before the step that commits it (step ${commit + 1})`;
  }
  // Every preview contributes facts, even one without named terms. A new page loses them.
  if (
    steps.slice(firstPreview + 1, commit).some((step) => step.do === "fragment")
  ) {
    return "a fragment opens a fresh page: open it before the first preview of the write";
  }
  const late = steps.findIndex(
    (step, index) => index > commit && step.do === "preview"
  );
  if (late !== -1) {
    return `step ${late + 1} is a preview after step ${commit + 1} committed; every preview comes before the committing step`;
  }
  // What the person pays is read last: the step right before the commit, with nothing between
  // them (no wait, read or call), so no timer or recalculation of the page changes it unseen.
  // A control's state is read where it is committed: a click could turn a switch over after.
  const controls = steps.findIndex(
    (step) =>
      step.do === "preview" &&
      Object.values(step.fields).some((f) => f.prop !== undefined)
  );
  if (controls !== -1 && controls !== commit - 1) {
    return `step ${controls + 1} reads a control's state, but step ${commit + 1} commits; a preview that reads a control is the step right before the commit, with nothing between them`;
  }
  const terms = steps.findLastIndex(namesTerms);
  if (terms !== -1 && terms !== commit - 1) {
    return `step ${terms + 1} names the write's terms (total, recipient, published or removed), but step ${commit + 1} commits; the preview that reads them is the step right before the commit, with nothing between them`;
  }
  return undefined;
};

/** Why the steps are refused, or nothing. */
export const stepsRefusal = (
  steps: readonly Step[],
  intent: Intent
): string | undefined => {
  if (steps.some(isAct)) {
    if (intent === "read") {
      return "an act is only for a write";
    }
    const wrong = actStepsRefusal(steps);
    if (wrong !== undefined) {
      return wrong;
    }
  }
  const first = steps.findIndex(acts);
  const lastFragment = steps.findLastIndex((step) => step.do === "fragment");
  if (
    lastFragment > 0 &&
    steps
      .slice(0, lastFragment)
      .some((step) => acts(step) || ("prepares" in step && step.prepares))
  ) {
    return "open a fragment before the first acting step, including a step that only prepares a write";
  }
  if (first !== -1 && intent === "read") {
    return `step ${first + 1} (${steps[first]?.do}) acts on the site; a read run only goes to pages, reads, previews, expects, waits and calls GET endpoints`;
  }
  // A run that acts, or that marks a step as its commit, is held to the write's rules.
  const refused =
    first === -1 && commitsAt(steps).length === 0
      ? undefined
      : commitRefusal(steps);
  if (refused !== undefined) {
    return refused;
  }
  const unnamed = steps.findIndex(
    (step) =>
      step.do === "preview" &&
      namesTerms(step) &&
      (step.each !== undefined ||
        termFields(step).some((key) => !Object.hasOwn(step.fields, key)))
  );
  if (unnamed !== -1) {
    return `step ${unnamed + 1}'s total, recipient, published and removed name its own fields, in a preview without each`;
  }
  return undefined;
};
