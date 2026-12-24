// How Google Health signs people in and where its API lives. One press on Connections signs in to
// Google and to Google Health, which has a grant of its own.
//
// The API is the Google Health API v4: https://developers.google.com/health. It replaces the
// Fitbit Web API, whose turndown Google announced for 30 September 2026
// (https://developers.google.com/health/newsletters), and Google Fit's REST API. Scopes per method
// are in its discovery documents, checked in under discovery/ and held by tests/discovery.test.ts.
//
// Connect turns a service on only when all its scopes were granted, so everything beyond the
// everyday reads is a service of its own that a person turns on by itself (`opt_in`): each group of
// restricted scopes. An account is read without granting an ECG or a cycle.
// Google keeps one token per grant, so a request through one of these services carries the scopes
// of the others turned on too. Each asks to read and, where Google has a scope for it, to write
// what it reads, so nobody signs in again once the logs, which refuse today (logs.ts), are built.
// Leaving a write unticked on Google's page leaves the reading on (`more_scopes`).
import { defineService, suites } from "connect/service";

/** Every Google Health scope begins so. */
export const SCOPE = "https://www.googleapis.com/auth/googlehealth";
const BASE_URL = "https://health.googleapis.com";

// Google Health answers 403 DISALLOWED_OAUTH_SCOPES to a token that also carries another Google
// API's scopes, so its services have a grant apart from Gmail's and the rest.
const apart = "google-health";

/** The scopes that write to these areas, asked for beside the reads and done without if refused. */
const written = (areas: readonly string[]) =>
  areas.map((area) => `${SCOPE}.${area}.writeonly`);

export const service = defineService(
  suites.google({
    limits: {
      headers: [],
      published: "allows 300 requests a minute for each person",
    },
    base_url: BASE_URL,
    apart,
    about: "Read activity, sleep and body measurements",
    id: "google-health",
    name: "Google Health",
    // Google says most of its health scopes are restricted, and an app it has not
    // verified shows a warning at consent and is limited to 100 users
    // (https://developers.google.com/health/app-verification).
    scopes: [
      // Steps, distance, floors, active minutes, energy, exercise, VO2 max.
      `${SCOPE}.activity_and_fitness.readonly`,
      // Heart rate, HRV, SpO2, breathing rate, temperature, weight, body fat, height, glucose.
      `${SCOPE}.health_metrics_and_measurements.readonly`,
      // Sleep sessions and their stages.
      `${SCOPE}.sleep.readonly`,
      // Paired devices and the account's settings (pairedDevices.list accepts no other scope).
      `${SCOPE}.settings.readonly`,
    ],
    more_scopes: written([
      "activity_and_fitness",
      "health_metrics_and_measurements",
      "sleep",
      "settings",
    ]),
  })
);

/** A service of Google Health that a person can leave out by itself. */
const optIn = (
  id: string,
  name: string,
  about: string,
  scopes: readonly string[],
  writes: readonly string[] = []
) =>
  defineService(
    suites.google({
      limits: {
        headers: [],
        published: "allows 300 requests a minute for each person",
      },
      about,
      base_url: BASE_URL,
      apart,
      id,
      more_scopes: written(writes),
      name,
      opt_in: true,
      scopes: scopes.map((scope) => `${SCOPE}.${scope}`),
    })
  );

/** ECG readings, irregular-rhythm notifications and the person's enrolment in them. */
export const heartRhythm = optIn(
  "google-health-heart-rhythm",
  "Google Health (ECG and irregular rhythm)",
  "Read heart rhythm results",
  ["ecg.readonly", "irn.readonly"]
);

/**
 * A workout's GPS route. Google's TCX export takes an activity scope and the location scope in one
 * token, so the service asks for both: it is on only when the workout can be exported.
 */
export const location = optIn(
  "google-health-location",
  "Google Health (workout routes)",
  "Read where a workout went",
  ["activity_and_fitness.readonly", "location.readonly"]
);

/**
 * Food and water, read. Google offers no scope that reads nutrition: nutrition.writeonly is the
 * only one, and it reads only what this app logged.
 */
export const nutrition = optIn(
  "google-health-nutrition",
  "Google Health (food and water)",
  "Read food and water logged here",
  ["nutrition.writeonly"]
);

/** Periods and ovulation tests, read. */
export const cycle = optIn(
  "google-health-cycle",
  "Google Health (cycle)",
  "Read periods and ovulation tests",
  ["reproductive_health.readonly"],
  ["reproductive_health"]
);

/** Moods, symptoms and mindfulness sessions, read. */
export const mind = optIn(
  "google-health-mind",
  "Google Health (mind and symptoms)",
  "Read moods, symptoms and mindfulness",
  ["mindfulness.readonly", "logged_symptoms.readonly"],
  ["mindfulness", "logged_symptoms"]
);

/** The person's profile: age, member since, stride lengths. */
export const profile = optIn(
  "google-health-profile",
  "Google Health (profile)",
  "Read age and stride length",
  ["profile.readonly"],
  ["profile"]
);

/** A service of this worker, for a request to name the one it goes through. */
export type HealthService = typeof service;

/** Every service the worker registers with connect when it starts. */
export const SERVICES: readonly HealthService[] = [
  service,
  heartRhythm,
  location,
  nutrition,
  cycle,
  mind,
  profile,
];
