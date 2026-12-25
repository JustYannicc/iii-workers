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
  readonly review: { readonly reason: string; readonly short: boolean } | null;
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

const refused = "Blocked work is not quantified";
export const missed =
  "Some requests were refused or may be missing from the record";

const weekly = (row: ForecastProviderView) =>
  row.quality === "review" && row.exactNotComputed === true;

const needs = (row: ForecastProviderView): ForecastCell => {
  if (weekly(row)) {
    return row.minimumAccounts === undefined
      ? null
      : { minimum: formatCount(row.minimumAccounts) };
  }
  if (row.reason === refused) {
    return null;
  }
  if (row.quality !== "ready" || row.required === null) {
    return { text: "Not sized yet" };
  }
  const extra = row.additional ?? 0;
  const total = plural(row.required, "account", "accounts");
  return { text: extra > 0 ? `${total} (${extra} more)` : total };
};

const reviewReason = (
  current: ForecastProviderView,
  later?: ForecastProviderView
) => {
  if (current.reason === refused) {
    if (current.minimumAccounts !== undefined) {
      return `${missed}, so this is a minimum.`;
    }
    return later?.minimumAccounts === undefined
      ? `${missed}. The measured use does not establish a minimum.`
      : `${missed}. Only the larger team has a proven minimum.`;
  }
  const partial = weekly(current) ? current : later;
  if (partial && weekly(partial)) {
    return partial.reason ?? "Team too large for an exact answer.";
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
  // Accounts that are paid for and needed, but do not work now.
  const out = Math.min(row.paid, row.required) - row.healthy;
  if (extra > 0) {
    return {
      chip: "Tight",
      text: `Current enrolment needs ${plural(row.required, "account", "accounts")}; the pool pays for ${row.paid}${out > 0 ? `, and ${row.healthy} work now` : ""}.`,
      title: `Needs ${plural(extra, "more account", "more accounts")}`,
      tone: "warn",
    };
  }
  if (out > 0) {
    return {
      chip: "Sign in",
      text: `${plural(row.required, "account covers", "accounts cover")} current enrolment once ${out} ${out === 1 ? "is" : "are"} signed in.`,
      title: null,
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
const month = (stage: ForecastView["stages"][number] | undefined) => {
  if (!stage || stage.providers.some((row) => row.exactNotComputed === true)) {
    return null;
  }
  return stage.monthEndUsd === null &&
    stage.providers.length > 0 &&
    stage.providers.every((row) => row.quality === "ready")
    ? "monthly cost unknown"
    : money(stage.monthEndUsd);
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
    monthAdded: month(added),
    monthNow: month(now),
    rows: providers.map((row) => {
      const later = added?.providers.find(
        (entry) => entry.provider === row.provider
      );
      const reason = reviewReason(row, later);
      return {
        accounts: `${row.healthy} healthy · ${row.paid} paid`,
        added: later === undefined ? null : needs(later),
        key: row.provider,
        name: forecastName(row, later),
        now: needs(row),
        review:
          reason === null
            ? null
            : {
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
