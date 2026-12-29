// The page shows verified counts or a weekly lower bound for each provider.
// Raw usage and timing figures never enter the model.
import {
  largeRequests,
  missingMinutes,
  missingNow,
  severalRequests,
} from "health-contract/forecast-view";

import type {
  ForecastProviderView,
  ForecastView,
} from "../../../src/team/panels-contract.ts";
import { providerName } from "../format.ts";
import type { LabVerdict } from "../pool/enough-verdict.ts";
import { formatMoment } from "../pool/moments.ts";
import { formatCount, plural } from "../pool/summary-format.ts";

export const enrollmentMessage = {
  empty: "No team members are enrolled yet.",
  unobserved: "No enrollment data for this period yet.",
  unverified:
    "Enrollment history could not be verified. Check the directory and backups before using pools admin rebaseline-enrollment.",
} as const;

export const learningMessage = (since: number) =>
  `Learning since ${formatMoment(since)} · needs two complete weeks.`;

export type ForecastCell =
  | { readonly text: string }
  | { readonly minimum: string }
  | null;

export interface ForecastRow {
  readonly key: string;
  readonly name: string;
  readonly accounts: string;
  readonly now: ForecastCell;
  readonly added: ForecastCell;
  readonly review: {
    readonly reason: string;
    readonly short: boolean;
    /** What the row says when nothing is known to be short. */
    readonly chip: string;
  } | null;
  readonly verdict: LabVerdict;
  /** What the counts leave out. */
  readonly note: string | null;
}

export interface ForecastModel {
  readonly enrollmentNotice: string | null;
  readonly learning: string | null;
  /** People enrolled now, as the planner counts them. */
  readonly enrolled: string | null;
  /** The headcount of the asked stage, when one was asked. */
  readonly addedHeadcount: number | null;
  readonly rows: readonly ForecastRow[];
  readonly monthNow: string | null;
  readonly monthAdded: string | null;
}

const usd = new Intl.NumberFormat("en-US", {
  currency: "USD",
  maximumFractionDigits: 0,
  style: "currency",
});
const money = (value: number | null, prefix: string) =>
  value === null ? null : `${prefix}${usd.format(value)} a month`;

/** The accounts that the figures leave out, for the forecast and the dial. */
export const keptApart = (apart: number) =>
  `${plural(apart, "account", "accounts")} kept apart, because ${apart === 1 ? "it" : "they"} had no weekly limit at some time in the last 36 days. The figures leave out ${apart === 1 ? "its" : "their"} quota and use, and hold while ${apart === 1 ? "it goes" : "they go"} on doing ${apart === 1 ? "its" : "their"} share.`;

/** Claude's number holds for today's team. For a larger one it can be off either way. */
const estimated = (row?: ForecastProviderView) =>
  row?.provider === "claude" &&
  row.quality === "ready" &&
  row.required !== null;

const about = (rows: readonly ForecastProviderView[]) =>
  rows.some(estimated) ? "about " : "";

const estimateNote =
  "The number for more people is an estimate, so count at least one account more and look again when half of them are there.";

const apartNote = (now: ForecastProviderView, added?: ForecastProviderView) => {
  if (now.apart === undefined) {
    return null;
  }
  const shown = now.required !== null || now.minimumAccounts !== undefined;
  const note = shown ? keptApart(now.apart) : null;
  const later = added?.apart === undefined ? null : added.reason;
  return [note, later && `${later}.`].filter(Boolean).join(" ") || null;
};

const noteOf = (now: ForecastProviderView, added?: ForecastProviderView) =>
  [apartNote(now, added), estimated(added) && estimateNote]
    .filter(Boolean)
    .join(" ") || null;

const refused = "Blocked work is not quantified";
export const missed =
  "Some requests were refused or may be missing from the record";

/** When a figure held back by missing minutes is whole again: the week of the last
 * one has to close, and four complete ones have to follow. */
export const gapEnds =
  "The usual number is back by itself four to five weeks after the last missing minute.";

// Such an account can need somebody's help, so nothing comes back by itself.
const unreadEnds =
  "Once every account can be read again, the usual number is back after four to five weeks.";

/** The reading stays in the plan until its week is no longer one of the last four. */
export const severalEnds =
  "The usual number is back by itself four to five weeks after the last such reading.";

// Only a minimum can be known then, and why.
const causes = new Map([
  [refused, { ends: "", text: missed }],
  [missingMinutes, { ends: ` ${gapEnds}`, text: missingMinutes }],
  [missingNow, { ends: ` ${unreadEnds}`, text: missingNow }],
]);
const causeOf = ({ reason }: ForecastProviderView) =>
  reason === null ? undefined : causes.get(reason);

const weekly = (row: ForecastProviderView) =>
  row.quality === "review" && row.exactNotComputed === true;

const unplaced = (row?: ForecastProviderView) =>
  row?.reason === severalRequests;

/** The least counts only the week. "At least 1" beside a dozen accounts would read
 * as if one were enough. */
const coversWeek = (row?: ForecastProviderView) =>
  unplaced(row) &&
  row?.minimumAccounts !== undefined &&
  row.minimumAccounts <= row.paid;

const needs = (row: ForecastProviderView, prefix = ""): ForecastCell => {
  if (weekly(row)) {
    return row.minimumAccounts === undefined || coversWeek(row)
      ? null
      : { minimum: formatCount(row.minimumAccounts) };
  }
  if (causeOf(row) || unplaced(row)) {
    return null;
  }
  if (row.quality !== "ready" || row.required === null) {
    return { text: "Not sized yet" };
  }
  // `additional` of a larger team leaves out what today's team already lacks.
  const extra = Math.max(0, row.required - row.paid);
  const total = `${prefix}${plural(row.required, "account", "accounts")}`;
  return { text: extra > 0 ? `${total} (${prefix}${extra} more)` : total };
};

