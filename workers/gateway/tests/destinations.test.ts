import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  accountsList,
  historySync,
  DestinationNotAllowed,
} from "../src/contracts.ts";
import {
  decodeDestinations,
  destinationsProblem,
} from "../src/destinations.ts";
import { harness, instance, KEY } from "./harness.ts";

const history = {
  url: "https://history.example.com",
  adminKey: "secret://TEST_HISTORY_KEY",
};
const destinations = decodeDestinations(
  JSON.stringify({
    main: {
      management: { origin: instance.url, secrets: ["TEST_MANAGEMENT_KEY"] },
      history: { origin: history.url, secrets: ["TEST_HISTORY_KEY"] },
    },
  })
);

const denied = [
  {
    fn: accountsList,
    config: { ...instance, url: "https://other.example.com" },
    field: "url",
  },
  {
    fn: accountsList,
    config: { ...instance, managementKey: "secret://OTHER_KEY" },
    field: "managementKey",
  },
  {
    fn: historySync,
    config: {
      ...instance,
      history: { ...history, url: "https://other.example.com" },
    },
    field: "history.url",
  },
  {
    fn: historySync,
    config: {
      ...instance,
      history: { ...history, adminKey: "secret://OTHER_KEY" },
    },
    field: "history.adminKey",
  },
] as const;

await Promise.all(
  denied.map(async ({ fn, config, field }) => {
    await test(`rejects a setting outside GATEWAY_INSTANCES for ${field}`, async () => {
      const stub = harness({}, { instances: [config], destinations });
      const result = await (fn === historySync
        ? stub.run(call(historySync, {}))
        : stub.run(call(accountsList, {})));
      assert.ok(
        result._tag === "Failure" &&
          result.failure instanceof DestinationNotAllowed
      );
      assert.equal(result.failure.instance, "main");
      assert.equal(result.failure.field, field);
      assert.doesNotMatch(
        JSON.stringify(result.failure),
        /OTHER_KEY|other\.example\.com/u
      );
      assert.equal(stub.resolved(), 0);
      assert.deepEqual(stub.seen, []);
    });
  })
);

await test("sends an allowed secret only to the allowed origin", async () => {
  const stub = harness(
    { "auth-files": { body: { files: [] } } },
    { destinations }
  );
  const result = await stub.run(call(accountsList, {}));
  assert.equal(result._tag, "Success");
  assert.equal(stub.resolved(), 1);
  assert.deepEqual(
    stub.seen.map(({ url, authorization }) => ({
      origin: url.origin,
      authorization,
    })),
    [{ origin: instance.url, authorization: `Bearer ${KEY}` }]
  );
});

await test("a GATEWAY_INSTANCES that is unset or does not decode is named once by its code, and allows nothing", () => {
  assert.equal(destinationsProblem(undefined), "gateway_instances_missing");
  assert.equal(
    destinationsProblem('{"main":{"trafficOrigin":"http://127.0.0.1:8317"}}'),
    null
  );
  assert.equal(destinationsProblem("{not json"), "gateway_instances_invalid");
  assert.equal(
    destinationsProblem('{"main":{"trafficOrigin":42}}'),
    "gateway_instances_invalid"
  );
  assert.equal(decodeDestinations("{not json").size, 0);
});
