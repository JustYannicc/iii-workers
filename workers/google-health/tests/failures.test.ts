// What a person or the health layer learns when Google Health cannot answer, and what the wide
// events keep: counts and types, never a value, a time, a device or a user id.
import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import { ServiceRefused } from "connect/service";
import { Effect, Predicate, Schema } from "effect";
import { GOOGLE_HEALTH_SET_UP_URL, PullRefused } from "health/contracts";
import { call, eventText, waitFor } from "iii-effect";
import { test } from "vitest";

import { APPLE_HEALTH, heartRate, sleep, weight } from "../live/shapes.ts";
import {
  HealthNotSetUp,
  identity,
  pull,
  RateLimited,
  rollUp,
} from "../src/contracts.ts";
import { GOOGLE_HEALTH_NOT_SET_UP_REASON } from "../src/failures.ts";
import { asJson, bodyOf } from "../src/points.ts";
import { PULLED } from "../src/records.ts";
import { at, standIn, watched } from "./harness.ts";

const data = {
  identity: {
    healthUserId: "made-up-user-0001",
    legacyUserId: "ABC123",
    name: "users/me/identity",
  },
  points: {
    "heart-rate": [heartRate(at(1, "08:00:00"), 72)],
    sleep: [sleep("made-up-night-0001", at(2, "20:57:30"))],
    weight: [weight(at(1, "06:30:00"), 72_500, APPLE_HEALTH)],
  },
};

test("an account without Google Health is refused with the link to set it up", async () => {
  const { run } = standIn({ notLinked: true });
  const pulled = await run(call(pull, {}));
  assert.ok(pulled._tag === "Failure" && pulled.failure instanceof PullRefused);
  assert.equal(pulled.failure.sign_in_url, GOOGLE_HEALTH_SET_UP_URL);
  assert.equal(pulled.failure.set_up_url, GOOGLE_HEALTH_SET_UP_URL);
  assert.match(pulled.failure.reason, /has not set up Google Health/u);

  const asked = await run(call(identity, {}));
  assert.ok(
    asked._tag === "Failure" && asked.failure instanceof HealthNotSetUp
  );
  assert.equal(asked.failure.set_up_url, GOOGLE_HEALTH_SET_UP_URL);
  assert.equal(asked.failure.reason, GOOGLE_HEALTH_NOT_SET_UP_REASON);
});

test("setup failures reject free text in their fixed fields while connect links remain free", () => {
  const decodeHealthNotSetUp = Schema.decodeUnknownSync(HealthNotSetUp);
  for (const invalid of [
    {
      _tag: "HealthNotSetUp",
      reason: "a different reason",
      set_up_url: GOOGLE_HEALTH_SET_UP_URL,
    },
    {
      _tag: "HealthNotSetUp",
      reason: GOOGLE_HEALTH_NOT_SET_UP_REASON,
      set_up_url: "https://example.com/setup",
    },
  ]) {
    assert.throws(() => decodeHealthNotSetUp(invalid));
  }

  const decodePullRefused = Schema.decodeUnknownSync(PullRefused);
  const connectUrl = "https://engine.example.com/connect/start?state=dynamic";
  assert.equal(
    decodePullRefused({
      _tag: "PullRefused",
      reason: "Google needs a sign-in",
      sign_in_url: connectUrl,
    }).sign_in_url,
    connectUrl
  );
  assert.throws(() =>
    decodePullRefused({
      _tag: "PullRefused",
      reason: "Google Health is not set up",
      set_up_url: "https://example.com/setup",
    })
  );
});

test("where Google says to set Google Health up is never passed on: the failure names the fixed page", async () => {
  const elsewhere = "https://evil.example.com/setup?token=sk_live_0123456789";
  const { run } = standIn(data, {}, () => ({
    body: {
      error: {
        code: 400,
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            metadata: { redirect_uri: elsewhere },
            reason: "ACCOUNT_NOT_LINKED",
          },
        ],
        message: `Set it up at ${elsewhere}`,
        status: "FAILED_PRECONDITION",
      },
    },
    status: 400,
  }));
  const asked = await run(call(identity, {}));
  assert.ok(
    asked._tag === "Failure" && asked.failure instanceof HealthNotSetUp
  );
  assert.equal(
    asked.failure.set_up_url,
    "https://fitbit.google.com/auth/signup"
  );
  for (const said of [asked.failure.reason, asked.failure.message]) {
    assert.equal(said.includes("evil.example"), false, said);
    assert.equal(said.includes("sk_live"), false, said);
  }
});

test("a sign-in that needs a person reaches the layer with connect's link", async () => {
  const { run } = standIn(
    data,
    {},
    () =>
      new SignInRequired({
        account: "personal",
        reason: "Google ended the sign-in.",
        service: "google-health",
        sign_in_url:
          "https://engine.example.com/connect/start?service=google-health&account=personal",
      })
  );
  const result = await run(call(pull, {}));
  assert.ok(result._tag === "Failure" && result.failure instanceof PullRefused);
  assert.equal(
    result.failure.sign_in_url,
    "https://engine.example.com/connect/start?service=google-health&account=personal"
  );
});

const limited = {
  body: {
    error: {
      code: 429,
      message: "Quota exceeded.",
      status: "RESOURCE_EXHAUSTED",
    },
  },
  headers: { "retry-after": "30" },
  status: 429,
};

