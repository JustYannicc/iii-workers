// watch::forecast: the planner's projection for the gateway's dashboard.
// Everyone who can reach iii is an administrator, so the projection itself
// may be shown. What is held back is decided here, in one place.
import { Effect } from "effect";
import type { Duration } from "effect";
import * as Schema from "effect/Schema";
import {
  forecast,
  ForecastBusy,
  ForecastRefused,
  ForecastUnavailable,
} from "health-contract/forecast";
import {
  ForecastAdditionLimit,
  ForecastReason,
  maxStageSize,
  largeRequests,
  missingMinutes,
  missingNow,
  notVerified,
  quotaReasons,
  severalRequests,
} from "health-contract/forecast-view";
import type { Forecast } from "health-contract/forecast-view";
import { callerIs, EvlogLogger, implement } from "iii-effect";

import type { WatchUnavailable } from "./failure.ts";
import type { ForecastTier } from "./forecast-size.ts";
import { refusedWork } from "./projection.ts";
import { readSlot } from "./read-slot.ts";
import type { Projection } from "./report.ts";

/**
 * Whether the figures derived from measured usage (baseline, demand, weekly
 * and peak gaps, binding time) are published. Next to the usage report's
 * totals an exact figure can let a reader work out what one or two people
 * used, so they are null until that is decided otherwise. This holds back
 * the figures themselves, not everything they shape: `required` at sizes a
 * caller chooses still steps where demand crosses an account, so many sizes
 * asked one after another narrow the demand per person.
 */
export const EXACT_FIGURES = false;

// Deadline for one read, inside the page's 25 seconds.
const DEADLINE: Duration.Input = "20 seconds";

export interface ForecastRequest {
  readonly teamSizes: readonly number[];
  readonly minimumMode?: "only" | "exhausted";
  // Window cutoff for the admitted tier. Null is above the last tier.
  readonly admittedThrough?: number | null;
}

export type ReadForecast<R> = (
  input: ForecastRequest
) => Effect.Effect<Projection, WatchUnavailable, R>;

const unavailable = () =>
  new ForecastUnavailable({ message: "Capacity forecast unavailable" });

const isReason = Schema.is(ForecastReason);

class UnknownReason extends Schema.TaggedError<UnknownReason>()(
  "UnknownReason",
  {}
) {}

type Plan = Projection["stages"][number]["providers"][number];

// Field by field, so nothing the planner adds later reaches the page.
const minimumOf = ({ exactNotComputed, minimumAccounts }: Plan) =>
  exactNotComputed && {
    exactNotComputed: true as const,
    ...(minimumAccounts !== undefined && { minimumAccounts }),
  };
const fewWeeks = "Fewer than two complete comparable periods are available";

// The planner's reason, or what is really behind it.
const causeOf = ({ cause, reason }: Plan, gaps: boolean) => {
  if (
    cause === "disconnected" &&
    (reason === quotaReasons.stale || reason === refusedWork)
  ) {
    return {
      quality: "review" as const,
      reason:
        "Restore disconnected accounts before sizing more capacity" as const,
    };
  }
  if (
    !gaps ||
    (reason !== refusedWork &&
      reason !== fewWeeks &&
      reason !== quotaReasons.stale)
  ) {
    return {};
  }
  if (cause === "unread") {
    return { reason: missingNow };
  }
  return cause === "gap" ? { reason: missingMinutes } : {};
};

const figuresOf = (
  plan: Plan,
  minima: boolean,
  apart: boolean,
  large: boolean,
  gaps: boolean
) => {
  // An older page doesn't know the reason and would refuse the answer.
  if (plan.reason === largeRequests && !large) {
    return {
      additional: null,
      monthlyUsd: null,
      quality: "review" as const,
      reason: notVerified,
      required: null,
    };
  }
  // An older page would take the figures for those of all accounts.
  if (plan.apart !== undefined && !apart) {
    return {
      additional: null,
      monthlyUsd: null,
      quality: "review" as const,
      reason: quotaReasons.unknown,
      required: null,
    };
  }
  return {
    ...(plan.apart !== undefined && { apart: plan.apart }),
    ...(minima && minimumOf(plan)),
    ...(plan.provider === "claude" &&
      plan.quality === "ready" &&
      plan.limitingWeek === "fable" && { limitingWeek: "fable" as const }),
    additional: plan.additional,
    monthlyUsd: plan.monthlyUsd,
    quality: plan.quality,
    required: plan.required,
    ...causeOf(plan, gaps),
  };
};

// What a page got before it knew the reason, and the least beside it.
const withoutLateUse = (given: Plan): Plan => {
  if (given.reason !== severalRequests) {
    return given;
  }
  const { exactNotComputed: _exact, minimumAccounts: _least, ...plan } = given;
  return { ...plan, reason: notVerified };
};

