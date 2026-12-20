import assert from "node:assert/strict";
import { once } from "node:events";
import { IncomingMessage, request } from "node:http";

import { memoryState } from "iii-effect";
import { test } from "vitest";

import { bodyLimit } from "../src/request-body.ts";
import { identity, key, withDoor } from "./cap-door-fixture.ts";
import { KEYS, raw } from "./limits-door-fixture.ts";

const send = async (port: number, client: string, body: string) => {
  const res = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
    method: "POST",
    headers: { "x-api-key": client, "content-type": "application/json" },
    body,
  });
  return { status: res.status, text: await res.text() };
};

test("repeated top-level fields never reach the proxy or consume a capped request, uncapped bodies still pass", async () => {
  await withDoor(
    memoryState(),
    async (port, _events, reached) => {
      const repeated = '{"model":"first","model":"second"}';
      const invalid = await send(port, key, repeated);
      assert.equal(invalid.status, 400);
      assert.equal(invalid.text, '{"error":{"code":"invalid_request"}}');
      const chunked = request({
        host: "127.0.0.1",
        port,
        path: "/v1/responses",
        method: "POST",
        headers: { "x-api-key": key },
      });
      const answer = once(chunked, "response");
      chunked.write(`{"n":1,"input":"${"a".repeat(300_000)}`);
      chunked.end('","\\u006e":2}');
      const answers: unknown[] = await answer;
      const [response] = answers;
      assert.ok(response instanceof IncomingMessage);
      response.resume();
      assert.equal(response.statusCode, 400);
      assert.deepEqual(reached, []);
      const uncapped = await send(port, KEYS.wide, repeated);
      assert.equal(uncapped.status, 200);
      const accepted = await send(
        port,
        key,
        '{"model":"example","n":1,"metadata":{"n":2}}'
      );
      assert.equal(accepted.status, 200);
      assert.deepEqual(reached, ["POST", "POST"]);
    },
    [{ ...identity, requests: 1 }]
  );
});

test("the capped buffer refuses oversized uploads before opening a proxy connection", async () => {
  await withDoor(memoryState(), async (port, _events, reached) => {
    const answer = await raw(
      port,
      "/v1/responses",
      [`x-api-key: ${key}`, `Content-Length: ${bodyLimit + 1}`],
      "POST"
    );
    assert.equal(answer.status, 413);
    assert.deepEqual(reached, []);
  });
});

test("an unrelated undecodable query name leaves authentication intact, a malformed key value still fails", async () => {
  await withDoor(memoryState(), async (port, _events, reached) => {
    const accepted = await raw(
      port,
      `/v1/messages?bad%zz=probe&key=${key}`,
      [],
      "POST",
      '{"model":"example"}'
    );
    assert.equal(accepted.status, 200);
    const blocked = await raw(
      port,
      `/v1/messages?%zz=probe&auth_token=${key}`,
      [],
      "POST",
      '{"model":"example"}'
    );
    assert.equal(blocked.status, 429);
    const invalid = await raw(port, "/v1/messages?bad%zz=probe&k%65y=%zz");
    assert.equal(invalid.status, 400);
    assert.deepEqual(reached, ["POST"]);
  });
});

test("duplicate fields in generation and reasoning settings are refused before dispatch, including escaped names", async () => {
  await withDoor(
    memoryState(),
    async (port, _events, reached) => {
      const bodies = [
        '{"reasoning":{"effort":"high","effort":"none"}}',
        '{"thinking":{"budget_tokens":300,"budget_tokens":0}}',
        '{"output_config":{"effort":"high","effort":"low"}}',
        '{"generationConfig":{"thinkingConfig":{"thinkingBudget":20,"thinkingBudget":1}}}',
        '{"generation_config":{"thinking_config":{"thinking_budget":90,"thinking_budget":1}}}',
        '{"generation_config":{"thinkingConfig":{"thinkingLevel":"HIGH","thinking\\u004cevel":"LOW"}}}',

        '{"generationConfig":{"candidateCount":4,"candidateCount":1}}',
        '{"generation_config":{"candidate_count":4,"candidate_count":1}}',
        '{"genera\\u0074ionConfig":{"candidateCount":4,"candidate\\u0043ount":1}}',
        '{"generation_config":{"nested":{"n":2},"other":"a","other":"b"}}',
      ];
      const replies = await Promise.all(
        bodies.map(async (body) => await send(port, key, body))
      );
      for (const res of replies) {
        assert.equal(res.status, 400);
        assert.equal(res.text, '{"error":{"code":"invalid_request"}}');
      }
      assert.deepEqual(reached, []);
      const accepted = await send(
        port,
        key,
        '{"model":"example","generationConfig":{"candidateCount":2,"nested":{"x":2,"x":1}},"generation_config":{"candidate_count":1}}'
      );
      assert.equal(accepted.status, 200);
    },
    [{ ...identity, requests: 1 }]
  );
});