const covered = (what: string) =>
  `The accounts you have cover what ${what}, but that says nothing about the five hours.`;

const unplacedReason = (
  current: ForecastProviderView,
  later?: ForecastProviderView
) => {
  const least = [current, later].some(
    (row) => row?.minimumAccounts !== undefined && !coversWeek(row)
  );
  if (least && coversWeek(current)) {
    return `${severalRequests}. ${covered("today's team needs for the week")} The number for the larger team is a minimum. ${severalEnds}`;
  }
  if (least) {
    return `${severalRequests}, so this is a minimum. ${severalEnds}`;
  }
  return coversWeek(current)
    ? `${severalRequests}. ${covered("the week needs")} ${severalEnds}`
    : `${severalRequests}. The measured use does not establish a minimum. ${severalEnds}`;
};

const reviewReason = (
  current: ForecastProviderView,
  later?: ForecastProviderView
) => {
  if (unplaced(current)) {
    return unplacedReason(current, later);
  }
  if (later && unplaced(later)) {
    return `For the larger team: ${unplacedReason(later)}`;
  }
  const cause = causeOf(current);
  if (cause) {
    const { ends, text } = cause;
    if (current.minimumAccounts !== undefined) {
      return `${text}, so this is a minimum.${ends}`;
    }
    return later?.minimumAccounts === undefined
      ? `${text}. The measured use does not establish a minimum.${ends}`
      : `${text}. Only the larger team has a proven minimum.${ends}`;
  }
  const partial = weekly(current) ? current : later;
  if (partial && weekly(partial)) {
    if (
      partial.reason === largeRequests &&
      partial.minimumAccounts === undefined
    ) {
      return "Large requests within five hours decide how many accounts are enough, so watch the dial.";
    }
    if (partial.reason === largeRequests) {
      return `${largeRequests}.`;
    }
    return partial.reason ?? "Team too large for a full forecast.";
  }
  return null;
};

/** A provider's verdict for current enrolment, in the Enough section's chips. */
export const forecastVerdict = (row: ForecastProviderView): LabVerdict => {
  if (row.quality === "learning") {
    return {
      chip: "Learning",
      text: row.reason ?? "Not enough history to size this yet.",
      title: null,
      tone: "muted",
    };
  }
  if (row.quality === "review" || row.required === null) {
    return {
      chip: "Unavailable",
      text: row.reason ?? "This can't be sized from the readings.",
      title: null,
      tone: "muted",
    };
  }
  const extra = row.additional ?? 0;
  if (extra > 0) {
    return {
      chip: "Tight",
      text: `Current enrolment needs ${plural(row.required, "account", "accounts")}; the pool pays for ${row.paid}.`,
      title: `Needs ${plural(extra, "more account", "more accounts")}`,
      tone: "warn",
    };
  }
  return {
    chip: "Covered",
    text: `${plural(row.required, "account covers", "accounts cover")} current enrolment.`,
    title: null,
    tone: "ok",
  };
};

const forecastName = (
  now: ForecastProviderView,
  added?: ForecastProviderView
) => {
  const name = providerName(now.provider);
  if (now.limitingWeek === "fable") {
    return `${name} · Fable weekly limit`;
  }
  return added?.limitingWeek === "fable"
    ? `${name} · Fable weekly limit with added people`
    : name;
};

/** A stage's monthly cost. Rows that cannot be sized already say why it is missing. */
const month = (
  stage: ForecastView["stages"][number] | undefined,
  prefix = ""
) => {
  if (!stage || stage.providers.some((row) => row.exactNotComputed === true)) {
    return null;
  }
  return stage.monthEndUsd === null &&
    stage.providers.length > 0 &&
    stage.providers.every((row) => row.quality === "ready")
    ? "monthly cost unknown"
    : money(stage.monthEndUsd, prefix);
};

/** The panel's lines from one answer: stage one is now, stage two the asked addition. */
export const forecastModel = (view: ForecastView): ForecastModel => {
  const [now, added] = view.stages;
  const providers = now?.providers ?? [];
  return {
    enrollmentNotice: view.enrollment
      ? enrollmentMessage[view.enrollment]
      : null,
    learning:
      view.learningSince === undefined
        ? null
        : learningMessage(view.learningSince),
    addedHeadcount: added?.headcount ?? null,
    enrolled:
      view.enrolled === null
        ? null
        : plural(view.enrolled, "person enrolled", "people enrolled"),
    monthAdded: month(added, about(added?.providers ?? [])),
    monthNow: month(now),
    rows: providers.map((row) => {
      const later = added?.providers.find(
        (entry) => entry.provider === row.provider
      );
      // Beside an account kept apart, the note says why nothing is sized.
      const reason = reviewReason(
        row,
        later?.apart === undefined ? later : undefined
      );
      return {
        accounts: `${row.healthy} healthy · ${row.paid} paid${row.apart === undefined ? "" : ` · ${row.apart} kept apart`}`,
        added: later === undefined ? null : needs(later, about([later])),
        key: row.provider,
        name: forecastName(row, later),
        note: noteOf(row, later),
        now: needs(row),
        review:
          reason === null
            ? null
            : {
                chip:
                  row.reason === largeRequests ? "Watch the dial" : "Review",
                reason,
                short:
                  row.minimumAccounts !== undefined &&
                  row.minimumAccounts > row.paid,
              },
        verdict: forecastVerdict(row),
      };
    }),
  };
};

export const addedPeople = (text: string, maximum: number): number | null => {
  const value = Number(text.trim());
  return Number.isInteger(value) && value >= 1 && value <= maximum
    ? value
    : null;
};
