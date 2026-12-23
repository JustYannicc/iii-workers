// What the worker says of Google Health rests on Google's discovery documents, checked in under
// discovery/: every request every function sends goes to a method of the document of its version,
// at a path, with query parameters and a body the document has, each scalar of the type and format
// it gives, through a service whose scopes the method takes; every data type the document has is
// offered, under the version that has it; and the fakes answer in the document's shapes. What the document cannot settle (units, filters as
// Google applies them, the TCX answer) stays unverified, as the contracts say.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Option, Predicate, Schema } from "effect";
import type { Effect } from "effect";
import type { IIIWorker } from "iii-effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { answerHealth } from "../live/fake-api.ts";
import type { HealthData } from "../live/fake-api.ts";
import { ecg, mindfulness, mood, tcx } from "../live/opt-in-shapes.ts";
import { heartRate, sleep, steps, walk, weight } from "../live/shapes.ts";
import * as contracts from "../src/contracts.ts";
import { pointsAt } from "../src/google.ts";
import { logRequest } from "../src/logs.ts";
import { asJson, bodyOf } from "../src/points.ts";
import { readerOf, versionOf, writeScopeOf } from "../src/routes.ts";
import { SERVICES } from "../src/service.ts";
import { DATA_TYPES, payloadField } from "../src/types.ts";
import {
  dataTypeFields,
  discovery,
  fieldsOf,
  methodFor,
  methodsOf,
  strayFields,
} from "./discovery.ts";
import { at, standIn } from "./harness.ts";

const v4 = await discovery("v4");
const v4beta = await discovery("v4beta");
const docOf = (path: string) => (path.startsWith("/v4beta/") ? v4beta : v4);

const DATA: HealthData = {
  points: {
    electrocardiogram: [ecg("ecg-1", at(4, "09:00:00"))],
    exercise: [walk("ex-1", at(2, "17:00:00"))],
    "heart-rate": [heartRate(at(1, "08:00:00"), 61)],
    "mindfulness-session": [mindfulness("calm-1", at(1, "20:00:00"), 600)],
    moods: [mood("mood-1", at(1, "21:00:00"), ["CALM"])],
    sleep: [sleep("night-1", at(1, "23:00:00"))],
    steps: [steps(at(1, "08:00:00"), 420)],
    weight: [weight(at(1, "07:00:00"), 72_500)],
  },
  routes: { "ex-1": tcx(at(2, "17:00:00"), [[51.5, -0.12]]) },
};

const sentBy = async (
  effects: readonly Effect.Effect<unknown, unknown, IIIWorker>[]
) => {
  const all = await Promise.all(
    effects.map(async (effect) => {
      const { run, sent } = standIn(DATA, { requestsPerPull: 250 });
      const result = await run(effect);
      assert.ok(result._tag === "Success", JSON.stringify(result));
      return sent;
    })
  );
  return all.flat();
};

const days = {
  from: at(6, "00:00:00").slice(0, 10),
  to: at(0, "00:00:00").slice(0, 10),
};
/** A page of a type's days; Google refuses a source family for sleep, as the document says. */
const pageInput = (data_type: string) =>
  data_type === "sleep"
    ? { ...days, data_type, limit: 10 }
    : { ...days, data_type, limit: 10, source_family: "all-sources" as const };

// Every function that sends, with every optional field given, so every field it can write is sent.
// The logs refuse and send nothing: `built` below holds what they would send.
const sent = await sentBy([
  call(contracts.pull, {}),
  call(contracts.identity, {}),
  call(contracts.listDevices, {}),
  call(contracts.rhythmStatus, {}),
  call(contracts.getSettings, {}),
  call(contracts.getProfile, {}),
  call(contracts.exerciseRoute, { id: "ex-1", partial: true }),
  call(contracts.listEcg, { limit: 5, since: at(9, "00:00:00") }),
  call(contracts.listRhythmNotifications, { limit: 5 }),
  call(contracts.listOrigins, { data_types: ["steps", "weight"], ...days }),
  ...contracts.LISTED.map((type) =>
    call(contracts.listPoints, pageInput(type))
  ),
  ...contracts.RECONCILED.map((type) =>
    call(contracts.reconcilePoints, pageInput(type))
  ),
  ...contracts.ROLL_UP_TYPES.map((data_type) =>
    call(contracts.rollUp, {
      ...days,
      data_type,
      source_family: "google-wearables",
    })
  ),
]);

