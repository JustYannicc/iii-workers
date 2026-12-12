// Google Health data points in the shapes the API answers (the discovery document and its
// examples): one payload field per type, int64 values as strings, offsets as durations. For the
// tests and the stand-in's fake. Made-up data only.

/** A Fitbit Air on the wrist, synced by the Fitbit app. */
export const FITBIT_AIR = {
  device: {
    displayName: "Fitbit Air",
    formFactor: "FITNESS_BAND",
    manufacturer: "Google",
  },
  platform: "FITBIT",
  recordingMethod: "PASSIVELY_MEASURED",
};

/** Copied in from Apple Health by the Google Health iOS app. */
export const APPLE_HEALTH = {
  application: { packageName: "com.apple.Health" },
  device: { displayName: "iPhone" },
  platform: "HEALTH_KIT",
  recordingMethod: "PASSIVELY_MEASURED",
};

/** A scale's weigh-in entered by hand in the app. */
export const MANUAL = { platform: "FITBIT", recordingMethod: "MANUAL" };

/** Where a point came from: one of the sources above, or one like them. */
type DataSource = typeof FITBIT_AIR | typeof APPLE_HEALTH | typeof MANUAL;

const later = (instant: string, seconds: number) =>
  new Date(Date.parse(instant) + seconds * 1000)
    .toISOString()
    .replace(".000Z", "Z");

const interval = (start: string, seconds: number, offset: string) => ({
  endTime: later(start, seconds),
  endUtcOffset: offset,
  startTime: start,
  startUtcOffset: offset,
});

const sampleTime = (at: string, offset: string) => ({
  physicalTime: at,
  utcOffset: offset,
});

const date = (day: string) => {
  const [year = 0, month = 0, dayOfMonth = 0] = day.split("-").map(Number);
  return { day: dayOfMonth, month, year };
};

const stepsOf = (start: string, count: number | undefined, offset: string) => {
  const minute = { interval: interval(start, 60, offset) };
  return count === undefined ? minute : { ...minute, count: String(count) };
};

/** A minute of steps; without a count, a worn minute with no step. */
export const steps = (
  start: string,
  count?: number,
  source: DataSource = FITBIT_AIR,
  offset = "0s"
) => ({
  dataSource: source,
  steps: stepsOf(start, count, offset),
});

export const distance = (
  start: string,
  millimeters: number,
  source: DataSource = FITBIT_AIR
) => ({
  dataSource: source,
  distance: {
    interval: interval(start, 60, "0s"),
    millimeters: String(millimeters),
  },
});

export const activeZoneMinutes = (
  start: string,
  minutes: number,
  zone = "CARDIO"
) => ({
  activeZoneMinutes: {
    activeZoneMinutes: String(minutes),
    heartRateZone: zone,
    interval: interval(start, 60, "0s"),
  },
  dataSource: FITBIT_AIR,
});

export const heartRate = (
  at: string,
  bpm: number,
  source: DataSource = FITBIT_AIR,
  offset = "0s"
) => ({
  dataSource: { ...source, recordingMethod: "ACTIVELY_MEASURED" },
  heartRate: {
    beatsPerMinute: String(bpm),
    metadata: { motionContext: "SEDENTARY", sensorLocation: "WRIST" },
    sampleTime: sampleTime(at, offset),
  },
  name: `users/me/dataTypes/heart-rate/dataPoints/hr-${Date.parse(at)}`,
});

export const hrv = (at: string, rmssd: number, sdnn: number) => ({
  dataSource: FITBIT_AIR,
  heartRateVariability: {
    rootMeanSquareOfSuccessiveDifferencesMilliseconds: rmssd,
    sampleTime: sampleTime(at, "3600s"),
    standardDeviationMilliseconds: sdnn,
  },
});

export const weight = (
  at: string,
  grams: number,
  source: DataSource = MANUAL
) => ({
  dataSource: source,
  weight: { sampleTime: sampleTime(at, "3600s"), weightGrams: grams },
});

export const height = (at: string, millimeters: number) => ({
  dataSource: MANUAL,
  height: {
    heightMillimeters: String(millimeters),
    sampleTime: sampleTime(at, "3600s"),
  },
});

export const restingHeartRate = (
  day: string,
  bpm: number,
  source: DataSource = FITBIT_AIR
) => ({
  dailyRestingHeartRate: { beatsPerMinute: String(bpm), date: date(day) },
  dataSource: { ...source, recordingMethod: "DERIVED" },
});

export const sleepTemperature = (
  day: string,
  nightly: number,
  baseline: number
) => ({
  dailySleepTemperatureDerivations: {
    baselineTemperatureCelsius: baseline,
    date: date(day),
    nightlyTemperatureCelsius: nightly,
  },
  dataSource: { ...FITBIT_AIR, recordingMethod: "DERIVED" },
});

/** A night with stages, shaped as Google's own example, starting at `start` and lasting 464 minutes. */
export const sleep = (
  id: string,
  start: string,
  source: DataSource = FITBIT_AIR,
  offset = "0s"
) => {
  const end = later(start, 464 * 60);
  const stage = (from: number, to: number, type: string) => ({
    createTime: end,
    endTime: later(start, to * 60),
    endUtcOffset: offset,
    startTime: later(start, from * 60),
    startUtcOffset: offset,
    type,
    updateTime: end,
  });
  return {
    dataSource: { ...source, recordingMethod: "DERIVED" },
    name: `users/made-up-user-0001/dataTypes/sleep/dataPoints/${id}`,
    sleep: {
      createTime: end,
      interval: interval(start, 464 * 60, offset),
      metadata: { mainSleep: true, processed: true, stagesStatus: "SUCCEEDED" },
      stages: [
        stage(0, 2, "AWAKE"),
        stage(2, 120, "LIGHT"),
        stage(120, 234, "DEEP"),
        stage(234, 328, "REM"),
        stage(328, 330, "RESTLESS"),
        stage(330, 464, "LIGHT"),
      ],
      summary: {
        minutesAfterWakeUp: "0",
        minutesAsleep: "407",
        minutesAwake: "57",
        minutesInSleepPeriod: "464",
        minutesToFallAsleep: "0",
        stagesSummary: [
          { count: "12", minutes: "56", type: "AWAKE" },
          { count: "19", minutes: "198", type: "LIGHT" },
          { count: "10", minutes: "114", type: "DEEP" },
          { count: "4", minutes: "94", type: "REM" },
          { count: "1", minutes: "2", type: "RESTLESS" },
        ],
      },
      type: "STAGES",
      updateTime: end,
    },
  };
};

/** A 15-minute walk, shaped as Google's own example. */
export const walk = (id: string, start: string, offset = "-18000s") => ({
  dataSource: { platform: "FITBIT", recordingMethod: "MANUAL" },
  exercise: {
    activeDuration: "900s",
    displayName: "Walk",
    exerciseType: "WALKING",
    interval: interval(start, 900, offset),
    metricsSummary: {
      activeZoneMinutes: "0",
      averageHeartRateBeatsPerMinute: "81",
      caloriesKcal: 17,
      distanceMillimeters: 1_609_344,
      steps: "2038",
    },
  },
  name: `users/123456789/dataTypes/exercise/dataPoints/${id}`,
});
