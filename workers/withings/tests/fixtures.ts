// Withings' answers as its API documentation and real answers show them, and the worker on a
// stand-in for connect. No engine, no connect, no Withings: the stand-in answers by path and
// action, in Withings' envelope `{ status, body }`.
import { withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Layer, Schema } from "effect";

import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

type Settings = typeof settings.schema.Type;
const defaults = Schema.decodeUnknownSync(settings.schema)({});

/** The worker with connect standing in, on the given settings. */
export const withings = (
  answer: Answer | ConnectFailure | ((sent: Sent) => Answer | ConnectFailure),
  options: Partial<Settings> = {}
) =>
  withConnect(
    functions.pipe(Layer.provide(settings.of({ ...defaults, ...options }))),
    answer,
    { service: service.service }
  );

/** Withings' success: HTTP 200, status 0, the body inside. */
export const ok = (body: unknown): Answer => ({
  body: { body, status: 0 },
  status: 200,
});

/** Withings' refusal: HTTP 200 all the same, a status and an error. */
export const refusal = (status: number, error: string): Answer => ({
  body: { body: {}, error, status },
  status: 200,
});

/** Which of Withings' operations a request was. */
export const actionOf = (sent: Sent) => `${sent.path} ${sent.query?.action}`;

export const NIGHT_START = 1_618_691_453;
export const NIGHT_END = 1_618_713_173;

export const weighIn = {
  attrib: 0,
  category: 1,
  created: 1_765_400_100,
  date: 1_765_400_000,
  deviceid: "dev-secret-1",
  grpid: 101,
  hash_deviceid: "hash-secret-1",
  measures: [
    { type: 1, unit: -3, value: 65_750 },
    { type: 6, unit: -2, value: 2215 },
    { type: 71, unit: -2, value: 3700 },
    { type: 155, unit: 0, value: 41 },
  ],
  model: "Body+",
  model_id: 5,
  modified: 1_765_400_100,
  something_new: "tolerated",
};

/** Someone else on the scale: the device could not tell. */
export const ambiguous = {
  ...weighIn,
  attrib: 1,
  grpid: 102,
  measures: [{ type: 1, unit: -3, value: 92_100 }],
};

export const measures = (more = 0, offset = 0) => ({
  measuregrps: [weighIn, ambiguous],
  more,
  offset,
  timezone: "Europe/Paris",
  updatetime: 1_765_500_000,
});

export const withingsDay = {
  brand: 1,
  calories: 300.5,
  date: "2025-12-10",
  deviceid: "dev-secret-2",
  distance: 6000.5,
  elevation: 5,
  hash_deviceid: "hash-secret-2",
  intense: 600,
  is_tracker: true,
  model: "ScanWatch 2",
  modelid: 93,
  moderate: 1200,
  modified: 1_765_400_000,
  soft: 4000,
  steps: 8000,
  timezone: "Europe/Zurich",
  totalcalories: 2300.25,
};

/** Withings' own example: a day Withings imported from Google Fit. */
export const googleFitDay = {
  active: 292,
  brand: 18,
  calories: 85.497,
  date: "2025-12-10",
  deviceid: null,
  distance: 1028.559,
  elevation: 0,
  hash_deviceid: null,
  hr_average: 80,
  hr_max: 80,
  hr_min: 70,
  intense: 0,
  is_tracker: false,
  model: "GoogleFit tracker",
  modelid: 1055,
  moderate: 292,
  modified: 1_697_884_856,
  soft: 1864,
  steps: 1209,
  timezone: "Europe/Amsterdam",
  totalcalories: 2303.788,
};

export const activity = (more = false, offset = 0) => ({
  activities: [withingsDay, googleFitDay],
  more,
  offset,
});

export const run = {
  category: 2,
  data: {
    calories: 400,
    distance: 5000,
    hr_average: 150,
    hr_max: 175,
    intensity: 50,
    steps: 6000,
  },
  date: "2025-12-09",
  deviceid: "dev-secret-2",
  enddate: 1_765_300_000,
  id: 555,
  model: "ScanWatch 2",
  model_id: 93,
  modified: 1_765_300_100,
  startdate: 1_765_297_000,
  timezone: "Europe/Zurich",
};