// Every log refuses and sends nothing; the request each would send is built, with every optional
// field given, and held to the document as a sent one is, with the write-only scope of its type.
const built = [
  logRequest.measurement({
    at: "2026-12-10T07:00:00+01:00",
    notes: "after a run",
    type: "weight",
    value: 72.4,
  }),
  logRequest.measurement({
    at: "2026-12-10T07:00:00+01:00",
    type: "body-fat",
    value: 18,
  }),
  logRequest.measurement({
    at: "2026-12-10T07:00:00+01:00",
    type: "height",
    value: 1.8,
  }),
  logRequest.exercise({
    active_seconds: 1800,
    activity: "RUNNING",
    distance_metres: 5000,
    end: "2026-12-10T07:40:00-05:00",
    energy_kcal: 410,
    heart_rate_average: 151,
    name: "Morning run",
    notes: "easy",
    start: "2026-12-10T07:05:00-05:00",
    steps: 5200,
  }),
  logRequest.sleep({
    end: "2026-12-10T06:30:00+01:00",
    stages: [
      {
        end: "2026-12-10T01:00:00+01:00",
        stage: "light",
        start: "2026-12-09T23:00:00+01:00",
      },
      {
        end: "2026-12-10T03:00:00+01:00",
        stage: "deep",
        start: "2026-12-10T01:00:00+01:00",
      },
      {
        end: "2026-12-10T04:00:00+01:00",
        stage: "rem",
        start: "2026-12-10T03:00:00+01:00",
      },
      {
        end: "2026-12-10T06:30:00+01:00",
        stage: "awake",
        start: "2026-12-10T04:00:00+01:00",
      },
    ],
    start: "2026-12-09T23:00:00+01:00",
  }),
  logRequest.sleep({
    end: "2026-12-10T06:30:00+01:00",
    start: "2026-12-09T23:00:00+01:00",
  }),
  logRequest.food({
    at: "2026-12-10T08:00:00+01:00",
    carbohydrate_grams: 54,
    energy_kcal: 350,
    fat_grams: 6,
    meal: "BREAKFAST",
    name: "Porridge",
    nutrients: [{ grams: 12, nutrient: "PROTEIN" }],
  }),
  logRequest.water({
    at: "2026-12-10T08:00:00+01:00",
    millilitres: 250,
  }),
  logRequest.period({
    end: "2026-12-14T08:00:00+01:00",
    notes: "light",
    start: "2026-12-10T08:00:00+01:00",
  }),
  logRequest.ovulationTest({
    at: "2026-12-10T08:00:00+01:00",
    result: "POSITIVE",
    test_type: "STRIP",
  }),
  logRequest.mood({
    at: "2026-12-10T08:00:00+01:00",
    moods: ["CALM"],
    valence: "PLEASANT",
  }),
  logRequest.symptoms({
    at: "2026-12-10T08:00:00+01:00",
    symptoms: ["HEADACHE"],
  }),
  logRequest.mindfulness({
    end: "2026-12-10T08:10:00+01:00",
    start: "2026-12-10T08:00:00+01:00",
  }),
].map(({ body, type }) => ({
  request: { body, method: "POST" as const, ...pointsAt(type) },
  scopes: [writeScopeOf(type) ?? `no scope logs ${type}`],
  type,
}));

const Scoped = Schema.Struct({
  more_scopes: Schema.optionalKey(Schema.Array(Schema.String)),
  scopes: Schema.Array(Schema.String),
});

/** The scopes a service of this worker asks Google for, those it can do without too. */
const scopesOf = (id: string): readonly string[] =>
  Option.match(
    Schema.decodeUnknownOption(Scoped)(
      SERVICES.find((each) => each.id === id)?.service.auth
    ),
    {
      onNone: () => [],
      onSome: (auth) => [...auth.scopes, ...(auth.more_scopes ?? [])],
    }
  );

/** A request goes to a method of its version's document that takes one of `scopes`, with query
 * parameters and a body the document has. */
const holdsToTheDocument = (
  each: Pick<Sent, "body" | "method" | "path" | "query">,
  scopes: readonly string[]
) => {
  const doc = docOf(each.path);
  const method = methodFor(doc, each.method ?? "GET", each.path);
  assert.ok(
    method !== undefined,
    `${each.method} ${each.path} is in the document`
  );
  assert.ok(
    (method.scopes ?? []).some((scope) => scopes.includes(scope)),
    `${method.id} takes one of ${scopes.join(", ")}`
  );
  for (const [name, value] of Object.entries(each.query ?? {})) {
    if (value !== undefined) {
      assert.ok(
        name in (method.parameters ?? {}),
        `${method.id} takes ?${name}`
      );
    }
  }
  if (method.request !== undefined) {
    assert.deepEqual(
      strayFields(doc, method.request.$ref, bodyOf(each.body)),
      [],
      `${method.id}'s body`
    );
  }
};

test("every request goes to a method of its version's document, through a service whose scopes it takes", () => {
  assert.equal(v4.revision, "20261210");
  assert.equal(v4beta.revision, "20261210");
  assert.ok(sent.length > 100, `${sent.length} requests`);
  for (const each of sent) {
    holdsToTheDocument(each, scopesOf(each.service));
  }
});

test("every log's request goes to create of its version's document, with its type's write-only scope", () => {
  assert.equal(built.length, 13);
  for (const { request, scopes } of built) {
    holdsToTheDocument(request, scopes);
    assert.equal(
      methodFor(docOf(request.path), "POST", request.path)?.id,
      "health.users.dataTypes.dataPoints.create"
    );
  }
});

test("no service needs a scope that writes what it reads", () => {
  for (const { id, service } of SERVICES) {
    assert.ok(service.auth.type === "oauth2");
    assert.deepEqual(
      service.auth.scopes.filter((scope) => scope.endsWith(".writeonly")),
      // Google reads nutrition with its write scope and no other.
      id === "google-health-nutrition"
        ? ["https://www.googleapis.com/auth/googlehealth.nutrition.writeonly"]
        : []
    );
  }
});

