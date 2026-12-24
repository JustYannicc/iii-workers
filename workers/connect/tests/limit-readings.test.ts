import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import type { Service } from "../src/contracts.ts";
import { readingsIn } from "../src/limit-readings.ts";
import { isLow, renewsAt, shareLeft } from "../src/limit-share.ts";

const now = Date.UTC(2026, 0, 1, 12);
const HOUR = 3_600_000;

const read = (
  headers: Readonly<Record<string, string>>,
  limits?: Service["api"]["limits"],
  body: Schema.Json = null,
  path = "/me"
) => {
  const declared = limits === undefined ? undefined : { limits };
  return readingsIn(
    { api: { base_url: "https://api.example.com", ...declared } },
    { body, headers, path, status: 200 },
    now
  ).flatMap(({ readings }) => readings);
};

const core = {
  limit: 5000,
  name: "core",
  observed_at: now,
  remaining: 4812,
  resets_at: now + HOUR,
  unit: "requests",
};

test("the common headers, whichever way the reset is written", () => {
  const headers = {
    "x-ratelimit-limit": "5000",
    "x-ratelimit-remaining": "4812",
    "x-ratelimit-resource": "core",
  };
  for (const reset of [
    "3600",
    String((now + HOUR) / 1000),
    String(now + HOUR),
    "2026-01-01T13:00:00Z",
    "Thu, 01 Jan 2026 13:00:00 GMT",
  ]) {
    assert.deepEqual(read({ ...headers, "x-ratelimit-reset": reset }), [core]);
  }
  for (const reset of ["soon", "-5", "2026-01-01T13:00:00", "99999999999999"]) {
    const [reading] = read({ ...headers, "x-ratelimit-reset": reset });
    assert.equal(reading?.remaining, 4812);
    assert.equal(reading.resets_at, undefined, reset);
  }
});

test("each family alone, never the limit of one with the count of another", () => {
  for (const family of ["ratelimit", "x-rate-limit"]) {
    const [reading] = read({
      [`${family}-limit`]: "100, 100;w=60, 1000;w=3600",
      [`${family}-remaining`]: "7",
    });
    assert.deepEqual(reading, {
      every_seconds: 60,
      limit: 100,
      name: "requests",
      observed_at: now,
      remaining: 7,
      unit: "requests",
    });
  }
  assert.deepEqual(
    read({ "ratelimit-limit": "100", "x-ratelimit-remaining": "7" }),
    []
  );
});

test("the ratelimit field, one reading for each policy it names but a burst of a second", () => {
  assert.deepEqual(
    read({
      ratelimit: '"second";r=0;t=1, "minute";r=9;t=5, "day";r=40;t=600',
      "ratelimit-policy":
        '"second";q=5;w=1, "minute";q=10;w=60, "day";q=1000;w=86400',
    }),
    [
      {
        every_seconds: 60,
        limit: 10,
        name: "minute",
        observed_at: now,
        remaining: 9,
        resets_at: now + 5000,
        unit: "requests",
      },
      {
        every_seconds: 86_400,
        limit: 1000,
        name: "day",
        observed_at: now,
        remaining: 40,
        resets_at: now + 600_000,
        unit: "requests",
      },
    ]
  );
});

test("a service's own headers replace the common ones, and none reads nothing", () => {
  const headers = {
    "x-quota": "100",
    "x-quota-used": "90",
    "x-ratelimit-limit": "5",
    "x-ratelimit-remaining": "0",
  };
  assert.deepEqual(
    read(headers, {
      headers: [
        {
          every_seconds: 86_400,
          limit: "x-quota",
          name: "calls",
          used: "x-quota-used",
        },
      ],
    }),
    [
      {
        every_seconds: 86_400,
        limit: 100,
        name: "calls",
        observed_at: now,
        remaining: 10,
        unit: "requests",
      },
    ]
  );
  assert.deepEqual(read(headers, "none"), []);
  assert.deepEqual(read(headers, { headers: [] }), []);
});

test("a limit header that counts something else is left out, and the header that names the limit used", () => {
  // GitLab's limit is scaled to a minute, while what was used and what is left count the hour.
  const headers = {
    "ratelimit-limit": "84",
    "ratelimit-name": "throttle_authenticated_api",
    "ratelimit-observed": "40",
    "ratelimit-remaining": "4960",
  };
  const [reading] = read(headers, {
    headers: [
      {
        name: "requests",
        name_from: "ratelimit-name",
        remaining: "ratelimit-remaining",
        used: "ratelimit-observed",
      },
    ],
  });
  assert.deepEqual(
    [reading?.name, reading?.remaining, reading?.limit],
    ["throttle_authenticated_api", 4960, 5000]
  );
});

