// Withings' own reads by day and by moment range, under its own name: what the health layer
// has no shape for (ECG intervals, vascular age, heart rate zones, every sleep number) stays
// reachable here. Each is one request; wide events carry the endpoint and how many items came
// back, never a value. The full-resolution reads (24 hours at most) are in series.ts.
import { Effect } from "effect";
import { implement } from "iii-effect";

import {
  ACTIVITY_FIELDS,
  Getactivity,
  Getdevice,
  Getmeas,
  Getsummary,
  Getworkouts,
  numbersOf,
  SLEEP_FIELDS,
  WORKOUT_FIELDS,
} from "./answers.ts";
import {
  ask,
  GETACTIVITY,
  GETDEVICE,
  GETMEAS,
  GETSUMMARY,
  GETWORKOUTS,
} from "./api.ts";
import { activityOf, deviceOf, MEASURE_TYPES } from "./catalog.ts";
import {
  listActivity,
  listDevices,
  listMeasures,
  listSleep,
  listWorkouts,
} from "./contracts.ts";
import { decodeMeasure } from "./mapping.ts";
import { at, int, noted, paging, present } from "./shared.ts";
import { instantOf, isDate, secondsOf, zoneOf } from "./time.ts";

export const listDevicesLive = implement(listDevices, ({ account }) =>
  Effect.gen(function* listing() {
    const { devices } = yield* ask(account, GETDEVICE, {}, Getdevice);
    yield* noted(GETDEVICE, devices.length);
    return {
      devices: devices.map((device) =>
        present({
          battery: device.battery,
          deviceid: device.deviceid,
          first_session: at(device.first_session_date),
          hash_deviceid: device.hash_deviceid,
          last_session: at(device.last_session_date),
          model: device.model,
          model_id: int(device.model_id),
          time_zone: device.timezone,
          type: device.type,
        })
      ),
    };
  })
);

export const listMeasuresLive = implement(
  listMeasures,
  ({ account, category, end, offset, start, types }) =>
    Effect.gen(function* listing() {
      const body = yield* ask(
        account,
        GETMEAS,
        {
          category: category ?? 1,
          enddate: end === undefined ? undefined : secondsOf(end),
          meastypes: types?.join(","),
          offset,
          startdate: start === undefined ? undefined : secondsOf(start),
        },
        Getmeas
      );
      yield* noted(GETMEAS, body.measuregrps.length);
      return {
        groups: body.measuregrps.map((group) => ({
          ...present({
            attrib: int(group.attrib),
            category: int(group.category),
            device:
              group.model === null || group.model === undefined
                ? undefined
                : deviceOf(group.model, group.model_id),
            modified: at(group.modified),
          }),
          date: instantOf(group.date),
          id: group.grpid,
          measures: group.measures.map((measure) => ({
            ...present({ name: MEASURE_TYPES.get(measure.type)?.name }),
            type: measure.type,
            value: decodeMeasure(measure.value, measure.unit),
          })),
        })),
        ...present({ time_zone: body.timezone }),
        ...paging(body.more, body.offset),
      };
    })
);

const ACTIVITY_NUMBERS = ACTIVITY_FIELDS.split(",");

export const listActivityLive = implement(
  listActivity,
  ({ account, from, offset, to }) =>
    Effect.gen(function* listing() {
      const body = yield* ask(
        account,
        GETACTIVITY,
        {
          data_fields: ACTIVITY_FIELDS,
          enddateymd: to,
          offset,
          startdateymd: from,
        },
        Getactivity
      );
      yield* noted(GETACTIVITY, body.activities.length);
      return {
        days: body.activities
          .filter((day) => isDate(day.date))
          .map((day) => ({
            ...present({ brand: int(day.brand), ...zoneOf(day.timezone) }),
            date: day.date,
            device: deviceOf(day.model, day.model_id ?? day.modelid),
            values: Object.fromEntries(
              Object.entries(numbersOf(day)).filter(([name]) =>
                ACTIVITY_NUMBERS.includes(name)
              )
            ),
          })),
        ...paging(body.more, body.offset),
      };
    })
);

export const listSleepLive = implement(
  listSleep,
  ({ account, from, offset, to }) =>
    Effect.gen(function* listing() {
      const body = yield* ask(
        account,
        GETSUMMARY,
        {
          data_fields: SLEEP_FIELDS,
          enddateymd: to,
          offset,
          startdateymd: from,
        },
        Getsummary
      );
      yield* noted(GETSUMMARY, body.series.length);
      return {
        nights: body.series
          .filter((night) => isDate(night.date))
          .map((night) => ({
            ...zoneOf(night.timezone),
            data: numbersOf(night.data),
            date: night.date,
            device: deviceOf(night.model, night.model_id),
            end: instantOf(night.enddate),
            id: night.id,
            start: instantOf(night.startdate),
          })),
        ...paging(body.more, body.offset),
      };
    })
);

export const listWorkoutsLive = implement(
  listWorkouts,
  ({ account, from, offset, to }) =>
    Effect.gen(function* listing() {
      const body = yield* ask(
        account,
        GETWORKOUTS,
        {
          data_fields: WORKOUT_FIELDS,
          enddateymd: to,
          offset,
          startdateymd: from,
        },
        Getworkouts
      );
      yield* noted(GETWORKOUTS, body.series.length);
      return {
        workouts: body.series.map((workout) => ({
          ...zoneOf(workout.timezone),
          activity: activityOf(workout.category),
          category: workout.category,
          data: numbersOf(workout.data),
          device: deviceOf(workout.model, workout.model_id),
          end: instantOf(workout.enddate),
          id: workout.id,
          start: instantOf(workout.startdate),
        })),
        ...paging(body.more, body.offset),
      };
    })
);
