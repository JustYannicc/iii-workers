// The logs beyond measurements, workouts and nights: the request each would send, at the path, in
// the shape and with the write-only scope the discovery documents give its type (v4beta for a
// mindfulness session). Deleting, editing and changing settings refuse: this worker has not run
// them against a real account.
import assert from "node:assert/strict";

import { asSent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { PROFILE, SETTINGS } from "../live/opt-in-shapes.ts";
import { deletePoints, editPoint, setSettings } from "../src/contracts.ts";
import { pointsAt } from "../src/google.ts";
import { logRequest } from "../src/logs.ts";
import { writeScopeOf } from "../src/routes.ts";
import { standIn } from "./harness.ts";

const SCOPE = "https://www.googleapis.com/auth/googlehealth";

const MOMENT = {
  endTime: "2026-12-10T07:00:00.000Z",
  endUtcOffset: "3600s",
  startTime: "2026-12-10T07:00:00.000Z",
  startUtcOffset: "3600s",
};

test("each log's request has its type's path, write-only scope and shape", () => {
  const cases = [
    {
      body: {
        nutritionLog: {
          energy: { kcal: 350 },
          foodDisplayName: "Porridge",
          interval: MOMENT,
          mealType: "BREAKFAST",
          nutrients: [{ nutrient: "PROTEIN", quantity: { grams: 12 } }],
          totalCarbohydrate: { grams: 54 },
        },
      },
      built: logRequest.food({
        at: "2026-12-10T08:00:00+01:00",
        carbohydrate_grams: 54,
        energy_kcal: 350,
        meal: "BREAKFAST",
        name: "Porridge",
        nutrients: [{ grams: 12, nutrient: "PROTEIN" }],
      }),
      path: "/v4/users/me/dataTypes/nutrition-log/dataPoints",
      scope: "nutrition.writeonly",
    },
    {
      body: {
        hydrationLog: {
          amountConsumed: { milliliters: 250 },
          interval: MOMENT,
        },
      },
      built: logRequest.water({
        at: "2026-12-10T08:00:00+01:00",
        millilitres: 250,
      }),
      path: "/v4/users/me/dataTypes/hydration-log/dataPoints",
      scope: "nutrition.writeonly",
    },
    {
      body: {
        menstrualPeriod: {
          interval: {
            endTime: "2026-12-14T07:00:00.000Z",
            endUtcOffset: "3600s",
            startTime: "2026-12-10T07:00:00.000Z",
            startUtcOffset: "3600s",
          },
        },
      },
      built: logRequest.period({
        end: "2026-12-14T08:00:00+01:00",
        start: "2026-12-10T08:00:00+01:00",
      }),
      path: "/v4/users/me/dataTypes/menstrual-period/dataPoints",
      scope: "reproductive_health.writeonly",
    },
    {
      body: {
        ovulationTest: {
          result: "POSITIVE",
          sampleTime: {
            physicalTime: "2026-12-10T07:00:00.000Z",
            utcOffset: "3600s",
          },
          testType: "STRIP",
        },
      },
      built: logRequest.ovulationTest({
        at: "2026-12-10T08:00:00+01:00",
        result: "POSITIVE",
        test_type: "STRIP",
      }),
      path: "/v4/users/me/dataTypes/ovulation-test/dataPoints",
      scope: "reproductive_health.writeonly",
    },
    {
      body: {
        moods: {
          moods: ["CALM", "GRATEFUL"],
          sampleTime: {
            physicalTime: "2026-12-10T07:00:00.000Z",
            utcOffset: "3600s",
          },
          valences: ["PLEASANT"],
        },
      },
      built: logRequest.mood({
        at: "2026-12-10T08:00:00+01:00",
        moods: ["CALM", "GRATEFUL"],
        valence: "PLEASANT",
      }),
      path: "/v4/users/me/dataTypes/moods/dataPoints",
      scope: "mindfulness.writeonly",
    },
    {
      body: {
        symptoms: {
          sampleTime: {
            physicalTime: "2026-12-10T07:00:00.000Z",
            utcOffset: "3600s",
          },
          symptoms: ["HEADACHE"],
        },
      },
      built: logRequest.symptoms({
        at: "2026-12-10T08:00:00+01:00",
        symptoms: ["HEADACHE"],
      }),
      path: "/v4/users/me/dataTypes/symptoms/dataPoints",
      scope: "logged_symptoms.writeonly",
    },
    {
      body: {
        mindfulnessSession: {
          interval: {
            endTime: "2026-12-10T07:10:00.000Z",
            endUtcOffset: "3600s",
            startTime: "2026-12-10T07:00:00.000Z",
            startUtcOffset: "3600s",
          },
        },
      },
      built: logRequest.mindfulness({
        end: "2026-12-10T08:10:00+01:00",
        start: "2026-12-10T08:00:00+01:00",
      }),
      path: "/v4beta/users/me/dataTypes/mindfulness-session/dataPoints",
      scope: "mindfulness.writeonly",
    },
  ];
  for (const each of cases) {
    assert.equal(
      asSent({
        method: "POST",
        service: "google-health",
        ...pointsAt(each.built.type),
      }).path,
      each.path
    );
    assert.equal(writeScopeOf(each.built.type), `${SCOPE}.${each.scope}`);
    assert.deepEqual(each.built.body, {
      dataSource: { recordingMethod: "MANUAL" },
      ...each.body,
    });
  }
});

test("deleting, editing and changing settings refuse, and send nothing", async () => {
  const cases = [
    {
      contract: deletePoints,
      mark: "deletes_for_good",
      route: /deletes the record/u,
    },
    {
      contract: editPoint,
      mark: "nobody_else",
      route: /edits the record/u,
    },
    { contract: setSettings, mark: "nobody_else", route: /settings/u },
  ] as const;
  await Promise.all(
    cases.map(async (each) => {
      const { run, sent } = standIn({ profile: PROFILE, settings: SETTINGS });
      const result = await run(call(each.contract, {}));
      assert.ok(
        result._tag === "Failure" && result.failure._tag === "NotOffered",
        each.contract.id
      );
      assert.match(result.failure.reason, /real account/u);
      assert.match(result.failure.route, each.route);
      assert.equal(sent.length, 0);
      // Declared as the write it would be.
      assert.equal(each.contract.onBehalf, each.mark);
    })
  );
});
