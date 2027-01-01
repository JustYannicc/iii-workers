/* oxlint-disable max-classes-per-file, no-redeclare -- the failures a tool adds, one tagged class each; a schema and its type share a name. */
// What a function that calls a service's tools can fail with beside what any of a service's functions
// can (service-contract.ts): for its contract (`connect/tool-contract`). Nothing here runs, so a page
// that imports its worker's contracts carries none of connect. Neither says a word of the service's.
import * as Schema from "effect/Schema";

import { MayHaveRun } from "./may-have-run.ts";

/** Who or what refused a tool call. */
export const RefusedBy = Schema.Literals([
  "person",
  "administrator",
  "gone",
  "limit",
  "question",
]);
export type RefusedBy = typeof RefusedBy.Type;

const WHY: Readonly<Record<RefusedBy, (service: string) => string>> = {
  administrator: (service) =>
    `An administrator of this account does not let agents do this in ${service}.`,
  gone: (service) => `${service} no longer offers what this needs.`,
  limit: (service) => `${service} takes no more calls for now.`,
  person: (service) => `The person said no to this in ${service}.`,
  question: (service) =>
    `${service} wants to ask the person first, and its question cannot be shown to them here. The person can do it in ${service} itself.`,
};

/** What a refusal says of what was done: of this tool's call, and of what came before it. */
const happenedSaid = ({
  may_have_run: mayHaveRun,
  part_done: partDone,
}: {
  readonly may_have_run?: true;
  readonly part_done?: true;
}): string => {
  if (mayHaveRun === true) {
    return "It may have been done all the same: look before trying again.";
  }
  if (partDone === true) {
    return "This was not done, and a step before it was: look before trying again.";
  }
  // Of this tool alone: a function may have called others before it.
  return "This was not done.";
};

/** A tool call the service or its limit refused, for a reason that asking again does not change. */
export class ToolRefused extends Schema.TaggedError<ToolRefused>()(
  "ToolRefused",
  {
    by: RefusedBy.annotate({
      description:
        "person: they said no to the service's own question. administrator: whoever manages the account blocks it. gone: the service no longer lists the tool. limit: no more calls for now. question: the service wants to ask the person, and its question cannot be shown to them here.",
    }),
    may_have_run: MayHaveRun,
    part_done: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "This tool did not run, and an earlier one of the same function did and changed something: look before trying again.",
      })
    ),
    renews_at: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For a limit: when calls are taken again, as an ISO time, when that is known.",
      })
    ),
    service: Schema.String,
  }
) {
  override get message() {
    const happened = happenedSaid(this);
    const renews =
      this.renews_at === undefined ? "" : ` It renews at ${this.renews_at}.`;
    return `${WHY[this.by](this.service)} ${happened}${renews}`;
  }
}

/**
 * What a waiting question is called: 128 random bits, which say nothing of the question.
 */
export const QuestionNumber = Schema.String.check(
  Schema.isPattern(/^q_[\da-f]{32}$/u)
);

/**
 * The service asked the person a question before it does what this call asks for, and it waits under
 * this number: that is not done yet. The same call, made again once they answered, goes on.
 */
export class QuestionOpen extends Schema.TaggedError<QuestionOpen>()(
  "QuestionOpen",
  { number: QuestionNumber, service: Schema.String }
) {
  override get message() {
    return `${this.service} asks the person a question first (number ${this.number}). This isn't done yet.`;
  }
}

/**
 * What connect knows of the service names no such tool: an older description, as in the moment after
 * an update before the service's worker has registered its new one. Nothing was done, and asking
 * again a little later is right.
 */
export class ToolNotListed extends Schema.TaggedError<ToolNotListed>()(
  "ToolNotListed",
  { service: Schema.String }
) {
  override get message() {
    return `iii is not ready to do this in ${this.service} yet, as right after an update. Nothing was done: try again in a moment.`;
  }
}

/** What a function that calls tools adds to its failures. */
export const toolFailures = [ToolRefused, QuestionOpen, ToolNotListed] as const;