export const unknownSport = {
  ...run,
  category: 999,
  data: [],
  id: 556,
};

export const workouts = (more = false, offset = 0) => ({
  more,
  offset,
  series: [run, unknownSport],
});

/** Withings' own example night, from a Sleep Analyzer, with the paid biomarkers. */
export const night = {
  created: 1_620_237_476,
  data: {
    apnea_hypopnea_index: 9,
    breathing_disturbances_intensity: 9,
    deepsleepduration: 5820,
    hr_average: 103,
    hr_max: 120,
    hr_min: 70,
    lightsleepduration: 10_440,
    remsleepduration: 2400,
    rr_average: 14,
    sleep_efficiency: 0.86,
    sleep_latency: 540,
    sleep_score: 37,
    snoring: 1080,
    snoringepisodecount: 18,
    total_sleep_time: 18_660,
    waso: 1380,
    wakeup_latency: 1140,
    wakeupcount: 1,
    wakeupduration: 3060,
  },
  date: "2021-04-18",
  enddate: NIGHT_END,
  hash_deviceid: "201d0b9a",
  id: 2_081_804_182,
  model: 32,
  model_id: 63,
  modified: 1_620_237_476,
  startdate: NIGHT_START,
  timezone: "Europe/Paris",
};

/** A night on a free plan: no score, heart or breathing numbers. */
export const freeNight = {
  ...night,
  data: {
    deepsleepduration: 6000,
    lightsleepduration: 12_000,
    remsleepduration: 3000,
    total_sleep_time: 21_000,
    wakeupduration: 1200,
  },
  date: "2021-04-19",
  enddate: NIGHT_END + 86_400,
  id: 2_081_804_183,
  startdate: NIGHT_START + 86_400,
};

export const summaries = (
  series: readonly unknown[],
  more = false,
  offset = 0
) => ({
  more,
  offset,
  series,
});

/** Sleep Get's answer for a span: as real answers come, a list of state segments. */
export const segmentsFor = (start: number, end: number) => {
  const states = [0, 1, 2, 3, 15];
  const step = Math.floor((end - start) / states.length);
  return {
    model: 32,
    series: states.map((state, index) => ({
      enddate: start + step * (index + 1),
      hash_deviceid: "201d0b9a",
      hr: index === 0 ? { [String(start)]: 70 } : [],
      model: "Aura Sensor V2",
      model_id: 63,
      startdate: start + step * index,
      state,
    })),
  };
};

/**
 * Withings with one page of everything since the beginning, and nothing changed after; Sleep Get
 * answers for any span. `overrides` answers some actions differently.
 */
export const fake =
  (
    overrides: Readonly<Record<string, (sent: Sent) => Answer | undefined>> = {}
  ) =>
  (sent: Sent): Answer => {
    const action = actionOf(sent);
    const own = overrides[action]?.(sent);
    if (own !== undefined) {
      return own;
    }
    const first =
      sent.query?.lastupdate === "0" ||
      sent.query?.startdateymd !== undefined ||
      sent.query?.startdate !== undefined;
    switch (action) {
      case "/measure getmeas": {
        return ok(first ? measures() : { ...measures(), measuregrps: [] });
      }
      case "/v2/measure getactivity": {
        return ok(first ? activity() : { ...activity(), activities: [] });
      }
      case "/v2/measure getworkouts": {
        return ok(first ? workouts() : { ...workouts(), series: [] });
      }
      case "/v2/sleep getsummary": {
        return ok(summaries(first ? [night, freeNight] : []));
      }
      case "/v2/measure getintradayactivity": {
        return ok({
          series: {
            "1765400000": {
              deviceid: "dev-secret-2",
              heart_rate: 61,
              model: "ScanWatch 2",
              steps: 37,
            },
          },
        });
      }
      case "/v2/sleep get": {
        return ok(
          segmentsFor(
            Number(sent.query?.startdate),
            Number(sent.query?.enddate)
          )
        );
      }
      default: {
        return { body: { error: `no fake for ${action}` }, status: 404 };
      }
    }
  };
