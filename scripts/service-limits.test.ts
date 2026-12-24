// A service says what it publishes of its limits, or waits on a list that only shrinks.
import assert from "node:assert/strict";
import path from "node:path";

import { test } from "vitest";

import type { Service } from "../workers/connect/src/contracts.ts";
import { readingsIn } from "../workers/connect/src/limit-readings.ts";
import type { Answered } from "../workers/connect/src/limit-readings.ts";
import { servicesOf } from "./connection-sources.ts";
import { serviceLimitProblems } from "./service-limits.ts";

const silent: Service = {
  api: { base_url: "https://api.silent.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "silent",
  name: "Silent",
};
const saying = (limits: NonNullable<Service["api"]["limits"]>): Service => ({
  ...silent,
  api: { ...silent.api, limits },
});

test("a service that says nothing of its limits is named, with what to write", () => {
  const [problem, ...rest] = serviceLimitProblems([silent], {});
  assert.equal(rest.length, 0);
  assert.equal(serviceLimitProblems([saying({ headers: [] })], {}).length, 1);
  assert.match(problem ?? "", /the service silent .*Fix: api\.limits/u);
});

test("the usual headers, a published limit and none each say it", () => {
  assert.deepEqual(
    serviceLimitProblems(
      [
        saying({}),
        saying("none"),
        saying({ headers: [], published: "allows 100 requests a minute" }),
        { ...silent, connecting: { not_yet: "It waits for its API." } },
      ],
      {}
    ),
    []
  );
});

test("one that waits is let be, and comes off the list once it says it or is gone", () => {
  const waiting = { silent: "its pages could not be read" };
  assert.deepEqual(serviceLimitProblems([silent], waiting), []);
  assert.match(
    serviceLimitProblems([saying({})], waiting)[0] ?? "",
    /take it off/u
  );
  assert.match(serviceLimitProblems([], waiting)[0] ?? "", /take it off/u);
});

const NOW = Date.UTC(2026, 11, 24, 12);
const root = path.join(import.meta.dirname, "..");

/** What a worker's own description makes of an answer as the vendor's page has it. */
const reads = async (
  worker: string,
  id: string,
  answer: Partial<Answered>
): Promise<readonly string[]> => {
  const services = await servicesOf(path.join(root, "workers", worker));
  const service = services.find((each) => each.id === id);
  assert.ok(service, id);
  return readingsIn(
    service,
    { body: null, headers: {}, path: "/", status: 200, ...answer },
    NOW
  ).flatMap(({ readings }) =>
    readings.map(
      ({ counts, limit, remaining, unit, used }) =>
        `${remaining ?? "?"} of ${limit ?? "?"} ${unit}${used === undefined ? "" : `, ${used} used`}${counts === undefined ? "" : `, ${counts}`}`
    )
  );
};

test("each kind of declaration against the answer its vendor documents", async () => {
  assert.deepEqual(
    await reads("jira", "jira", {
      headers: {
        "beta-ratelimit":
          '"jira-burst-based";r=3;t=1, "global-app-quota";r=11000;t=600',
        "beta-ratelimit-policy":
          '"jira-burst-based";q=100;w=1, "global-app-quota";q=65000;w=3600',
        "x-ratelimit-limit": "350",
        "x-ratelimit-remaining": "349",
      },
    }),
    ["11000 of 65000 points, all_accounts"]
  );
  assert.deepEqual(
    await reads("gitlab", "gitlab", {
      headers: {
        "ratelimit-limit": "84",
        "ratelimit-name": "throttle_authenticated_api",
        "ratelimit-observed": "40",
        "ratelimit-remaining": "4960",
        "ratelimit-reset": String(NOW / 1000 + 600),
      },
    }),
    ["4960 of 5000 requests"]
  );
  assert.deepEqual(
    await reads("zendesk", "zendesk", {
      headers: { "x-rate-limit": "700", "x-rate-limit-remaining": "699" },
    }),
    ["699 of 700 requests"]
  );
  assert.deepEqual(
    await reads("google-drive", "google-drive", {
      body: { storageQuota: { limit: "16106127360", usage: "1073741824" } },
      path: "/drive/v3/about",
    }),
    ["15032385536 of 16106127360 bytes"]
  );
  const account = { is_premium: true, max_alias_free_plan: 10 };
  const ask = { body: account, path: "/api/user_info" };
  assert.deepEqual(await reads("simplelogin", "simplelogin", ask), []);
  assert.deepEqual(
    await reads("simplelogin", "simplelogin", {
      ...ask,
      body: { ...account, is_premium: false },
    }),
    ["? of 10 aliases"]
  );
});
