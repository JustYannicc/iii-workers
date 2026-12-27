// What the Health panel draws, and nothing else: per provider its availability level, account
// counts and next reset; health incidents in fixed words, without times. No capacity figure
// reaches the panel, whatever the view carries: the model below has no field for one, so no slot,
// placeholder or age can tell a viewer such a number exists.
import { healthLevel } from "health-contract/view";

import type {
  IncidentView,
  ProviderView,
  StatusView,
} from "../../../src/team/panels-contract.ts";
import type { Tone } from "../account-state.ts";
import { plural, providerName, whenText } from "../format.ts";
import { readerFormat } from "../pool/moments.ts";
import type { DisplayFormat } from "../pool/moments.ts";

interface LevelWords {
  readonly label: string;
  readonly tone: Tone;
  readonly detail?: string;
}

const LEVELS: Readonly<Record<ProviderView["level"], LevelWords>> = {
  exhausted: {
    label: "Exhausted",
    tone: "warn",
    detail:
      "Recent readings showed no capacity left or projected it would run out within a minute.",
  },
  limited: {
    label: "Limited",
    tone: "warn",
    detail: "Some Claude models may still work as a last resort.",
  },
  ok: { label: "Available", tone: "ok" },
  tight: { label: "Tight", tone: "warn" },
  unknown: {
    label: "Unknown",
    tone: "muted",
    detail:
      "There is no confirmed capacity reading. A new pool needs two quarter hours in a row.",
  },
};

const INCIDENTS: Readonly<Record<IncidentView["kind"], string>> = {
  disconnected: "Disconnected",
  heartbeat: "No heartbeat",
  readings: "Quota readings unavailable",
};

/** The availability level, the one capacity signal the panel shows. */
export const levelOf = (level: string) => LEVELS[healthLevel(level)];

/** What the panel may read of a provider: no exact capacity figure is among it. */
export type ShownProvider = Pick<
  ProviderView,
  | "adminDisconnected"
  | "healthy"
  | "level"
  | "nextResetAt"
  | "paid"
  | "paidUsage"
  | "provider"
>;

const accountsLine = (
  { adminDisconnected, healthy, nextResetAt, paid, paidUsage }: ShownProvider,
  display: DisplayFormat
) => {
  const accounts = `${healthy} of ${paid} healthy`;
  const line =
    nextResetAt === null
      ? accounts
      : `${accounts}, next reset ${whenText(nextResetAt, display)}`;
  // An account that is out on purpose is said once per provider, never which or how many.
  return [
    line,
    ...(adminDisconnected === true ? ["Disconnected by an administrator"] : []),
    ...(paidUsage === true
      ? ["Left out, since use beyond the plan would be paid"]
      : []),
  ].join(" · ");
};

export interface ProviderLines {
  readonly name: string;
  readonly level: LevelWords;
  /** Its accounts, and its next reset when the source publishes one: windows that start on first
   * use have none. */
  readonly line: string;
}

export const providerLines = (
  provider: ShownProvider,
  display: DisplayFormat = readerFormat
): ProviderLines => ({
  level: levelOf(provider.level),
  line: accountsLine(provider, display),
  name: providerName(provider.provider),
});

/** An incident without its times: what and where, and how bad. */
export const incidentText = ({ kind, provider }: IncidentView) =>
  `${INCIDENTS[kind]} · ${providerName(provider)}`;

export interface IncidentLine {
  readonly key: string;
  readonly text: string;
  readonly severity: { readonly label: string; readonly tone: Tone };
}

export interface HealthModel {
  readonly providers: readonly (ProviderLines & { readonly key: string })[];
  readonly incidents: readonly IncidentLine[];
}

/** Everything the Health panel draws for `view`. */
export const healthModel = (
  view: {
    readonly providers: readonly ShownProvider[];
    readonly incidents: StatusView["incidents"];
    readonly unmeasured?: StatusView["unmeasured"];
  },
  display: DisplayFormat = readerFormat
): HealthModel => ({
  incidents: view.incidents.map((incident, index) => ({
    key: `${index}:${incident.kind}:${incident.provider}`,
    severity:
      incident.severity === "critical"
        ? { label: "Critical", tone: "warn" }
        : { label: "Warning", tone: "muted" },
    text: incidentText(incident),
  })),
  providers: [
    ...view.providers.map((provider) => ({
      ...providerLines(provider, display),
      key: provider.provider,
    })),
    ...(view.unmeasured ?? []).map(({ provider, slots }) => ({
      key: provider,
      name:
        provider === "google-ultra" ? "Google Ultra" : providerName(provider),
      line: plural(slots, "slot", "slots"),
      level: { label: "Not measured", tone: "muted" as const },
    })),
  ],
});
