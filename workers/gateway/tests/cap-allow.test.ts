import assert from "node:assert/strict";

import { Schema } from "effect";
import { memoryState } from "iii-effect";
import { test } from "vitest";

import { settings } from "../src/settings.ts";
import { identity, key, withDoor } from "./cap-door-fixture.ts";
import { KEYS } from "./limits-door-fixture.ts";

const model = "private-request-model(low)";
const endpoint = "/v1/chat/completions";
const cap = {
  ...identity,
  models: [model],
  endpoints: [endpoint],
  requests: 1,
} as const;
const post = async (
  port: number,
  path: string,
  body: string,
  client: string = key
) => {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "x-api-key": client, "content-type": "application/json" },
    body,
  });
  return { status: response.status, text: await response.text() };
};

test("a cap must name both lists, including on an existing key", () => {
  const { models, endpoints, ...old } = cap;
  for (const entry of [
    old,
    { ...old, models },
    { ...old, endpoints },
    { ...cap, models: [] },
    { ...cap, endpoints: [] },
    { ...cap, models: [""] },
    { ...cap, endpoints: [""] },
    { ...cap, endpoints: ["/v1/chat/completions?other"] },
    { ...cap, endpoints: ["/v1/chat/completions/"] },
    { ...cap, endpoints: ["/v1//chat/completions"] },
    { ...cap, endpoints: ["/v1/chat%2Fcompletions"] },
    { ...cap, endpoints: ["/v1/iii/limits"] },
  ]) {
    const result = Schema.decodeUnknownResult(settings.schema)({
      caps: [entry],
    });
    assert.equal(result._tag, "Failure");
    assert.ok(!result.failure.message.includes(cap.sha256));
  }
  assert.deepEqual(
    Schema.decodeUnknownSync(settings.schema)({ caps: [cap] }).caps,
    [cap]
  );
});

test.each([
  ["/v1/responses", JSON.stringify({ model })],
  [`${endpoint}/more`, JSON.stringify({ model })],
  ["/v1/Chat/completions", JSON.stringify({ model })],
  [endpoint, '{"model":"private-request-model"}'],
  [endpoint, '{"model":"private-request-model(high)"}'],
  [endpoint, '{"model":"PRIVATE-REQUEST-MODEL(low)"}'],
  [endpoint, '{"model":"private-request-model(low) "}'],
  [endpoint, JSON.stringify({ model, extra_body: {} })],
  [endpoint, JSON.stringify({ model, extra_body: null })],
  [endpoint, JSON.stringify({ model, nested: { extra_body: false } })],
  [endpoint, '{"model":"private-request-model(low)","extra\\u005fbody":1}'],
  [endpoint, "{}"],
  [endpoint, '{"model":null}'],
  [endpoint, '{"model":3}'],
  [endpoint, "{bad json"],
] as const)("a capped key cannot dispatch %s %s", async (path, body) => {
  await withDoor(
    memoryState(),
    async (port, events, reached) => {
      const refused = await post(port, path, body);
      assert.equal(refused.status, 403);
      assert.deepEqual(JSON.parse(refused.text), {
        type: "error",
        error: {
          type: "permission_error",
          code: "cap_not_allowed",
          message:
            path === endpoint
              ? "This model isn't on this key's list."
              : "This path isn't on this key's list.",
        },
      });
      assert.deepEqual(reached, []);
      assert.ok(!events.some((event) => event.action === "gateway::turn"));
    },
    [cap]
  );
});

test("only an exact match spends a slot and other keys keep their own access", async () => {
  await withDoor(
    memoryState(),
    async (port, _events, reached) => {
      const refused = await post(port, endpoint, '{"model":"other"}');
      assert.equal(refused.status, 403);
      const body = JSON.stringify({
        model,
        messages: [{ role: "user", content: "extra_body" }],
      });
      const ok = await post(port, `${endpoint}?stream=true`, body);
      assert.equal(ok.status, 200);
      const exhausted = await post(port, endpoint, body);
      assert.equal(exhausted.status, 429);
      const stillRefused = await post(
        port,
        endpoint,
        JSON.stringify({ model, extra_body: {} })
      );
      assert.equal(stillRefused.status, 403);
      const uncapped = await post(
        port,
        "/v1/responses",
        '{"model":"other","extra_body":{}}',
        KEYS.wide
      );
      assert.equal(uncapped.status, 200);
      assert.deepEqual(reached, ["POST", "POST"]);
    },
    [cap]
  );
});
