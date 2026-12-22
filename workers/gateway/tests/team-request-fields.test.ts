import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import { requestFields } from "../src/team/request-fields.ts";
import { parseInference } from "../src/team/request.ts";
import { clientFields } from "./team-client-fields.ts";

const missing = (fields: readonly string[]) =>
  fields.filter((key) => !Object.hasOwn(requestFields, key));

test.each(Object.entries(clientFields))(
  "every %s request field has a decision",
  (_source, names) => {
    assert.deepEqual(missing(names), []);
    assert.equal(new Set(names).size, names.length);
  }
);

const parse = (key: string, value: Schema.Json) =>
  parseInference(
    "/v1/messages",
    Buffer.from(JSON.stringify({ model: "alias", [key]: value })),
    false
  );

test("a new client field requires review but does not break running clients", () => {
  assert.deepEqual(missing([...clientFields.messages, "new_option"]), [
    "new_option",
  ]);
  assert.deepEqual(
    parse("new_option", "private")?.body("canonical"),
    Buffer.from('{"model":"canonical"}')
  );
});

test("all decisions have a source and a behavior case", () => {
  const names = new Set(Object.values(clientFields).flat());
  assert.deepEqual(new Set(Object.keys(requestFields)), names);
  assert.deepEqual(
    new Set([
      ...copied,
      ...references,
      ...omitted,
      ...refused,
      "type",
      "generate",
      "model",
      "store",
      "background",
      "prompt",
      "prompt_cache_key",
    ]),
    names
  );
  assert.equal(parse("model", "alias")?.model, "alias");
  assert.equal(parse("generate", false), undefined);
  assert.equal(parse("store", true), undefined);
  assert.equal(parse("background", true), undefined);
  assert.equal(parse("prompt", {}), undefined);
  assert.equal(parse("prompt_cache_key", "session")?.affinity, "session");
  assert.deepEqual(
    parse("type", "message")?.body("canonical"),
    Buffer.from('{"model":"canonical"}')
  );
});

const omitted = `
  metadata client_metadata user safety_identifier event_id prompt_cache_options
  service_tier speed access_programs context_management diagnostics safeguards
  prediction image background_options
`
  .trim()
  .split(/\s+/u);

test.each(omitted)("the parser withholds %s regardless of its shape", (key) => {
  for (const value of [
    null,
    false,
    0,
    "private",
    ["private"],
    { tag: "private" },
  ]) {
    assert.deepEqual(
      parse(key, value)?.body("canonical"),
      Buffer.from('{"model":"canonical"}')
    );
  }
});

const refused = `
  compaction thread functions function_call web_search_options n candidateCount
  candidate_count generationConfig generation_config modalities audio output_format
  container stream_id max_tool_calls max_reasoning_tokens inference_geo storage_routing
  request_country billing_policy fallback_credit_token fallbacks moderation prompt_cache_retention
`
  .trim()
  .split(/\s+/u);

test.each(refused)(
  "the parser refuses active %s and checks explicit null",
  (key) => {
    assert.equal(parse(key, { selection: "private" }), undefined);
    assert.equal(parse(key, null) === undefined, key === "request_country");
  }
);

const copied = `
  input messages instructions system stream stream_options tool_choice tools
  parallel_tool_calls response_format text max_tokens max_output_tokens
  max_completion_tokens temperature top_p top_k stop stop_sequences seed
  frequency_penalty presence_penalty reasoning reasoning_effort include truncation
  thinking output_config cache_control verbosity logprobs top_logprobs logit_bias
`
  .trim()
  .split(/\s+/u);

test.each(copied)("the parser keeps %s on the outgoing body", (key) => {
  const value = key === "tools" ? [] : "auto";
  assert.deepEqual(
    parse(key, value)?.body("canonical"),
    Buffer.from(JSON.stringify({ [key]: value, model: "canonical" }))
  );
});

const references = `
  previous_response_id conversation file_id vector_store_ids container_id
  assistant_id thread_id mcp_servers session_id prompt_id
`
  .trim()
  .split(/\s+/u);

test.each(references)(
  "shared reference %s is only data in an omitted field",
  (key) => {
    assert.equal(parse(key, "prior"), undefined);
    for (const field of omitted) {
      assert.ok(parse(field, { [key]: "prior" }));
    }
    assert.ok(parse(key, null));
  }
);
