// The usage history as one reading: its status, and the overview, the forecast and, by model, the
// models of one window. The window ends at the moment of the reading, so no part of it is of use to
// the next one, and only the whole is kept for the person's next visit.
import { errorMessage } from "@iii-dev/console-ui/format";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import type { Visit } from "iii-effect-ui";
import { call } from "iii-effect/client";
import type { CallOptions } from "iii-effect/client";
import type { FunctionSpec } from "iii-effect/contract";

import {
  historyStatus,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../../../src/history-contract.ts";
import type {
  HistoryStatus,
  UsageForecastResult,
  UsageOverview,
  UsageSeries,
} from "../../../src/history-contract.ts";
import { fromBefore, noAnswer } from "../old-figures.ts";
import type { Result } from "./pool-types.ts";
import { summarize } from "./summary-data.ts";
import type { SummaryState } from "./summary-data.ts";
import type { Breakdown } from "./summary-model.ts";
import { summaryRange, untilWhen } from "./summary-range.ts";
import type { RangeChoice, SummaryBounds } from "./summary-range.ts";

export interface UsageReading {
  readonly bounds: SummaryBounds;
  readonly forecast: Result<UsageForecastResult>;
  /** Null when it was not read by model. */
  readonly models: Result<UsageSeries> | null;
  readonly overview: Result<UsageOverview>;
  /** When it was read, which is not where its range ends once the history is no longer fetched. */
  readonly readAt: number;
  readonly status: Result<HistoryStatus>;
}

/** A reading that lacks a part. */
export class UsageIncomplete extends Data.TaggedError("UsageIncomplete")<{
  /** What every part said: still under way when one was refused before the others ended. */
  readonly reading: Fiber.Fiber<UsageReading>;
  /** A part failed with more than no answer, so nothing from before may stay. */
  readonly refused: boolean;
}> {}

const isWhole = ({ forecast, models, overview, status }: UsageReading) =>
  status.ok && overview.ok && forecast.ok && models?.ok !== false;

/**
 * Reads every part, each failing on its own. It succeeds with the whole, and fails as soon as one
 * part is refused, without waiting for the others: what was shown before goes at once.
 */
export const readUsage = ({
  byModel,
  choice,
  now,
  options,
  refused: wasRefused,
}: {
  readonly byModel: boolean;
  readonly choice: RangeChoice;
  readonly now: () => number;
  readonly options: CallOptions;
  /** A part read on its own was refused already, so this reading fails at once. */
  readonly refused: boolean;
}) =>
  Effect.gen(function* readWhole() {
    const refused = yield* Deferred.make<undefined>();
    if (wasRefused) {
      yield* Deferred.succeed(refused, undefined);
    }
    const ask = <I, O, E extends Error>(
      contract: FunctionSpec<I, O, E>,
      input: I
    ) =>
      call(contract, input, options).pipe(
        Effect.tapError((failure) =>
          noAnswer(failure) ? Effect.void : Deferred.succeed(refused, undefined)
        ),
        Effect.match({
          onFailure: (failure): Result<O> => ({
            message: errorMessage(failure),
            ok: false,
          }),
          onSuccess: (value): Result<O> => ({ ok: true, value }),
        })
      );
    const reading = yield* Effect.gen(function* readParts() {
      const status = yield* ask(historyStatus, {});
      const readAt = now();
      const bounds = summaryRange(
        choice,
        // A history that is no longer fetched is read up to its end, or its last days would look empty.
        untilWhen(readAt, status.ok ? status.value.endedAt : undefined),
        status.ok ? status.value.timezone : "UTC"
      );
      const window = { from: bounds.from, to: bounds.to };
      const [overview, forecast, models] = yield* Effect.all(
        [
          ask(usageOverview, window),
          ask(usageForecast, window),
          byModel ? ask(usageSeries, window) : Effect.succeed(null),
        ],
        { concurrency: "unbounded" }
      );
      return { bounds, forecast, models, overview, readAt, status };
    }).pipe(Effect.forkScoped);
    yield* Effect.raceFirst(Deferred.await(refused), Fiber.join(reading));
    if (yield* Deferred.isDone(refused)) {
      return yield* new UsageIncomplete({ reading, refused: true });
    }
    const whole = yield* Fiber.join(reading);
    return isWhole(whole)
      ? whole
      : yield* new UsageIncomplete({ reading, refused: false });
  });

export interface UsageView {
  /** Why the last read could not replace the figures shown. */
  readonly failed?: string;
  /** The figures are not from this visit's last read, so they are shown with their age. */
  readonly old?: boolean;
  readonly shownBy: Breakdown;
  readonly state?: SummaryState;
  readonly updating: boolean;
}

/** A reading as the page shows it: by lab until its models are read. */
const viewOf = (
  { bounds, forecast, models, overview, readAt, status }: UsageReading,
  by: Breakdown
) => ({
  shownBy: models === null ? ("provider" as const) : by,
  state: {
    ...summarize(bounds, status, overview, forecast, models),
    readAt,
  },
});

/** What the page shows of its usage. */
export const usageView = ({
  by,
  incomplete,
  modelsOf,
  result,
  shown,
  visit,
}: {
  readonly by: Breakdown;
  /** What the parts of a reading that failed said, once each has. */
  readonly incomplete: () => UsageReading | undefined;
  /** The models of a reading without them, once they are read. */
  readonly modelsOf: (reading: UsageReading) => Result<UsageSeries> | undefined;
  readonly result: AsyncResult.AsyncResult<UsageReading, UsageIncomplete>;
  /** What it shows now. */
  readonly shown: UsageView | undefined;
  readonly visit: Visit;
}): UsageView => {
  const last = Option.getOrUndefined(AsyncResult.value(result));
  // What this visit read stays as it is while anything is read again.
  const current =
    shown?.state !== undefined && shown.old !== true ? shown : undefined;
  if (result.waiting || AsyncResult.isInitial(result)) {
    if (current !== undefined) {
      return { ...current, updating: true };
    }
    return last === undefined
      ? { shownBy: by, updating: true }
      : {
          ...viewOf(last, by),
          old: AsyncResult.isFailure(result) || fromBefore(result, visit),
          updating: true,
        };
  }
  const failure = failureOf(result);
  const reading = failure === undefined ? last : incomplete();
  if (reading === undefined) {
    return { shownBy: by, updating: true };
  }
  const { overview } = reading;
  if (failure?.refused === false && last !== undefined && !overview.ok) {
    return {
      ...viewOf(last, by),
      failed: `Couldn't update: ${overview.message}`,
      old: true,
      updating: false,
    };
  }
  if (by !== "model" || reading.models !== null) {
    return { ...viewOf(reading, by), updating: false };
  }
  const models = modelsOf(reading);
  return models === undefined
    ? {
        // Behind a failure nothing from before it stays.
        ...((failure === undefined ? current : undefined) ??
          viewOf(reading, by)),
        updating: true,
      }
    : { ...viewOf({ ...reading, models }, by), updating: false };
};
