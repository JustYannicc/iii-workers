// How Google Health signs people in and where its API lives. Google Health is one service of the
// Google suite: a person's Google sign-in serves Gmail, Drive and the rest, and turning Google
// Health on asks Google only for the three health scopes below.
//
// The API is the Google Health API v4: https://developers.google.com/health. It replaced the
// Fitbit Web API (turned off on 2 November 2026) and Google Fit's REST API.
import { defineService, suites } from "connect/service";

const SCOPE = "https://www.googleapis.com/auth/googlehealth";

export const service = defineService(
  suites.google({
    base_url: "https://health.googleapis.com",
    id: "google-health",
    name: "Google Health",
    // Read only, and only these three groups of data. All three are restricted scopes: an
    // unverified app is limited to 100 people and shows a warning at consent.
    scopes: [
      // Steps, distance, floors, active minutes, energy, exercise, VO2 max.
      `${SCOPE}.activity_and_fitness.readonly`,
      // Heart rate, HRV, SpO2, breathing rate, temperature, weight, body fat, height.
      `${SCOPE}.health_metrics_and_measurements.readonly`,
      // Sleep sessions and their stages.
      `${SCOPE}.sleep.readonly`,
    ],
  })
);
