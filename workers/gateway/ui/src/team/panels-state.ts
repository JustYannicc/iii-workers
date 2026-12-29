// The team panels' state: what a managed team pool's dashboard reads, through the gateway alone.
// A gateway not configured for a team pool answers so, and no team panel is drawn.
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { ForecastAdditionLimit } from "health-contract/forecast-view";
import { GaugeRow, gaugeViewSchema } from "health-contract/gauges";
import { ReceivedStatusView } from "health-contract/view";

import {
  ForecastRetry,
  GaugeRetry,
  teamClaudeWeeks,
  TeamNotConfigured,
  teamForecast,
  teamGauges,
  teamHealth,
  teamPool,
  teamTools,
  teamUsage,
} from "../../../src/team/panels-contract.ts";
import { freshRead } from "./fresh-read.ts";
import type { Panel } from "./fresh-read.ts";

// A newer gateway may know another reason. Keep the row and its observation
// time, but only show reasons the page recognises.
const [, unavailable] = GaugeRow.members;
const pageRow = Schema.Union([
  GaugeRow,
  Schema.Struct({ ...unavailable.fields, reason: Schema.String }),
]);
export type PageGauge = typeof pageRow.Type;
const pageGauges = gaugeViewSchema(pageRow);
export type PageGauges = typeof pageGauges.Type;

export const gauges = freshRead(
  {
    ...teamGauges,
    output: pageGauges,
    json: { ...teamGauges.json, output: pageGauges },
  },
  {
    accounts: true,
    apart: true,
    bounds: true,
    gaps: true,
    largeRequests: true,
    live: true,
    severalRequests: true,
    speed: true,
    subscriptions: true,
  },
  (failure) => failure instanceof TeamNotConfigured,
  "manual",
  (failure) => (failure instanceof GaugeRetry ? failure.reason : undefined),
  {}
);

export const gaugeRetryText = (
  failure: Extract<Panel<never>, { kind: "failed" }>
) => {
  if (failure.busy) {
    return "The capacity planner is busy. Try again in a moment.";
  }
  return failure.timedOut
    ? "The capacity check took too long. Try again."
    : "Couldn’t read projected capacity.";
};

export const health = freshRead(
  {
    ...teamHealth,
    output: ReceivedStatusView,
    json: { ...teamHealth.json, output: ReceivedStatusView },
  },
  {},
  (failure) => failure instanceof TeamNotConfigured
);

export const weeklyLimits = freshRead(
  teamClaudeWeeks,
  {},
  (failure) => failure instanceof TeamNotConfigured
);

/** How long a reading holds, and how far the browser's clock may be behind the pool's. */
const WEEKS_HOLD_MS = 120_000;
const CLOCKS_APART_MS = 10_000;

export const claudeWeeks = {
  retry: weeklyLimits.retry,
  panel: Atom.make((get): Panel<typeof teamClaudeWeeks.output.Type> => {
    const panel = get(weeklyLimits.panel);
    if (panel.kind !== "shown") {
      return panel;
    }
    const delay = panel.value.expiresAt - Date.now();
    if (delay <= 0 || delay > WEEKS_HOLD_MS + CLOCKS_APART_MS) {
      return { kind: "failed", timedOut: false };
    }
    const timer = setTimeout(() => {
      get.refreshSelf();
    }, delay);
    get.addFinalizer(() => {
      clearTimeout(timer);
    });
    return panel;
  }),
};

export const tools = freshRead(
  teamTools,
  {},
  (failure) => failure instanceof TeamNotConfigured
);

const readiness = freshRead(
  teamPool,
  {},
  (failure) => failure instanceof TeamNotConfigured
);

// Recheck a successful snapshot while the tab stays open. A failed read
// leaves Try again in place, and an unconfigured gateway has no timer.
export const POOL_REFRESH_MS = 30_000;
export const pool = {
  retry: readiness.retry,
  panel: Atom.make((get) => {
    const panel = get(readiness.panel);
    if (panel.kind === "shown") {
      const timer = setTimeout(() => {
        get.set(readiness.retry, undefined);
      }, POOL_REFRESH_MS);
      get.addFinalizer(() => {
        clearTimeout(timer);
      });
    }
    return panel;
  }),
};

export type UsageDays = typeof teamUsage.input.Type.days;
export type UsageReport = typeof teamUsage.output.Type;
export const usageDays = Atom.make<UsageDays>(90);

// Even returning to a previously selected range starts a new read.
export const usageRead = Atom.make((get) =>
  freshRead(
    teamUsage,
    { days: get(usageDays) },
    (failure) => failure instanceof TeamNotConfigured
  )
);

/**
 * Whether a panel is reading again after it was on the page. It keeps its heading then, so the
 * page below stays where it is. A first read draws nothing: the gateway may serve no team pool.
 */
const readingAgain = (kind: Atom.Atom<Panel<unknown>["kind"]>) => {
  const seen = Atom.make((get): boolean =>
    get(kind) === "reading"
      ? Option.getOrElse(get.self<boolean>(), () => false)
      : get(kind) !== "unavailable"
  );
  return Atom.make((get) => get(seen) && get(kind) === "reading");
};
export const poolAgain = readingAgain(Atom.make((get) => get(pool.panel).kind));
export const healthAgain = readingAgain(
  Atom.make((get) => get(health.panel).kind)
);
export const toolsAgain = readingAgain(
  Atom.make((get) => get(tools.panel).kind)
);
export const usageAgain = readingAgain(
  Atom.make((get) => get(get(usageRead).panel).kind)
);

// The forecast for current enrolment, and for one addition of people the administrator asks for
// (0: none). Each addition is its own read, so an answer shown is always for the size asked.
export const forecastAdded = Atom.make(0);
// An atom holds each read: a family keeps a member only while something else does, and a page on
// screen holds its atoms, never a plain object around them.
export const forecastFor = Atom.family((added: number) =>
  Atom.make(
    freshRead(
      teamForecast,
      {
        apart: true,
        gaps: true,
        largeRequests: true,
        minimumAccounts: true,
        severalRequests: true,
        singleAddition: true,
        teamSizes: added === 0 ? [] : [added],
      },
      (failure) => failure instanceof TeamNotConfigured,
      [],
      (failure) => {
        if (failure instanceof ForecastAdditionLimit) {
          return { maxAdded: failure.maxAdded };
        }
        return failure instanceof ForecastRetry ? failure.reason : undefined;
      }
    )
  )
);
