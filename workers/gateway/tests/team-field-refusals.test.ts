import assert from "node:assert/strict";
import { once } from "node:events";

import type { Schema } from "effect";
import { test } from "vitest";
import { WebSocket } from "ws";

import { parseInference } from "../src/team/request.ts";
import type { Operation } from "../src/team/request.ts";
import { inbox, listen } from "./team-door-fixture.ts";

const selections = {
  n: 2,
  candidateCount: 3,
  candidate_count: 2,
  generationConfig: { candidateCount: 2 },
  generation_config: { temperature: 1 },
  functions: [{ name: "read" }],
  function_call: { name: "read" },
  web_search_options: {},
  modalities: ["text", "audio"],
  audio: { voice: "alloy", format: "wav" },
  output_format: { type: "json_schema", schema: { type: "object" } },
  container: "prior",
  thread: { type: "continue", previous_message_id: "prior" },
  stream_id: "lane",
  max_tool_calls: 1,
  max_reasoning_tokens: 128,
  inference_geo: "us",
  storage_routing: { type: "external" },
  request_country: null,
  billing_policy: { type: "billing_policy", bill_to: "user_profile" },
  fallback_credit_token: "private",
  fallbacks: "default",
  moderation: { model: "moderator" },
  prompt_cache_retention: "in_memory",
};

const paths: Operation[] = [
  "/v1/messages",
  "/v1/responses",
  "/v1/chat/completions",
];
const input = (path: Operation) =>
  path === "/v1/responses"
    ? { model: "alias", input: "hello" }
    : {
        model: "alias",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 32,
      };

const unsupported = (field: string) => ({
  code: `${field}_unsupported`,
  message:
    field === "stream"
      ? "Team WebSocket requests do not support stream: false."
      : `Team requests do not support ${field}.`,
});

test.each(Object.entries(selections))(
  "team POST refuses %s by name before dispatch",
  async (field, value) => {
    const d = await listen();
    try {
      await Promise.all(
        paths.map(async (path) => {
          const response = await fetch(d.http + path, {
            method: "POST",
            headers: d.headers,
            body: JSON.stringify({ ...input(path), [field]: value }),
          });
          assert.equal(response.status, 400);
          assert.equal(response.headers.get("retry-after"), null);
          assert.deepEqual(await response.json(), {
            error: unsupported(field),
          });
        })
      );
      assert.deepEqual(d.turns, []);
    } finally {
      d.close();
    }
  }
);

test.each(Object.entries({ ...selections, stream: false }))(
  "WebSocket refuses %s by name and accepts a fresh turn",
  async (field, value) => {
    const d = await listen();
    try {
      const ws = new WebSocket(d.ws, { headers: d.headers });
      const frames = inbox(ws);
      await once(ws, "open");
      const turn = { type: "response.create", ...input("/v1/responses") };
      ws.send(JSON.stringify({ ...turn, [field]: value }));
      assert.equal(
        await frames.next(),
        JSON.stringify({
          type: "error",
          status: 400,
          error: unsupported(field),
        })
      );
      assert.deepEqual(d.turns, []);
      ws.send(JSON.stringify(turn));
      assert.equal(await frames.next(), '{"type":"response.created"}');
      assert.equal(await frames.next(), '{"type":"response.completed"}');
      assert.equal(d.turns.length, 1);
    } finally {
      d.close();
    }
  }
);

const chat = (extra: Readonly<Record<string, Schema.Json>>) =>
  parseInference(
    "/v1/chat/completions",
    Buffer.from(JSON.stringify({ model: "alias", ...extra })),
    false
  );

test("equivalent defaults, empty selections and optional hints keep generation bytes", () => {
  const hints = {
    type: "message",
    client_metadata: { tag: "local" },
    metadata: { private: true },
    user: "member",
    safety_identifier: "member",
    event_id: "request",
    prompt_cache_key: "session",
    prompt_cache_options: { ttl: "24h" },
    service_tier: "flex",
    access_programs: { program: "custom" },
    context_management: { edits: [{ type: "future" }] },
    speed: "fast",
    diagnostics: { previous_message_id: "prior" },
    safeguards: { type: "dangerous_tool_use" },
    image: { context_compression: "enabled" },
    prediction: { type: "content", content: "private" },
    background_options: { completion_window: "2h" },
    thread: { type: "create" },
    n: 1,
    candidateCount: 1,
    candidate_count: 1,
    generationConfig: { candidateCount: 1 },
    generation_config: { candidate_count: 1 },
    modalities: ["text"],
    functions: [],
    function_call: "auto",
    fallbacks: [],
    audio: null,
    moderation: null,
    output_format: null,
    extra: "unknown",
  };
  const request = chat(hints);
  assert.equal(request?.affinity, "session");
  assert.deepEqual(
    request?.body("canonical"),
    Buffer.from('{"store":false,"model":"canonical"}')
  );
  for (const extra of [
    { function_call: "none", tools: [{ type: "function", name: "read" }] },
    { generationConfig: {}, generation_config: {} },
    { thread: {}, container: null, stream_id: null },
    { n: null, modalities: [], functions: null, function_call: null },
    {
      max_tool_calls: null,
      prompt_cache_retention: null,
      billing_policy: null,
    },
    { stream: false },
  ]) {
    assert.ok(chat(extra));
  }
});

test("streaming Chat still requests usage and omits obfuscation options", () => {
  const request = chat({
    stream: true,
    stream_options: { include_usage: false, include_obfuscation: false },
  });
  assert.deepEqual(
    request?.body("canonical"),
    Buffer.from(
      '{"stream":true,"stream_options":{"include_usage":true},"store":false,"model":"canonical"}'
    )
  );
});

test("an active selection cannot hide beside a default", () => {
  for (const extra of [
    { n: 0 },
    { n: "1" },
    { max_reasoning_tokens: 0 },
    { modalities: ["audio"] },
    { request_country: "CH" },
    { generationConfig: { candidate_count: 1, candidateCount: 2 } },
    { generation_config: { candidateCount: 1, topP: 0.5 } },
    { thread: { type: "create", previous_message_id: "prior" } },
    { thread: { previous_message_id: "prior" } },
    { function_call: "none", functions: [{ name: "read" }] },
    { fallbacks: [{ model: "another" }] },
    { web_search_options: { search_context_size: "high" } },
  ]) {
    assert.equal(chat(extra), undefined);
  }
});

const parse = (fields: string) =>
  parseInference(
    "/v1/responses",
    Buffer.from(`{"model":"alias",${fields}}`),
    false
  );

test("only the final decoded top-level selection matters", () => {
  assert.equal(parse('"n":1,"\\u006e":2'), undefined);
  const nested = '"input":[{"n":3,"thread":{"type":"continue"}}]';
  assert.deepEqual(
    parse(`"n":2,"n":1,${nested}`)?.body("canonical"),
    Buffer.from(`{${nested},"store":false,"model":"canonical"}`)
  );
});
