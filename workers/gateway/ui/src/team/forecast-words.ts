// The page shows verified counts or a weekly lower bound for each provider.
// Raw usage and timing figures never enter the model.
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

export interface ForecastRow {
  readonly key: string;
  readonly name: string;
  readonly accounts: string;
  readonly now: string;
  readonly added: string | null;
  readonly review: boolean;
  readonly verdict: LabVerdict;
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
const money = (value: number | null) =>
  value === null ? null : `${usd.format(value)} a month`;

const needs = (row: ForecastProviderView) => {
  if (row.quality === "review" && row.exactNotComputed === true) {
    return row.minimumAccounts === undefined
      ? "No weekly minimum available. The exact count was not computed."
      : `Weekly limits alone require at least ${formatCount(row.minimumAccounts)} accounts in total. The exact count was not computed.`;
  }
  if (row.quality !== "ready" || row.required === null) {
    return "Not sized yet";
  }
  const extra = row.additional ?? 0;
  const total = plural(row.required, "account", "accounts");
  return extra > 0 ? `${total} (${extra} more)` : total;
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
    monthAdded:
      !added || added.providers.some((row) => row.exactNotComputed === true)
        ? null
        : money(added.monthEndUsd),
    monthNow:
      !now || now.providers.some((row) => row.exactNotComputed === true)
        ? null
        : money(now.monthEndUsd),
    rows: providers.map((row) => {
      const later = added?.providers.find(
        (entry) => entry.provider === row.provider
      );
      return {
        accounts: `${row.healthy} healthy · ${row.paid} paid`,
        added: later === undefined ? null : needs(later),
        key: row.provider,
        name: forecastName(row, later),
        now: needs(row),
        review:
          (row.quality === "review" && row.exactNotComputed === true) ||
          (later?.quality === "review" && later.exactNotComputed === true),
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
