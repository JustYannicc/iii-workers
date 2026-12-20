// Withings' answers as its API documentation shows them, and the worker on a stand-in for
// connect. No engine, no connect, no Withings: the stand-in answers by path and action, in
// Withings' envelope `{ status, body }`. Every id, hash and device id here is made up, and the
// clock stands still at NOW, so nothing depends on when the tests run.
import { listAccounts } from "connect/contracts";
import type { Account } from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve } from "iii-effect";

import { functions } from "../src/functions.ts";
import { service, SignIn } from "../src/service.ts";
import { settings } from "../src/settings.ts";

type Settings = typeof settings.schema.Type;
const defaults = Schema.decodeUnknownSync(settings.schema)({});

/** When the tests run, as far as the worker can tell: midday, far from any midnight. */
export const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

/** An account as connect lists it. */
export const accountNamed = (
  name: string,
  status: Account["status"] = "connected"
): Account => ({
  account: name,
  connected_at: "2026-01-01T00:00:00.000Z",
  default: name === "work",
  identity: { id: `made-up-user-${name}`, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "withings",
  services: ["withings"],
  sign_in_url: `http://127.0.0.1:3111/connect/start?service=withings&account=${name}`,
  status,
});

export interface Options {
  /** The settings, over the defaults. */
  readonly settings?: Partial<Settings>;
  /** The accounts connect lists; one connected account, `work`, unless given. */
  readonly accounts?: readonly Account[];
  /** Whether a sign-in is offered; `offered` unless given, to exercise the requests. */
  readonly signIn?: "offered" | "refused";
}

/** The worker's functions with connect's account list standing in, at NOW. */
export const workerLayer = (options: Options = {}) => {
  const accounts = serve(
    implement(listAccounts, () =>
      Effect.succeed({
        accounts: options.accounts ?? [accountNamed("work")],
      })
    )
  );
  const clock = Layer.effectDiscard(TestClock.setTime(NOW)).pipe(
    Layer.provideMerge(TestClock.layer())
  );
  return Layer.mergeAll(
    functions.pipe(
      Layer.provide(settings.of({ ...defaults, ...options.settings })),
      Layer.provide(clock),
      Layer.provide(Layer.succeed(SignIn, options.signIn ?? "offered"))
    ),
    accounts
  );
};

// Connect's stand-in takes only a description connect would register, and connect registers no
// sign-in without an identity. The worker's description has none (Withings' identity is the token
// answer's userid, which connect cannot read), so the tests add one here, for the stand-in only.
const described = {
  ...service.service,
  identity: { id: "body.userid", name: "body.userid", path: "/v2/user" },
};

/** The worker with connect standing in. */
export const withings = (
  answer: Answer | ConnectFailure | ((sent: Sent) => Answer | ConnectFailure),
  options: Options = {}
) => withConnect(workerLayer(options), answer, { service: described });

/** Withings' success: HTTP 200, status 0, the body inside. */
export const ok = (body: Schema.Json): Answer => ({
  body: { body, status: 0 },
  content_type: "application/json",
  status: 200,
});

/** Withings' refusal: HTTP 200 all the same, a status and an error. */
export const refusal = (status: number, error: string): Answer => ({
  body: { body: {}, error, status },
  content_type: "application/json",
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
  deviceid: "made-up-device-1",
  grpid: 101,
  hash_deviceid: "made-up-hash-1",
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
  timezone: "Europe/Berlin",
  updatetime: 1_765_500_000,
});

export const withingsDay = {
  brand: 1,
  calories: 300.5,
  date: "2025-12-10",
  deviceid: "made-up-device-2",
  distance: 6000.5,
  elevation: 5,
  hash_deviceid: "made-up-hash-2",
  intense: 600,
  is_tracker: true,
  model: "ScanWatch 2",
  modelid: 93,
  moderate: 1200,
  modified: 1_765_400_000,
  soft: 4000,
  steps: 8000,
  timezone: "America/New_York",
  totalcalories: 2300.25,
};

/** A day Withings imported from Google Fit, shaped as its documentation shows one. */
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
  timezone: "Europe/Berlin",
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
  deviceid: "made-up-device-2",
  enddate: 1_765_300_000,
  id: 555,
  model: "ScanWatch 2",
  model_id: 93,
  modified: 1_765_300_100,
  startdate: 1_765_297_000,
  timezone: "America/New_York",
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

/** A night from a Sleep Analyzer, shaped as Withings' documentation shows one, with the paid biomarkers. */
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
  hash_deviceid: "made-up-hash-3",
  id: 1_000_001,
  model: 32,
  model_id: 63,
  modified: 1_620_237_476,
  startdate: NIGHT_START,
  timezone: "Europe/Berlin",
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
  id: 1_000_002,
  startdate: NIGHT_START + 86_400,
};

