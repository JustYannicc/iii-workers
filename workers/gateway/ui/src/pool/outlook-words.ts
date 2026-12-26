// The gateway's own forecast in a lab's row: between when and when its accounts run out, worked out
// from how fast they were used in the last 3 hours, the last day and the last week.
import type { capacityRunway } from "../../../src/capacity-contract.ts";
import { plural } from "./summary-format.ts";

type Kind = (typeof capacityRunway.output.Type)["kinds"][number];
export type Outlook = NonNullable<Kind["outlook"]>;
/** An outlook, or why there is none; neither where none is needed, since nothing is left. */
export type Ahead = Pick<Kind, "noOutlook" | "outlook">;
export type Outlooks = ReadonlyMap<string, Ahead>;

/** Why a lab has no forecast, in a sentence behind "No forecast". */
const WHY: Record<NonNullable<Ahead["noOutlook"]>, string> = {
  "account-changed": "An account changed since the last reading.",
  "accounts-unread": "Not every account has been read yet.",
  "not-read-lately": "The accounts were not read lately.",
  "too-little-read":
    "There are too few readings yet. A new gateway needs about 12 hours of them.",
};

const NEW: Ahead = { noOutlook: "too-little-read" };

/** What lies ahead of a lab. One the gateway has no reading of yet is new to it. */
export const aheadOf = (outlooks: Outlooks | undefined, lab: string) =>
  outlooks === undefined ? undefined : (outlooks.get(lab) ?? NEW);

export const whyNoOutlook = (
  { noOutlook, outlook }: Ahead,
  now: number
): string => {
  if (noOutlook !== undefined) {
    return WHY[noOutlook];
  }
  return outlook !== undefined && Date.parse(outlook.validUntil) <= now
    ? WHY["not-read-lately"]
    : "";
};

const HOUR_MS = 3_600_000;

interface OutlookVerdict {
  readonly chip: "Covered" | "May run out" | "Running out";
  readonly text: string;
  readonly tone: "muted" | "ok" | "warn";
}

type When = (at: number) => string;

/** Full hours, outwards: the forecast knows no minutes. */
const span = ({ from = "", to }: Outlook, now: number) => {
  const first = Math.max(now, Math.floor(Date.parse(from) / HOUR_MS) * HOUR_MS);
  return {
    first,
    last:
      to === undefined
        ? undefined
        : Math.ceil(Date.parse(to) / HOUR_MS) * HOUR_MS,
  };
};

/**
 * The words of an outlook, or none once its earliest time is over: then the next reading has to say
 * how it went.
 */
export const outlookVerdict = (
  outlook: Outlook,
  now: number,
  when: When
): OutlookVerdict | undefined => {
  const unread =
    outlook.unread === 0
      ? ""
      : ` ${plural(outlook.unread, "account has", "accounts have")} no reading and ${outlook.unread === 1 ? "counts" : "count"} as unused.`;
  // No reading came since: the page may stay open for hours, and nobody says how it went.
  if (Date.parse(outlook.validUntil) <= now) {
    return undefined;
  }
  if (outlook.status === "lasts") {
    return {
      chip: "Covered",
      text: `Not expected to run out in the next 3 days.${unread}`,
      tone: "ok",
    };
  }
  if (outlook.from === undefined || Date.parse(outlook.from) <= now) {
    return undefined;
  }
  const { first, last } = span(outlook, now);
  const back =
    outlook.backAt === undefined
      ? ""
      : ` First reset after that ${when(Date.parse(outlook.backAt))}.`;
  if (outlook.status === "runs-out" && last !== undefined) {
    return {
      chip: "Running out",
      text: `Expected to run out between ${when(first)} and ${when(last)}.${back}${unread}`,
      tone: "warn",
    };
  }
  const [only, ...others] = outlook.paces;
  const pace =
    others.length === 0 && only !== undefined
      ? `At the pace of the last ${only} hours it runs out around ${when(first)}. Too little was read for more.`
      : `At the busiest recent pace it runs out around ${when(first)}, at a calmer one later or not in the next 3 days.`;
  return { chip: "May run out", text: `${pace}${unread}`, tone: "muted" };
};
