// Withings' full-resolution reads: one night's states and minute-by-minute series, and a day's
// activity moment by moment. Withings answers at most 24 hours at once, so a longer span is
// refused before it is asked.
import { Effect, Predicate } from "effect";
import type { Types } from "effect";
import { implement } from "iii-effect";

import { entriesOf, Intraday, numbersOf, SERIES_FIELDS } from "./answers.ts";
import { ask, GETINTRADAY, SLEEPGET } from "./api.ts";
import { deviceOf, stageOf } from "./catalog.ts";
import { intraday, RangeRefused, sleepSeries } from "./contracts.ts";
import type { Moment } from "./contracts/reads.ts";
import { readSegments } from "./reads.ts";
import { noted, present } from "./shared.ts";
import { instantOf, MOST_SPAN, secondsOf } from "./time.ts";

/** The span in unix seconds, or why Withings would not answer for it. */
const spanOf = (start: string, end: string) => {
  const from = secondsOf(start);
  const until = secondsOf(end);
  return until <= from || until - from > MOST_SPAN
    ? Effect.fail(
        new RangeRefused({
          reason:
            "end must come after start and at most 24 hours later: Withings answers one day at a time.",
        })
      )
    : Effect.succeed({ end: until, start: from });
};

export const sleepSeriesLive = implement(
  sleepSeries,
  ({ account, end, start }) =>
    Effect.gen(function* reading() {
      const span = yield* spanOf(start, end);
      const segments = yield* readSegments(
        account,
        span.start,
        span.end,
        SERIES_FIELDS.join(",")
      );
      yield* noted(SLEEPGET, segments.length);
      const series = Object.fromEntries(
        SERIES_FIELDS.map((field) => [
          field,
          segments
            .flatMap((segment) => entriesOf(segment[field]))
            .flatMap(([epoch, value]) =>
              value === null ? [] : [{ epoch: Number(epoch), value }]
            )
            .filter(({ epoch }) => Number.isFinite(epoch))
            .toSorted((a, b) => a.epoch - b.epoch)
            .map(({ epoch, value }) => ({ at: instantOf(epoch), value })),
        ])
      );
      return {
        segments: segments
          .toSorted((a, b) => a.startdate - b.startdate)
          .map((segment) => ({
            ...present({ stage: stageOf(segment.state) }),
            end: instantOf(segment.enddate),
            start: instantOf(segment.startdate),
            state: segment.state,
          })),
        series,
      };
    })
);

// Per moment, the numbers; the device's own ids are not measurements.
const NOT_VALUES = new Set(["deviceid", "model_id"]);

export const intradayLive = implement(intraday, ({ account, end, start }) =>
  Effect.gen(function* reading() {
    const span = yield* spanOf(start, end);
    const { series } = yield* ask(
      account,
      GETINTRADAY,
      { enddate: span.end, startdate: span.start },
      Intraday
    );
    const moments = entriesOf(series)
      .map(([epoch, point]) => ({ epoch: Number(epoch), point }))
      .filter(({ epoch }) => Number.isFinite(epoch))
      .toSorted((a, b) => a.epoch - b.epoch);
    yield* noted(GETINTRADAY, moments.length);
    return {
      points: moments.map(({ epoch, point }) => {
        const model = Predicate.hasProperty(point, "model")
          ? point.model
          : undefined;
        const moment: Types.Mutable<Moment> = {
          at: instantOf(epoch),
          values: Object.fromEntries(
            Object.entries(numbersOf(point)).filter(
              ([name]) => !NOT_VALUES.has(name)
            )
          ),
        };
        if (Predicate.isString(model) && model !== "") {
          moment.device = deviceOf(model, undefined);
        }
        return moment;
      }),
    };
  })
);