export const summaries = (
  series: readonly Schema.Json[],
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
      hash_deviceid: "made-up-hash-3",
      hr: index === 0 ? { [String(start)]: 70 } : [],
      model: "Aura Sensor V2",
      model_id: 63,
      startdate: start + step * index,
      state,
    })),
  };
};

/** An ECG from a ScanWatch, which Heart v2 names by text. */
export const ecg = {
  deviceid: "made-up-device-2",
  ecg: { afib: 0, signalid: 4001 },
  heart_rate: 64,
  model: "ScanWatch 2",
  modified: 1_765_400_100,
  timestamp: 1_765_400_000,
};

/** A BPM Core reading: an ECG with blood pressure and the stethoscope beside it. */
export const bpmCore = {
  bloodpressure: { diastole: 78, systole: 121 },
  deviceid: "made-up-device-4",
  ecg: { afib: 2, signalid: 4002 },
  heart_rate: 70,
  model: 44,
  modified: 1_765_300_100,
  stetho: { signalid: 4003, vhd: 0 },
  timestamp: 1_765_300_000,
};

/** Withings' answer to each action, given the request and whether it asks from the beginning. */
const ANSWERS = new Map<string, (sent: Sent, first: boolean) => Answer>([
  [
    "/measure getmeas",
    (_, first) => ok(first ? measures() : { ...measures(), measuregrps: [] }),
  ],
  [
    "/v2/heart get",
    () =>
      ok({
        heart_rate: { date: 1_765_400_000, grpid: 7, value: 64 },
        model: 91,
        sampling_frequency: 300,
        signal: [-12, 40, 98_765, 25, -8],
        wearposition: 1,
      }),
  ],
  [
    "/v2/heart list",
    () => ok({ more: false, offset: 0, series: [ecg, bpmCore] }),
  ],
  ["/v2/measure confirmuser", () => ok([])],
  [
    "/v2/measure getactivity",
    (_, first) => ok(first ? activity() : { ...activity(), activities: [] }),
  ],
  [
    "/v2/measure getintradayactivity",
    () =>
      ok({
        series: {
          "1765400000": {
            deviceid: "made-up-device-2",
            heart_rate: 61,
            model: "ScanWatch 2",
            steps: 37,
          },
        },
      }),
  ],
  [
    "/v2/measure getworkouts",
    (_, first) => ok(first ? workouts() : { ...workouts(), series: [] }),
  ],
  [
    "/v2/sleep get",
    (sent) =>
      ok(
        segmentsFor(Number(sent.query?.startdate), Number(sent.query?.enddate))
      ),
  ],
  [
    "/v2/sleep getsummary",
    (_, first) => ok(summaries(first ? [night, freeNight] : [])),
  ],
  [
    "/v2/user getgoals",
    () =>
      ok({
        goals: {
          sleep: 28_800,
          steps: 9000,
          weight: { unit: -3, value: 61_234 },
        },
      }),
  ],
]);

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
    return (
      ANSWERS.get(action)?.(sent, first) ?? {
        body: { error: `no fake for ${action}` },
        status: 404,
      }
    );
  };
