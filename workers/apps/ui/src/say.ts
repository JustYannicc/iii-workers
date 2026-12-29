// What the page says about counts, times, what a tool does and why something asked for did not happen.
import { ranUnwritten } from "iii-effect/client";
import { CallFailed } from "iii-effect/contract";

import {
  ChangedMeanwhile,
  NoSuchAutomation,
  NotAllowedHere,
  NotStarted,
} from "../../src/page-contracts.ts";
import type { Acts, AppSummary, Tool } from "../../src/shapes.ts";
import type { Run } from "./state.ts";

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** What an app has, leaving out what it has none of: "7 tools · 1 schedule". */
export const countsOf = ({ counts }: AppSummary): string =>
  [
    { count: counts.tools, one: "tool" },
    { count: counts.schedules, one: "schedule" },
    {
      count: counts.web_addresses,
      many: "web addresses",
      one: "web address",
    },
    { count: counts.reactions, one: "reaction" },
    { count: counts.events, one: "event" },
  ]
    .flatMap(({ count, many, one }) =>
      count === 0 ? [] : [plural(count, one, many)]
    )
    .join(" · ");

const ACTS: Readonly<Record<Acts, string>> = {
  acts_physically: "Acts in the real world",
  administers: "Changes the whole setup",
  deletes_for_good: "Deletes for good",
  nobody_else: "Changes your own things",
  sends: "Sends as you",
  sends_to_person: "Tells you something",
  spends: "Spends your money",
};

/** What a tool does in the person's name, when the app says. */
export const actsOf = ({ acts, only_reads }: Tool): string | undefined => {
  if (only_reads) {
    return "Only looks";
  }
  return acts === undefined ? undefined : ACTS[acts];
};

/** A time as the person's own clock and language write it. */
export const timeOf = (at: number): string =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(at);

/** What stands where the automations will be: how to get a first one, where one can be built. */
export const noneYet = (canBuild: boolean | undefined): string => {
  if (canBuild === undefined) {
    return "None yet.";
  }
  return canBuild
    ? "None yet. Describe one in a chat, such as “Every weekday at 8, send me my calendar for the day”."
    : "None yet. Building automations comes with a later update.";
};

/** How a run stands. */
export const RUN_STATES: Readonly<Record<Run["state"], string>> = {
  done: "Done",
  failed: "Failed",
  running: "Running",
  starting: "Starting",
  stopped: "Stopped",
  waitingForYou: "Waiting for you",
};

/** When an automation last ran and what came of it, in one line. */
export const lastRunOf = ({ lastRun }: Pick<AppSummary, "lastRun">): string => {
  if (lastRun === undefined) {
    return "Has not run yet";
  }
  const { startedAt, state, why } = lastRun;
  const how = RUN_STATES[state];
  return `Last run ${timeOf(startedAt)}: ${how}${why === undefined ? "" : `. ${why}`}`;
};

/** Why something asked for did not happen, for the person who asked. */
export const whyNot = (failure: Error | undefined): string => {
  if (failure instanceof NoSuchAutomation) {
    return "This automation is no longer here.";
  }
  if (failure instanceof ChangedMeanwhile) {
    return "It was changed somewhere else at the same moment. Try again.";
  }
  if (failure instanceof NotAllowedHere) {
    return failure.message;
  }
  if (failure instanceof NotStarted) {
    return failure.reason === "tooMany"
      ? "It started too often within an hour. It may be starting itself."
      : "It already ran for this.";
  }
  // It ran, and only its answer was lost or could not be read here: started once more, an automation
  // would run twice.
  if (
    failure instanceof CallFailed &&
    (ranUnwritten(failure) || failure.code === "invalid_output")
  ) {
    return "This may have gone through, but its answer couldn't be read. Look before you try again.";
  }
  return "iii did not answer. Try again.";
};