test("a field under a service's own name, whose count is left out while there is plenty", () => {
  const limits = {
    headers: [
      {
        field: "beta-ratelimit",
        policy: "beta-ratelimit-policy",
        unit: "points",
      },
    ],
  } as const;
  const policy = {
    "beta-ratelimit-policy": '"global-app-quota";q=65000;w=3600',
  };
  const plenty = {
    every_seconds: 3600,
    limit: 65_000,
    name: "global-app-quota",
    observed_at: now,
    resets_at: now + 600_000,
    unit: "points",
  };
  assert.deepEqual(
    read({ ...policy, "beta-ratelimit": '"global-app-quota";t=600' }, limits),
    [plenty]
  );
  assert.deepEqual(
    read(
      { ...policy, "beta-ratelimit": '"global-app-quota";r=1100;t=600' },
      limits
    ),
    [{ ...plenty, remaining: 1100 }]
  );
});

const credits = {
  answers: [
    {
      included: "/data/plan",
      name: "credits",
      path: "/usage",
      period_end: "/data/end",
      remaining: "/data/left",
      unit: "credits",
    },
  ],
} as const;

test("figures of an answer, at the path the description names alone", () => {
  const body = { data: { end: "2026-02-01T00:00:00Z", left: 420, plan: 3000 } };
  assert.deepEqual(read({}, credits, body, "/usage"), [
    {
      included: 3000,
      name: "credits",
      observed_at: now,
      period_end: Date.UTC(2026, 1, 1),
      remaining: 420,
      unit: "credits",
    },
  ]);
  assert.deepEqual(read({}, credits, body, "/other"), []);
});

test("a cap that holds on one plan alone, and a count without a cap", () => {
  const limits = {
    answers: [
      {
        limit: "/most",
        name: "plan",
        only_if: { at: "/paid", is: false },
        path: "/me",
        unit: "aliases",
      },
      { name: "aliases", path: "/stats", unit: "aliases", used: "/count" },
    ],
  } as const;
  const base = { observed_at: now, unit: "aliases" };
  assert.deepEqual(read({}, limits, { most: 10, paid: false }), [
    { ...base, limit: 10, name: "plan" },
  ]);
  assert.deepEqual(read({}, limits, { most: 10, paid: true }), []);
  assert.deepEqual(read({}, limits, { count: 312 }, "/stats"), [
    { ...base, name: "aliases", used: 312 },
  ]);
});

test("nothing is made of an answer that does not say it", () => {
  for (const body of [
    null,
    "text",
    {},
    { data: null },
    { data: { left: -1 } },
    { data: { left: "many" } },
    { data: { left: null, plan: 3000 } },
  ]) {
    assert.deepEqual(read({}, credits, body, "/usage"), []);
  }
  // A number in a body is never a delay: only a header counts seconds from now.
  const [reading] = read({}, credits, { data: { end: 30, left: 1 } }, "/usage");
  assert.equal(reading?.period_end, undefined);
});

test("a limit of nothing is no limit, and figures that do not fit keep only what is left", () => {
  assert.deepEqual(
    read({ "x-ratelimit-limit": "0", "x-ratelimit-remaining": "0" }),
    [{ name: "requests", observed_at: now, remaining: 0, unit: "requests" }]
  );
  const [reading] = read({
    "x-ratelimit-limit": "10",
    "x-ratelimit-remaining": "50",
  });
  assert.equal(reading?.limit, undefined);
  assert.equal(reading?.remaining, 50);
});

test("a window longer than a reading holds is no window", () => {
  const [reading] = read({
    "ratelimit-limit": "100, 100;w=99999999",
    "ratelimit-remaining": "7",
  });
  assert.equal(reading?.remaining, 7);
  assert.equal(reading.every_seconds, undefined);
});

test("little is left at the share the setting names, until the limit renews", () => {
  const reading = { ...core, remaining: 500, unit: "requests" } as const;
  assert.equal(shareLeft(reading, now), 0.1);
  assert.equal(isLow(reading, 10, now), true);
  assert.equal(isLow(reading, 9, now), false);
  assert.equal(isLow({ ...reading, remaining: 0 }, 0, now), true);
  assert.equal(isLow(reading, 10, now + HOUR), false);
  // More than the plan gives is not little, and without a whole nobody can say.
  const extra = { included: 3000, name: "credits", observed_at: now };
  assert.equal(
    isLow({ ...extra, remaining: 4000, unit: "credits" }, 90, now),
    false
  );
  assert.equal(
    shareLeft({ name: "x", observed_at: now, remaining: 3, unit: "usd" }, now),
    undefined
  );
  assert.equal(
    renewsAt({ ...extra, every_seconds: 60, unit: "requests" }),
    now + 60_000
  );
});
