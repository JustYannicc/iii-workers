/* oxlint-disable complexity -- preserve the verdict order from the pool page. */
import type {
  CapacityForecast,
  PoolCapacityHistory,
} from "../../../src/history-contract.ts";
import { leftText } from "../format.ts";
import { labNotTracked, limitsRead } from "../limits.ts";
import { runningLowVerdict } from "../verdict.ts";
import { dateText } from "../when.ts";
import { notEnoughUseText, refusalText, waitingFor } from "./enough-history.ts";
import type { DisplayFormat } from "./moments.ts";
import { outlookVerdict, whyNoOutlook } from "./outlook-words.ts";
import type { Ahead } from "./outlook-words.ts";
import type { Result, PoolUsageSummaryResult } from "./pool-types.ts";
import { plural } from "./summary-format.ts";
import { forecastFor } from "./summary-insights.ts";
import type { WeeklyShortfall } from "./weekly-shortfall.ts";

// The verdict in each lab's row of "Do we have enough accounts?". It is read from the capacity
// forecast, the current readings, and the usage forecast's "too little use" rule.

const weekSeconds = 604_800;
const fiveHourSeconds = 18_000;
const hourMs = 3_600_000;
const dayMs = 24 * hourMs;

export type VerdictChip =
  | "Tight"
  | "Running low"
  | "Running out"
  | "May run out"
  | "Covered"
  | "Sign in"
  | "Learning"
  | "Not enough use"
  | "Not tracked"
  | "No forecast"
  | "Unavailable";

export interface LabVerdict {
  readonly chip: VerdictChip;
  readonly tone: "ok" | "warn" | "muted";
  /** The bold first sentence beside the chip, when there is one to say. */
  readonly title: string | null;
  readonly text: string;
  readonly reason?: string;
}

/** What the weekly figure knows: a share over the accounts it counts, and how many it can't. */
export interface WeeklyFacts {
  readonly left: number;
  readonly of: number;
  readonly share: number;
  readonly resetAt: string | null;
  /** Serving accounts with no weekly reading since their window last reset. */
  readonly unread: number;
}

const noEstimate = {
  "mixed-plans": "Plans differ, so no estimate.",
  "unknown-plan": "Plan unknown, so no estimate.",
  "uncertain-allowances": "Accounts may share a limit, so no estimate.",
  refreshing: "Refreshing accounts…",
  failed: "Couldn’t refresh accounts.",
  incomplete: "No complete weekly reading.",
  "too-early": "",
  "quota-left": "",
};

const forecastsOf = (
  history: PoolCapacityHistory,
  lab: string,
  seconds: number
) =>
  history.forecasts.filter(
    (entry) => entry.provider === lab && entry.windowSeconds === seconds
  );

const horizonDays = (forecast: CapacityForecast, to: number) => {
  const last = forecast.points.at(-1);
  return last === undefined
    ? null
    : Math.max(1, Math.round((last.at + hourMs - to) / dayMs));
};

/**
 * - Tight: a forecast projects a run-out, or every serving account read 0 left this week.
 * - Running out, May run out: the gateway's own outlook, by all of its paces or by some.
 * - Covered: every weekly forecast for the lab is estimated and projects no run-out.
 * - Not enough use: no estimate, and the usage forecast says the lab is too little used.
 * - Unavailable: a forecast exists but its own state says an input is missing, the limits
 *   couldn't be read at all, or accounts that couldn't be read could still decide the answer.
 * - Not tracked: the gateway does not track this lab's limits, so no figure is on its way.
 * - No forecast: nothing failed; this gateway has no forecast to give.
 * - Learning: too few completed weeks yet, with how many more.
 */