test("a refusal by Google Health's API while it is switched off says so, with Google's code", async () => {
  const { run } = standIn(data, {}, () => ({
    body: {
      error: {
        code: 403,
        details: [{ reason: "SERVICE_DISABLED" }],
        status: "PERMISSION_DENIED",
      },
    },
    status: 403,
  }));
  const asked = await run(call(identity, {}));
  assert.ok(
    asked._tag === "Failure" && asked.failure instanceof ServiceRefused
  );
  assert.equal(asked.failure.code, "SERVICE_DISABLED");
  assert.match(asked.failure.reason, /API this needs switched off/u);
});

test("a roll-up only reads, so trouble at Google's end speaks of no change", async () => {
  const { run, sent } = standIn(data, {}, () => ({ body: null, status: 502 }));
  const asked = await run(
    call(rollUp, {
      data_type: "steps",
      from: "2026-12-01",
      to: "2026-12-02",
    })
  );
  assert.ok(
    asked._tag === "Failure" && asked.failure instanceof ServiceRefused
  );
  assert.equal(sent[0]?.method, "POST");
  assert.equal(asked.failure.status, 502);
  assert.doesNotMatch(asked.failure.message, /change/u);
});

test("Google's rate limit before anything was read refuses the pull and says how long to wait", async () => {
  const { run } = standIn(data, {}, () => limited);
  const result = await run(call(pull, {}));
  assert.ok(result._tag === "Failure" && result.failure instanceof PullRefused);
  assert.match(result.failure.reason, /try again in 30 seconds/u);

  const asked = await run(call(identity, {}));
  assert.ok(asked._tag === "Failure" && asked.failure instanceof RateLimited);
  assert.equal(asked.failure.retry_after_seconds, 30);
});

test("Google's rate limit after some pages keeps them, and the next pull goes on from there", async () => {
  // A pass reads tomorrow, today, then yesterday, a request per type and a roll-up each day:
  // the limit comes at yesterday's heart-rate variability, after its heart rate.
  const day = PULLED.length + 1;
  const stop =
    2 * day +
    PULLED.findIndex((each) => each.type === "heart-rate-variability");
  const { run, sent } = standIn(
    data,
    { requestsPerPull: 100 },
    (_sent, index) => (index >= stop ? limited : undefined)
  );
  const result = await run(call(pull, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.more, true);
  assert.equal(sent.length, stop + 1);
  const heart = result.success.records.filter(
    (each) => "kind" in each && each.kind === "heart_rate"
  );
  assert.equal(heart.length, 1);

  const next = standIn(data);
  const after = await next.run(call(pull, { cursor: result.success.cursor }));
  assert.ok(after._tag === "Success");
  // It starts where the limit stopped it, at heart-rate variability.
  assert.equal(
    next.sent[0]?.path,
    "/v4/users/me/dataTypes/heart-rate-variability/dataPoints"
  );
  assert.ok(after.success.records.some((each) => each.type === "sleep"));
});

test("no wide event carries a value, a time, a device or a user id", async () => {
  const { events, run } = watched(data, { requestsPerPull: 100 });
  const pulled = await run(call(pull, {}));
  assert.ok(pulled._tag === "Success");
  await run(call(identity, {}));
  await Effect.runPromise(
    waitFor("the pull's wide event", () =>
      events.some((each) => Predicate.isObject(each.pull))
    )
  );
  const text = eventText(events);
  for (const secret of [
    "72.5",
    "72500",
    "Fitbit Air",
    "iPhone",
    "com.apple.Health",
    "made-up-user-0001",
    "ABC123",
    "made-up-night-0001",
    at(1, "08:00:00"),
    at(1, "06:30:00"),
  ]) {
    assert.ok(!text.includes(secret), `${secret} reached a wide event`);
  }
  const event = events.find((each) => Predicate.isObject(each.pull));
  const counted = asJson(bodyOf(event?.pull));
  assert.equal(counted?.records, pulled.success.records.length);
  assert.deepEqual(counted?.types, { "heart-rate": 1, sleep: 1, weight: 1 });
});

test("points that give no record are counted by why, never named", async () => {
  const unreadable = {
    points: {
      "heart-rate": [
        heartRate(at(1, "08:00:00"), 61),
        // A time, but no value.
        {
          ...heartRate(at(1, "08:01:00"), 62),
          heartRate: {
            sampleTime: heartRate(at(1, "08:01:00"), 62).heartRate.sampleTime,
          },
        },
        // No time.
        {
          dataSource: weight(at(1, "07:00:00"), 72_500).dataSource,
          heartRate: { beatsPerMinute: "63" },
        },
        // No payload of its type.
        { dataSource: weight(at(1, "07:00:00"), 72_500).dataSource },
      ],
      weight: [
        // A time, but no weight.
        {
          ...weight(at(1, "07:00:00"), 72_500),
          weight: {
            sampleTime: weight(at(1, "07:00:00"), 1).weight.sampleTime,
          },
        },
      ],
    },
  };
  const { events, run } = watched(unreadable, { requestsPerPull: 250 });
  const pulled = await run(call(pull, {}));
  assert.ok(pulled._tag === "Success", JSON.stringify(pulled));
  await Effect.runPromise(
    waitFor("the pull's wide event", () =>
      events.some((each) => Predicate.isObject(each.pull))
    )
  );
  const event = events.find((each) => Predicate.isObject(each.pull));
  const counted = asJson(bodyOf(event?.pull));
  assert.deepEqual(counted?.skipped, {
    no_payload: 1,
    no_time: 1,
    no_value: 2,
  });
  assert.deepEqual(counted?.types, { "heart-rate": 1 });
});