test("the service a logged type is read through asks for the scope that writes it too", () => {
  for (const { scopes, type } of built) {
    const asked = scopesOf(readerOf(type).id);
    assert.ok(
      scopes.every((scope) => asked.includes(scope)),
      `${type}'s service asks for ${scopes.join(", ")}`
    );
  }
});

test("every scope the services ask for is one the document has", () => {
  const known = Object.keys(v4beta.auth.oauth2.scopes);
  const health = SERVICES.flatMap((each) => scopesOf(each.id)).filter((scope) =>
    scope.includes("googlehealth")
  );
  assert.ok(health.length > 10);
  for (const scope of health) {
    assert.ok(known.includes(scope), `${scope} is a scope`);
  }
});

test("every day filter names a field of its data type in a pattern the document gives", () => {
  const described =
    methodFor(v4, "GET", "/v4/users/me/dataTypes/steps/dataPoints")?.parameters
      ?.filter?.description ?? "";
  const filters = sent.flatMap((each) => {
    const filter = each.query?.filter;
    return Predicate.isString(filter) ? [{ filter, path: each.path }] : [];
  });
  assert.ok(filters.length > 40);
  for (const { filter, path } of filters) {
    const type =
      /dataTypes\/(?<type>[a-z0-9-]+)\//u.exec(path)?.groups?.type ?? "";
    for (const field of filter.matchAll(/(?<field>[a-z0-9_.]+) (?:>=|<) /gu)) {
      const name = field.groups?.field ?? "";
      assert.ok(
        name.startsWith(`${type.replaceAll("-", "_")}.`),
        `${name} is ${type}'s`
      );
      const pattern = name.slice(name.indexOf("."));
      assert.ok(
        described.includes(pattern),
        `${pattern} is a filter the document describes`
      );
    }
  }
});

test("every data type of the documents is offered, under the version that has it", () => {
  const inV4 = new Set(dataTypeFields(v4, "DataPoint"));
  const inBeta = dataTypeFields(v4beta, "DataPoint");
  assert.deepEqual(DATA_TYPES.map(payloadField).toSorted(), inBeta.toSorted());
  for (const type of DATA_TYPES) {
    assert.equal(
      versionOf(type),
      inV4.has(payloadField(type)) ? "v4" : "v4beta",
      type
    );
  }
  const rolledV4 = new Set(fieldsOf(v4, "DailyRollupDataPoint"));
  const rolledBeta = fieldsOf(v4beta, "DailyRollupDataPoint").filter(
    (field) => field !== "civilStartTime" && field !== "civilEndTime"
  );
  assert.deepEqual(
    contracts.ROLL_UP_TYPES.map(payloadField).toSorted(),
    rolledBeta.toSorted()
  );
  assert.deepEqual(
    contracts.RECONCILED.map(payloadField).toSorted(),
    dataTypeFields(v4beta, "ReconciledDataPoint").toSorted()
  );
  for (const type of contracts.ROLL_UP_TYPES) {
    assert.equal(
      versionOf(type),
      rolledV4.has(payloadField(type)) ? "v4" : "v4beta",
      type
    );
  }
});

// What of a person's data the worker does not call, and why; everything else is called.
const LEFT_OUT = new Set([
  // One point or one device: data-points::list and devices::list give them.
  "health.users.dataTypes.dataPoints.get",
  "health.users.pairedDevices.get",
  // Physical-time windows: daily::roll-up gives the person's days.
  "health.users.dataTypes.dataPoints.rollUp",
  // The functions on these refuse: this worker has not run them against a real account. The logs'
  // requests to create are built and held above; patch replaces a whole point.
  "health.users.dataTypes.dataPoints.create",
  "health.users.dataTypes.dataPoints.patch",
  "health.users.dataTypes.dataPoints.batchDelete",
  "health.users.updateProfile",
  "health.users.updateSettings",
]);

test("every method of a person's data is called, but those left out on purpose", () => {
  const called = new Set(
    sent.map(
      (each) => methodFor(docOf(each.path), each.method ?? "GET", each.path)?.id
    )
  );
  const users = methodsOf(v4beta)
    .map((each) => each.id)
    .filter((id) => id.startsWith("health.users."));
  for (const id of users) {
    assert.ok(
      called.has(id) !== LEFT_OUT.has(id),
      `${id}: called, or left out on purpose`
    );
  }
});

test("the fakes answer in the documents' shapes", () => {
  for (const each of sent) {
    const doc = docOf(each.path);
    const method = methodFor(doc, each.method ?? "GET", each.path);
    const answered = answerHealth(DATA, each);
    if (
      method?.response !== undefined &&
      answered !== undefined &&
      answered.status === 200
    ) {
      assert.deepEqual(
        strayFields(
          doc,
          method.response.$ref,
          asJson(bodyOf(answered.body)) ?? {}
        ),
        [],
        `${method.id}'s answer`
      );
    }
  }
});
