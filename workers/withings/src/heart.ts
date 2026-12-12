// Heart recordings under Withings' own name: ECGs with their AFib result, and one ECG's trace.
// The trace is a person's heart signal: the wide event says only how many samples came back.
import { Effect, Predicate } from "effect";
import type { Types } from "effect";
import { implement } from "iii-effect";

import { HeartGet, HeartList } from "./answers.ts";
import { ask, HEARTGET, HEARTLIST } from "./api.ts";
import { AFIB, deviceOf, HEART_MODELS, WEAR } from "./catalog.ts";
import { getHeart, listHeart } from "./contracts.ts";
import type { Recording } from "./contracts/heart.ts";
import { int, noted, paging, present } from "./shared.ts";
import { instantOf, secondsOf } from "./time.ts";

const heartDevice = (model: string | number | null | undefined) => {
  const numbered = Predicate.isNumber(model) ? model : undefined;
  const named = numbered === undefined ? undefined : HEART_MODELS.get(numbered);
  return named ?? deviceOf(model, numbered);
};

const codeOf = <T>(codes: readonly T[], code: number | null | undefined) =>
  code === null || code === undefined ? undefined : codes[code];

export const listHeartLive = implement(
  listHeart,
  ({ account, end, offset, start }) =>
    Effect.gen(function* listing() {
      const body = yield* ask(
        account,
        HEARTLIST,
        {
          enddate: end === undefined ? undefined : secondsOf(end),
          offset,
          startdate: start === undefined ? undefined : secondsOf(start),
        },
        HeartList
      );
      yield* noted(HEARTLIST, body.series.length);
      return {
        recordings: body.series.map((recording) => {
          const pressure = recording.bloodpressure;
          const shown: Types.Mutable<Recording> = {
            ...present({
              afib: codeOf(AFIB, recording.ecg?.afib),
              heart_rate: recording.heart_rate,
              signal: int(recording.ecg?.signalid),
              valve_disease: int(recording.stetho?.vhd),
            }),
            at: instantOf(recording.timestamp),
            device: heartDevice(recording.model),
          };
          const diastolic = pressure?.diastole;
          const systolic = pressure?.systole;
          if (
            diastolic !== null &&
            diastolic !== undefined &&
            systolic !== null &&
            systolic !== undefined
          ) {
            shown.blood_pressure = { diastolic, systolic };
          }
          return shown;
        }),
        ...paging(body.more, body.offset),
      };
    })
);

export const getHeartLive = implement(getHeart, ({ account, signal }) =>
  Effect.gen(function* reading() {
    const body = yield* ask(account, HEARTGET, { signalid: signal }, HeartGet);
    yield* noted(HEARTGET, body.signal.length);
    return {
      ...present({
        heart_rate: body.heart_rate?.value,
        wear_position: codeOf(WEAR, body.wearposition),
      }),
      device: heartDevice(body.model),
      hz: body.sampling_frequency,
      microvolts: body.signal,
    };
  })
);
