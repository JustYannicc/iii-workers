// Google Health data reached through the opt-in services, in the shapes of the discovery documents
// (v4, and v4beta for a mindfulness session): an ECG reading, an irregular-rhythm notification, a
// period, a mood, symptoms, a mindfulness session, a workout's TCX, the IRN profile, settings and
// profile. For the tests and the stand-in's fakes. Made-up data only.
import { FITBIT_AIR, MANUAL } from "./shapes.ts";

const later = (instant: string, seconds: number) =>
  new Date(Date.parse(instant) + seconds * 1000)
    .toISOString()
    .replace(".000Z", "Z");

const civil = (instant: string) => {
  const [day = "", time = ""] = instant.split("T");
  const [year = 0, month = 0, date = 0] = day.split("-").map(Number);
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return { date: { day: date, month, year }, time: { hours, minutes } };
};

const session = (start: string, seconds: number) => ({
  civilStartTime: civil(start),
  endTime: later(start, seconds),
  endUtcOffset: "0s",
  startTime: start,
  startUtcOffset: "0s",
});

const sampled = (at: string) => ({
  civilTime: civil(at),
  physicalTime: at,
  utcOffset: "0s",
});

export const ecg = (id: string, start: string) => ({
  dataSource: FITBIT_AIR,
  electrocardiogram: {
    beatsPerMinuteAvg: "64",
    interval: session(start, 30),
    leadNumber: 1,
    millivoltsScalingFactor: 1000,
    resultClassification: "NORMAL_SINUS_RHYTHM",
    samplingFrequencyHertz: 250,
    waveformSamples: [12, 40, 220, 35, -10],
  },
  name: `users/me/dataTypes/electrocardiogram/dataPoints/${id}`,
});

export const rhythmNotification = (id: string, start: string) => ({
  dataSource: FITBIT_AIR,
  irregularRhythmNotification: {
    alertWindows: [],
    interval: session(start, 3600),
  },
  name: `users/me/dataTypes/irregular-rhythm-notification/dataPoints/${id}`,
});

export const period = (id: string, start: string, days: number) => ({
  dataSource: MANUAL,
  menstrualPeriod: { interval: session(start, days * 86_400) },
  name: `users/me/dataTypes/menstrual-period/dataPoints/${id}`,
});

export const mood = (id: string, at: string, moods: readonly string[]) => ({
  dataSource: MANUAL,
  moods: { moods, sampleTime: sampled(at), valences: ["PLEASANT"] },
  name: `users/me/dataTypes/moods/dataPoints/${id}`,
});

export const symptoms = (id: string, at: string, named: readonly string[]) => ({
  dataSource: MANUAL,
  name: `users/me/dataTypes/symptoms/dataPoints/${id}`,
  symptoms: { sampleTime: sampled(at), symptoms: named },
});

export const mindfulness = (id: string, start: string, seconds: number) => ({
  dataSource: FITBIT_AIR,
  mindfulnessSession: { interval: session(start, seconds) },
  name: `users/me/dataTypes/mindfulness-session/dataPoints/${id}`,
});

/** A TCX document with one trackpoint per position given, a minute apart. */
export const tcx = (
  start: string,
  positions: readonly (readonly [number, number])[]
) => {
  const points = positions
    .map(
      ([latitude, longitude], index) =>
        `<Trackpoint><Time>${later(start, index * 60)}</Time><Position><LatitudeDegrees>${latitude}</LatitudeDegrees><LongitudeDegrees>${longitude}</LongitudeDegrees></Position></Trackpoint>`
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Running"><Id>${start}</Id><Lap StartTime="${start}"><Track>${points}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;
};

export const IRN_PROFILE = {
  enrollmentStatus: true,
  name: "users/me/irnProfile",
  onboardingStatus: true,
  updateTime: "2026-12-09T06:00:00Z",
};

export const SETTINGS = {
  distanceUnit: "DISTANCE_UNIT_KILOMETERS",
  glucoseUnit: "GLUCOSE_UNIT_MMOL_L",
  heightUnit: "HEIGHT_UNIT_CENTIMETERS",
  languageLocale: "en_GB",
  name: "users/me/settings",
  strideLengthRunningType: "STRIDE_LENGTH_TYPE_AUTO",
  strideLengthWalkingType: "STRIDE_LENGTH_TYPE_MANUAL",
  swimUnit: "SWIM_UNIT_METERS",
  temperatureUnit: "TEMPERATURE_UNIT_CELSIUS",
  timeZone: "Europe/London",
  waterUnit: "WATER_UNIT_ML",
  weightUnit: "WEIGHT_UNIT_KILOGRAMS",
};

export const PROFILE = {
  age: 34,
  autoRunningStrideLengthMm: 1120,
  autoWalkingStrideLengthMm: 740,
  membershipStartDate: { day: 3, month: 5, year: 2019 },
  name: "users/me/profile",
  userConfiguredWalkingStrideLengthMm: 760,
};
