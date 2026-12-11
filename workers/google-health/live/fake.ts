// A fake of the Google Health API for the stand-in (packages/google-suite/live/stand-in.ts):
//
//   node packages/google-suite/live/stand-in.ts workers/google-health/live/fake.ts
//
// `personal` wears a Fitbit Air since three weeks ago, and connected the Google Health iOS app
// about five months ago, which copied in Apple Health's three months before that (platform
// HEALTH_KIT): google-health::origins::list shows both. `work` never set up Google Health, so
// every request answers ACCOUNT_NOT_LINKED. Made-up data only, dated from when it starts.
import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import { answerHealth } from "./fake-api.ts";
import type { HealthData } from "./fake-api.ts";
import {
  APPLE_HEALTH,
  heartRate,
  restingHeartRate,
  sleep,
  steps,
  walk,
  weight,
} from "./shapes.ts";

const today = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
const day = (ago: number) =>
  new Date(today - ago * 86_400_000).toISOString().slice(0, 10);
const at = (ago: number, hour: number) =>
  `${day(ago)}T${String(hour).padStart(2, "0")}:00:00Z`;
const range = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, index) => from - index);

// The Fitbit Air: the last 21 days. Apple Health: 240 to 150 days ago, three months before the
// iOS app was connected.
const fitbit = range(21, 0);
const apple = range(240, 150);

const personal: HealthData = {
  devices: [
    {
      batteryLevel: 76,
      batteryStatus: "HIGH",
      deviceType: "TRACKER",
      deviceVersion: "Fitbit Air",
      features: ["HEART_RATE", "SLEEP", "SPO2"],
      lastSyncTime: `${day(0)}T06:55:00Z`,
      name: "users/me/pairedDevices/1001",
    },
  ],
  identity: {
    healthUserId: "9000000000000000001",
    legacyUserId: "FAKE01",
    name: "users/me/identity",
  },
  points: {
    "daily-resting-heart-rate": [
      ...fitbit.map((ago) => restingHeartRate(day(ago), 56 + (ago % 4))),
      ...apple.map((ago) =>
        restingHeartRate(day(ago), 61 + (ago % 3), APPLE_HEALTH)
      ),
    ],
    exercise: [walk("ex-1", at(3, 17)), walk("ex-2", at(10, 7))],
    "heart-rate": fitbit.flatMap((ago) =>
      range(22, 0)
        .filter((hour) => hour % 2 === 0)
        .map((hour) => heartRate(at(ago, hour), 58 + ((hour * 7 + ago) % 30)))
    ),
    sleep: [
      ...fitbit.map((ago) =>
        sleep(`fitbit-${ago}`, `${day(ago + 1)}T21:30:00Z`)
      ),
      ...apple
        .filter((ago) => ago % 2 === 0)
        .map((ago) =>
          sleep(`apple-${ago}`, `${day(ago + 1)}T22:00:00Z`, APPLE_HEALTH)
        ),
    ],
    steps: [
      ...fitbit.flatMap((ago) =>
        range(20, 8).map((hour) =>
          steps(at(ago, hour), 300 + ((hour * 13 + ago) % 500))
        )
      ),
      ...apple.map((ago) =>
        steps(at(ago, 18), 6000 + ((ago * 37) % 4000), APPLE_HEALTH)
      ),
    ],
    weight: [
      weight(at(2, 6), 72_500),
      weight(at(9, 6), 72_900),
      ...apple
        .filter((ago) => ago % 7 === 0)
        .map((ago) =>
          weight(at(ago, 6), 74_000 + (ago % 5) * 100, APPLE_HEALTH)
        ),
    ],
  },
  totals: Object.fromEntries(
    [...fitbit, ...apple].map((ago) => [day(ago), 2100 + ((ago * 17) % 400)])
  ),
};

const fake: Fake = {
  answer: (sent) =>
    answerHealth(
      sent.account === "personal" ? personal : { notLinked: true },
      sent
    ),
  service: "google-health",
};

export default fake;