export const published = (
  projection: Projection,
  minima = false,
  apart = false,
  large = false,
  gaps = false,
  several = false
) =>
  Effect.gen(function* publish() {
    const stages: Forecast["stages"][number][] = [];
    for (const stage of projection.stages) {
      const providers: Forecast["stages"][number]["providers"][number][] = [];
      for (const given of stage.providers) {
        const plan = several ? given : withoutLateUse(given);
        if (plan.reason !== null && !isReason(plan.reason)) {
          return yield* new UnknownReason();
        }
        providers.push({
          reason: plan.reason,
          ...figuresOf(plan, minima, apart, large, gaps),
          provider: plan.provider,
          paid: plan.paid,
          healthy: plan.healthy,
          baseline: EXACT_FIGURES ? plan.baseline : null,
          demand: EXACT_FIGURES ? plan.demand : null,
          weeklyGap: EXACT_FIGURES ? plan.weeklyGap : null,
          peakGap: EXACT_FIGURES ? plan.peakGap : null,
          bindingAt: EXACT_FIGURES ? plan.bindingAt : null,
        });
      }
      stages.push({
        headcount: stage.headcount,
        monthEndUsd: stage.monthEndUsd,
        incrementalMonthlyUsd: stage.incrementalMonthlyUsd,
        annualUsd: stage.annualUsd,
        providers,
      });
    }
    return {
      ...(projection.enrollment && { enrollment: projection.enrollment }),
      ...(projection.learningSince !== undefined && {
        learningSince: projection.learningSince,
      }),
      asOf: projection.asOf,
      enrolled: projection.enrolled,
      stages,
    } satisfies Forecast;
  });

const record = (outcome: "ok" | "refused" | "busy" | "unavailable") =>
  Effect.gen(function* logOutcome() {
    const log = yield* EvlogLogger;
    log.set({ forecast: outcome });
  });

const outcomeOf = (failure: { readonly _tag: string }) => {
  if (
    failure._tag === "ForecastRefused" ||
    failure._tag === "ForecastAdditionLimit"
  ) {
    return "refused";
  }
  return failure._tag === "ForecastBusy" ? "busy" : "unavailable";
};

// The wide event carries only the outcome: never the sizes asked, the
// answer or a failure's words.
export const forecastLive = <R = never, Size = never>(
  read: ReadForecast<R> | undefined,
  deadline: Duration.Input = DEADLINE,
  slot = readSlot(),
  size?: Effect.Effect<ForecastTier | undefined, WatchUnavailable, Size>
) => {
  const once = (
    teamSizes: readonly number[],
    singleAddition = false,
    minima = false,
    apart = false,
    large = false,
    gaps = false,
    several = false
  ) =>
    Effect.gen(function* readOnce() {
      if (read === undefined) {
        return yield* unavailable();
      }
      const tier = size
        ? yield* size.pipe(Effect.mapError(unavailable))
        : undefined;
      const maxAdded =
        singleAddition && teamSizes.length <= 1
          ? tier?.single
          : tier?.cumulative;
      const above =
        maxAdded !== undefined &&
        teamSizes.reduce((total, added) => total + added, 0) > maxAdded;
      const allowMinimum = minima && teamSizes.length <= 1;
      if (above && !allowMinimum) {
        return yield* new ForecastAdditionLimit({
          maxAdded,
          message: "The addition exceeds this pool's forecast limit",
        });
      }
      const maximum = maxAdded ?? maxStageSize;
      const answer = yield* slot.page(
        Effect.suspend(() =>
          read({
            teamSizes,
            ...(minima && {
              minimumMode: above ? ("only" as const) : ("exhausted" as const),
            }),
            ...(size && { admittedThrough: tier?.windows ?? null }),
          })
        ).pipe(
          Effect.flatMap((row) =>
            published(row, minima, apart, large, gaps, several)
          ),
          Effect.mapError(unavailable)
        ),
        new ForecastBusy({
          message: "A capacity forecast is already being read",
        })
      );
      return size
        ? ({
            ...answer,
            maxAdded: maximum,
            ...(allowMinimum && { maxWithMinimum: maxStageSize }),
          } satisfies Forecast)
        : answer;
    });
  return implement(
    forecast,
    ({
      apart,
      gaps,
      largeRequests: large,
      severalRequests: several,
      teamSizes,
      singleAddition,
      minimumAccounts,
    }) =>
      Effect.gen(function* readForPage() {
        const allowed = yield* callerIs((worker) => worker === "gateway");
        if (!allowed) {
          return yield* new ForecastRefused({
            message: "watch::forecast answers the gateway only",
          });
        }
        return yield* once(
          teamSizes,
          singleAddition,
          minimumAccounts,
          apart,
          large,
          gaps,
          several
        ).pipe(
          Effect.timeoutOrElse({
            duration: deadline,
            orElse: () => Effect.fail(unavailable()),
          })
        );
      }).pipe(
        // Translate before iii-effect records the failure in the wide event.
        Effect.catchDefect(() => Effect.fail(unavailable())),
        Effect.tap(() => record("ok")),
        Effect.tapError((failure) => record(outcomeOf(failure)))
      )
  );
};

export const offlineForecast = forecastLive(undefined);
