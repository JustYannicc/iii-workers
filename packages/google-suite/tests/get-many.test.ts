// getMany's one request: each name once, in the order given, and none of them in the template connect
// records.
import assert from "node:assert/strict";

import type { ServiceCall } from "connect/service";
import { Effect } from "effect";
import { test } from "vitest";

import { getMany } from "../src/index.ts";

test("each name is a placeholder of its own, and none stands in the path", async () => {
  const asked: ServiceCall[] = [];
  const answer = await Effect.runPromise(
    getMany(
      {
        send: (request) =>
          Effect.sync(() => {
            asked.push(request);
            return "answered";
          }),
      },
      {
        account: "work",
        name: "resourceNames",
        path: "/v1/people:batchGet",
        query: { personFields: "names" },
        values: ["people/c1", "people/c2"],
      }
    )
  );
  assert.equal(answer, "answered");
  assert.deepEqual(asked, [
    {
      account: "work",
      method: "GET",
      params: { resourceNames_0: "people/c1", resourceNames_1: "people/c2" },
      path: "/v1/people:batchGet?resourceNames={resourceNames_0}&resourceNames={resourceNames_1}",
      query: { personFields: "names" },
    },
  ]);
});
