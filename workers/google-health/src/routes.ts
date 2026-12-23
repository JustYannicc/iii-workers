// Which service a data type is read through, which scope a log of it would need, and which API
// version has it. Each scope group is a service of its own (service.ts), so a request names the
// one whose scopes reach the type; Google answers 403 when that service's scopes were not granted,
// and connect refuses before that when the service is not turned on for the account.
import {
  cycle,
  heartRhythm,
  mind,
  nutrition,
  SCOPE,
  service,
} from "./service.ts";
import type { HealthService } from "./service.ts";

const READERS = new Map<string, HealthService>([
  ["electrocardiogram", heartRhythm],
  ["irregular-rhythm-notification", heartRhythm],
  ["menstrual-period", cycle],
  ["ovulation-test", cycle],
  ["moods", mind],
  ["symptoms", mind],
  ["mindfulness-session", mind],
  // Google has no scope that reads nutrition: its write scope reads what this app logged.
  ["nutrition-log", nutrition],
  ["hydration-log", nutrition],
]);

// The write-only scope each logged type's create takes. The service that reads the type asks for it
// too, though every log refuses for now (logs.ts). tests/discovery.test.ts holds each log's request
// to a method that takes its scope, and the scope to that service.
const WRITE_SCOPES = new Map<string, string>([
  ["weight", "health_metrics_and_measurements.writeonly"],
  ["body-fat", "health_metrics_and_measurements.writeonly"],
  ["height", "health_metrics_and_measurements.writeonly"],
  ["exercise", "activity_and_fitness.writeonly"],
  ["sleep", "sleep.writeonly"],
  ["nutrition-log", "nutrition.writeonly"],
  ["hydration-log", "nutrition.writeonly"],
  ["menstrual-period", "reproductive_health.writeonly"],
  ["ovulation-test", "reproductive_health.writeonly"],
  ["moods", "mindfulness.writeonly"],
  ["symptoms", "logged_symptoms.writeonly"],
  ["mindfulness-session", "mindfulness.writeonly"],
]);

/** The service a data type is read through: the everyday one unless its scope is opt-in. */
export const readerOf = (type: string): HealthService =>
  READERS.get(type) ?? service;

/** The write-only scope a log of a data type would need, or undefined for a type nothing logs. */
export const writeScopeOf = (type: string): string | undefined => {
  const scope = WRITE_SCOPES.get(type);
  return scope === undefined ? undefined : `${SCOPE}.${scope}`;
};

/** The data types only v4beta has (discovery revision 20261210); everything else is v4. */
const BETA = new Set([
  "heart-rate-notification",
  "mindfulness-session",
  "running-vertical-oscillation",
  "skin-temperature-sensors",
  "speed",
  "step-cadence",
  "stride-length",
]);

/** The API version that has a data type. */
export const versionOf = (type: string): "v4" | "v4beta" =>
  BETA.has(type) ? "v4beta" : "v4";
