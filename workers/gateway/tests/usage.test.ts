import assert from "node:assert/strict";
import { test } from "node:test";

import { usageReader } from "../src/usage.ts";

const feedAll = (streamed: boolean, text: string, pieces = 1) => {
  const reader = usageReader(streamed);
  const bytes = new TextEncoder().encode(text);
  const size = Math.ceil(bytes.length / pieces);
  for (let at = 0; at < bytes.length; at += size) {
    reader.feed(bytes.subarray(at, at + size));
  }
  return reader.done();
};

await test("Anthropic stream: input and cache from message_start, output from the last message_delta, across split pieces", () => {
  const stream = [
    'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-haiku-5-5","usage":{"input_tokens":40,"cache_creation_input_tokens":5,"cache_read_input_tokens":9,"output_tokens":1}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"the model said usage"}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":21}}\n\n',
  ].join("");
  assert.deepEqual(feedAll(true, stream, 7), {
    cacheRead: 9,
    cacheWrite: 5,
    input: 40,
    model: "claude-haiku-5-5",
    output: 21,
  });
});

await test("Responses stream: model and usage from response.completed", () => {
  const stream = [
    'event: response.created\ndata: {"type":"response.created","response":{"model":"gpt-6-luna","usage":null}}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hi"}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"model":"gpt-6-luna","usage":{"input_tokens":30,"input_tokens_details":{"cached_tokens":10},"output_tokens":4}}}\n\n',
  ].join("");
  assert.deepEqual(feedAll(true, stream, 3), {
    cacheRead: 10,
    input: 30,
    model: "gpt-6-luna",
    output: 4,
  });
});

await test("whole JSON answers: Chat Completions and Anthropic", () => {
  assert.deepEqual(
    feedAll(
      false,
      '{"model":"gpt-6-luna","choices":[{"message":{"content":"x"}}],"usage":{"prompt_tokens":8,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":0}}}',
      2
    ),
    { cacheRead: 0, input: 8, model: "gpt-6-luna", output: 2 }
  );
  assert.deepEqual(
    feedAll(
      false,
      '{"model":"claude-haiku-5-5","content":[{"type":"text","text":"x"}],"usage":{"input_tokens":5,"output_tokens":3}}'
    ),
    { input: 5, model: "claude-haiku-5-5", output: 3 }
  );
});

await test("an answer with no usage, or that is not JSON, gives nothing and does not throw", () => {
  assert.deepEqual(feedAll(false, "<html>bad gateway</html>"), {});
  assert.deepEqual(feedAll(true, "data: [DONE]\n\n"), {});
});
