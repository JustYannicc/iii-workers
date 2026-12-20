// What the Health panel says for each figure. A figure that is withheld and one that has no data
// arrive alike, as null, and read alike, as Unavailable, which a zero never reads as.
import type {
  IncidentView,
  ProviderView,
} from "../../../src/team/panels-contract.ts";
import type { Tone } from "../account-state.ts";
import { providerName, whenText } from "../format.ts";
import { readerFormat } from "../pool/moments.ts";
import type { DisplayFormat } from "../pool/moments.ts";

export const UNAVAILABLE = "Unavailable";

const LEVELS: Readonly<
  Record<ProviderView["level"], { readonly label: string; readonly tone: Tone }>
> = {
  exhausted: { label: "Exhausted", tone: "warn" },
  ok: { label: "Available", tone: "ok" },
  tight: { label: "Tight", tone: "warn" },
  unknown: { label: "Unknown", tone: "muted" },
};

const INCIDENTS = new Map([
  ["budget", "Budget"],
  ["capacity", "Capacity"],
  ["disconnected", "Disconnected"],
  ["failures", "Failures"],
  ["heartbeat", "No heartbeat"],
  ["quota", "Quota"],
  ["readings", "No readings"],
  ["reserve", "Reserve"],
]);

/** The availability level, the one figure always shown for a provider. */
export const levelOf = (level: ProviderView["level"]) => LEVELS[level];

export const accountsText = ({ healthy, paid }: ProviderView) =>
  `${healthy} healthy · ${paid} paid`;

/** A figure that may be withheld: its words, or Unavailable when it is null. */
export const figureText = <A>(
  value: A | null,
  words: (present: A) => string
): string => (value === null ? UNAVAILABLE : words(value));

export const amountText = (amount: number, unit: string | null) => {
  const figure = new Intl.NumberFormat(readerFormat.locale, {
    maximumFractionDigits: 1,
  }).format(amount);
  return unit === null ? figure : `${figure} ${unit}`;
};

export interface ProviderLines {
  readonly name: string;
  readonly level: { readonly label: string; readonly tone: Tone };
  readonly accounts: string;
  readonly nextReset: string;
  readonly deficit: string;
  readonly exhaustion: string;
  /** How old the exact figures are; absent when there are none. */
  readonly asOf: string | null;
}

export const providerLines = (
  provider: ProviderView,
  display: DisplayFormat = readerFormat
): ProviderLines => ({
  accounts: accountsText(provider),
  asOf:
    provider.exactAt === null
      ? null
      : `as of ${whenText(provider.exactAt, display)}`,
  deficit: figureText(provider.deficit, (amount) =>
    amountText(amount, provider.unit)
  ),
  exhaustion: figureText(provider.exhaustionAt, (at) => whenText(at, display)),
  level: levelOf(provider.level),
  name: providerName(provider.provider),
  nextReset: figureText(provider.nextResetAt, (at) => whenText(at, display)),
});

/** An incident without its times: what and where, and how bad. */
export const incidentText = ({ kind, provider }: IncidentView) =>
  `${INCIDENTS.get(kind) ?? kind} · ${providerName(provider)}`;
