// How Google Health signs people in and where its API lives. Google Health is services of the
// Google suite: a person's Google sign-in serves Gmail, Drive and the rest, and turning a Google
// Health service on asks Google only for that service's scopes.
//
// The API is the Google Health API v4: https://developers.google.com/health. It replaces the
// Fitbit Web API, whose turndown Google announced for 30 September 2026
// (https://developers.google.com/health/newsletters), and Google Fit's REST API. Scopes per method
// are in its discovery documents, checked in under discovery/ and held by tests/discovery.test.ts.
//
// Connect turns a service on only when all its scopes were granted, so everything beyond the
// everyday reads is a service of its own that a person turns on by itself (`opt_in`): each group of
// restricted scopes. An account is read without granting a write, an ECG or a cycle.
// Google keeps one token per account with every scope granted so far, so a request through one
// service carries the scopes of the others turned on too. No service asks for a scope that writes,
// but nutrition's, which is also how Google reads nutrition: the logs refuse (logs.ts).
import { defineService, suites } from "connect/service";

/** Every Google Health scope begins so. */
export const SCOPE = "https://www.googleapis.com/auth/googlehealth";
const BASE_URL = "https://health.googleapis.com";

/**
 * Google Health answers 403 DISALLOWED_OAUTH_SCOPES to a token that also carries another Google
 * API's scopes, and one Google sign-in has one token for every service that is on.
 */
const KNOWN_LIMIT =
  "Google may refuse health data while the account also has other Google services on";
/** Not ticked by itself while that limit stands. Both go together. */
const UNTICKED = "Off by default";

export const service = defineService(
  suites.google({
    base_url: BASE_URL,
    known_limit: KNOWN_LIMIT,
    unticked_because: UNTICKED,
    about: "Read activity, sleep and body measurements",
    id: "google-health",
    name: "Google Health",
    // Read only. Google says most of its health scopes are restricted, and an app it has not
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
  })
);

/** A service of Google Health that a person can leave out by itself. */
const optIn = (
  id: string,
  name: string,
  about: string,
  scopes: readonly string[]
) =>
  defineService(
    suites.google({
      about,
      base_url: BASE_URL,
      known_limit: KNOWN_LIMIT,
      unticked_because: UNTICKED,
      id,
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
  ["reproductive_health.readonly"]
);

/** Moods, symptoms and mindfulness sessions, read. */
export const mind = optIn(
  "google-health-mind",
  "Google Health (mind and symptoms)",
  "Read moods, symptoms and mindfulness",
  ["mindfulness.readonly", "logged_symptoms.readonly"]
);

/** The person's profile: age, member since, stride lengths. */
export const profile = optIn(
  "google-health-profile",
  "Google Health (profile)",
  "Read age and stride length",
  ["profile.readonly"]
);

// Logging (the other write-only scopes, routes.ts) and changing units and stride lengths
// (settings.writeonly, profile.writeonly) have no service: the logs and google-health::settings::set
// refuse, and a person is never asked to grant a scope nothing uses.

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
