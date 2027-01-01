// Opening a merge request where one is open already from the same branch into the same one: GitLab refuses
// it with 409 and connect hands on no word of its answer, so the worker looks which one it is.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Answer } from "connect/testing";
import type { WideEvent } from "evlog";
import { call } from "iii-effect";
import { test } from "vitest";

import { createMrAny, ServiceRefused } from "../src/contracts.ts";
import {
  fromSession,
  gate,
  gitlab,
  mergeRequest,
  ok,
  project,
  SESSION,
} from "./fixtures.ts";

const P = "/api/v4/projects/team%2Fengine";
const input = {
  project: "team/engine",
  source_branch: "fix/thing",
  title: "Fix the thing",
};

/** Opening it where GitLab answers the write with `status`, and the look for open ones with `found`. */
const opened = async (found: Answer, status = 409) => {
  gate.clear();
  gate.allow(createMrAny, input, SESSION);
  const events: WideEvent[] = [];
  const { run, sent } = gitlab(
    ({ method, path }) => {
      if (method === "POST") {
        return { body: { message: ["words of the service"] }, status };
      }
      return path === P ? ok(project) : found;
    },
    {
      onEvent: (event) => {
        events.push(event);
      },
    }
  );
  const result = await run(call(createMrAny, input, fromSession));
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  const { failure } = result;
  assert.ok(failure instanceof ServiceRefused);
  assert.equal(failure.status, status);
  assert.doesNotMatch(JSON.stringify(failure), /words of the service/u);
  return { events: JSON.stringify(events), reason: failure.reason, sent };
};

test("the one that is open is named, with its address", async () => {
  const { events, reason, sent } = await opened(ok([mergeRequest]));
  assert.match(
    reason,
    /^Nothing was opened: !12 is open already .*\(https:\/\/gitlab\.example\.com\/team\/engine\/-\/merge_requests\/12\)/u
  );
  assert.deepEqual(sent.map(wentTo), [
    `GET ${P}`,
    `POST ${P}/merge_requests`,
    "GET /api/v4/projects/42/merge_requests?per_page=100&source_branch=fix%2Fthing&state=opened&target_branch=main",
  ]);
  // The address holds the project's path, which no log line gets from a refusal.
  assert.doesNotMatch(events, /merge_requests\/12/u);
});

test("one from a fork's branch of the same name is not it", async () => {
  const { reason } = await opened(
    ok([{ ...mergeRequest, source_project_id: 77 }])
  );
  assert.doesNotMatch(reason, /!12/u);
});

test.each([
  ["none is found", ok([])],
  ["the look is refused", { body: null, status: 403 }],
])("the refusal stays as it came where %s", async (_when, found) => {
  const { reason } = await opened(found);
  assert.doesNotMatch(reason, /Nothing was opened/u);
});

test("any other refusal is not looked into", async () => {
  const { sent } = await opened(ok([mergeRequest]), 422);
  assert.equal(sent.length, 2);
});