export const labVerdict = function labVerdict(input: {
  lab: string;
  shortfall: WeeklyShortfall;
  /** The lab's product name for the history sentence, e.g. "Claude". */
  name: string;
  weekly: WeeklyFacts | null;
  readings?: Parameters<typeof runningLowVerdict>[0];
  /** Null when there is no forecast to give, which is no failure. */
  capacity: Result<PoolCapacityHistory | null> | undefined;
  summary: PoolUsageSummaryResult | undefined;
  display: DisplayFormat;
  /** The gateway's own outlook, read in this visit, or why it has none. */
  ahead?: Ahead | undefined;
  /** The usage read failed, so no capacity read will follow it. */
  failed: boolean;
  /** The page's clock: a run-out already past is the last reading's expectation, not a fact. */
  now: number;
  /**
   * Serving accounts withheld on this load because a read it needed failed. They may well have
   * room, so no answer that rests on their figures can be given for this load.
   */
  unreadable?: number;
  /** Serving accounts with no weekly reading, failed reads among them, when `weekly` is null. */
  unread?: number;
}): LabVerdict | null {
  const { ahead = {}, lab, weekly, capacity, summary } = input;
  const whenText = (at: string | number) =>
    dateText(at, input.display.timeZone);
  const unreadable = input.unreadable ?? 0;
  const unread = weekly?.unread ?? input.unread ?? unreadable;
  // No "just now": nothing re-reads on a timer, so this can stay on screen long after the check.
  const lost =
    unreadable === 0
      ? null
      : `${plural(unreadable, "account", "accounts")} couldn't be read on the last check`;
  const history = refusalText(summary, lab, input.name);
  const withHistory = (text: string) =>
    [text, lost === null ? null : `${lost}.`, history]
      .filter((part): part is string => part !== null && part !== "")
      .join(" ");
  // Only "every serving account read 0 left" rests on the figures this page reads. Every other
  // answer is the pool's forecast, made from the pool's own readings, which this viewer's reads
  // never change. So failed reads leave the answer unknown while that one could still be it
  // (nothing else is unread, and every serving account that was read has 0 left), unless the
  // forecast's own answer is Tight as well.
  const unknown: LabVerdict | null =
    unreadable > 0 &&
    unread === unreadable &&
    (weekly === null || weekly.left === 0)
      ? {
          chip: "Unavailable",
          tone: "muted",
          title: null,
          text: [`${lost}, so ${input.name}'s answer isn't known.`, history]
            .filter((part): part is string => part !== null)
            .join(" "),
        }
      : null;
  if (
    weekly !== null &&
    weekly.unread === 0 &&
    weekly.of > 0 &&
    weekly.left === 0
  ) {
    const { shortfall } = input;
    const back =
      weekly.resetAt === null ? "" : `Back ${whenText(weekly.resetAt)}.`;
    return {
      chip: "Tight",
      tone: "warn",
      title: "Weekly limit used up.",
      text: withHistory(
        "count" in shortfall
          ? `At this week’s pace, about ${plural(shortfall.count, "more account", "more accounts")} until ${whenText(shortfall.until)}.`
          : [back, noEstimate[shortfall.reason]].filter(Boolean).join(" ")
      ),
    };
  }
  const said =
    ahead.outlook === undefined || unreadable > 0
      ? undefined
      : outlookVerdict(ahead.outlook, input.now, whenText);
  const outlook: LabVerdict | undefined = said && {
    ...said,
    reason: said.text,
    text: withHistory(said.text),
    title:
      weekly === null
        ? null
        : `${leftText(weekly.share * 100)} of the weekly limit left.`,
  };
  const warning =
    input.readings === undefined
      ? null
      : runningLowVerdict(input.readings, whenText);
  const blocked = input.readings?.blocked;
  const resting =
    blocked === undefined
      ? 0
      : blocked.cooling + blocked.refused + blocked.usedUp;
  // Where nobody can serve now, that is the news, and the days to come stand beside it.
  const isNow = resting > 0 && resting === input.readings?.serving;
  if (outlook?.chip === "Running out" && !isNow) {
    return resting > 0 && warning !== null
      ? { ...outlook, text: `${outlook.text} ${warning.reason}.` }
      : outlook;
  }
  if (warning !== null) {
    return outlook === undefined || outlook.chip === "Covered"
      ? warning
      : { ...warning, text: `${warning.text} ${outlook.reason}` };
  }
  if (outlook !== undefined) {
    return outlook;
  }
  if (!limitsRead(lab)) {
    return {
      chip: "Not tracked",
      tone: "muted",
      title: null,
      text: withHistory(labNotTracked),
    };
  }
  const limitsUnread: LabVerdict = {
    chip: "Unavailable",
    tone: "muted",
    title: null,
    text: "Limits couldn't be read just now.",
  };
  if (capacity === undefined) {
    return input.failed ? (unknown ?? limitsUnread) : null;
  }
  if (!capacity.ok) {
    // Only the forecast failed: the limits were read, so say what they show and leave the
    // forecast's answer out, instead of claiming the limits could not be read.
    if (unknown === null && weekly !== null && unreadable === 0) {
      return {
        chip: "Unavailable",
        tone: "muted",
        title: `${leftText(weekly.share * 100)} of the weekly limit left.`,
        text: withHistory("The forecast couldn't be worked out just now."),
      };
    }
    return unknown ?? limitsUnread;
  }
  if (capacity.value === null && unknown === null) {
    return {
      chip: "No forecast",
      tone: "muted",
      title:
        weekly === null || unreadable > 0
          ? null
          : `${leftText(weekly.share * 100)} of the weekly limit left.`,
      text: withHistory(
        [
          weekly === null ? "No weekly reading yet." : "",
          whyNoOutlook(ahead, input.now),
        ]
          .filter(Boolean)
          .join(" ")
      ),
    };
  }
  if (capacity.value === null) {
    return unknown;
  }
  // A lab-wide share would rest on the accounts that couldn't be read.
  const left =
    weekly === null || unreadable > 0
      ? null
      : `${leftText(weekly.share * 100)} of the weekly limit left.`;
  const week = forecastsOf(capacity.value, lab, weekSeconds);
  const short = forecastsOf(capacity.value, lab, fiveHourSeconds);
  const [runOut] = [...week, ...short]
    .flatMap((entry) =>
      entry.status === "estimated" && entry.runsOutAt !== null
        ? [
            {
              at: entry.runsOutAt,
              fiveHour: entry.windowSeconds === fiveHourSeconds,
            },
          ]
        : []
    )
    .toSorted((a, b) => a.at - b.at);
  if (runOut) {
    const when = whenText(runOut.at);
    const passed = runOut.at <= input.now;
    const five = runOut.fiveHour;
    const reason = passed
      ? `${five ? "The 5-hour limit was expected" : "Expected"} to run out ~${when} by the last reading; not confirmed.`
      : `${five ? "The 5-hour limit is projected" : "Projected"} to run out ~${when}.`;
    return {
      chip: "Tight",
      tone: "warn",
      title: left,
      reason,
      text: withHistory(reason),
    };
  }
  if (unknown !== null) {
    return unknown;
  }
  const [firstWeekly] = week;
  if (
    firstWeekly !== undefined &&
    week.every((entry) => entry.status === "estimated")
  ) {
    const days = horizonDays(firstWeekly, capacity.value.to);
    return {
      chip: "Covered",
      tone: "ok",
      title: left,
      text: withHistory(
        days === null
          ? "No run-out projected."
          : `No run-out projected in the next ${plural(days, "day", "days")}.`
      ),
    };
  }
  const usage = summary && forecastFor(summary.forecasts, lab, "requests");
  if (
    usage?.status === "unavailable" &&
    usage.reason === "insufficient-use" &&
    summary
  ) {
    return {
      chip: "Not enough use",
      tone: "muted",
      title: null,
      text: withHistory(notEnoughUseText(summary, lab)),
    };
  }
  const waiting = waitingFor(week);
  if (week.some((entry) => entry.status !== "learning")) {
    return {
      chip: "Unavailable",
      tone: "muted",
      title: null,
      text: withHistory(waiting),
    };
  }
  return {
    chip: "Learning",
    tone: "muted",
    title: null,
    text: withHistory(waiting),
  };
};
