import assert from "node:assert/strict";

import { test } from "vitest";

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

test("Anthropic stream: input and cache from message_start, output from the last message_delta, across split pieces", () => {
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

test("Responses stream: model and usage from response.completed", () => {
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

test("Interactions stream: model and usage from interaction.completed, thinking counted as output", () => {
  const stream = [
    'event: interaction.created\ndata: {"event_type":"interaction.created","interaction":{"model":"gemini-3.8-flash","usage":{}}}\n\n',
    'event: step.delta\ndata: {"event_type":"step.delta","delta":{"type":"text","text":"the model said usage"}}\n\n',
    'event: interaction.completed\ndata: {"event_type":"interaction.completed","interaction":{"model":"gemini-3.8-flash","usage":{"total_tokens":75,"total_input_tokens":40,"total_cached_tokens":30,"total_output_tokens":20,"total_tool_use_tokens":5,"total_thought_tokens":10}}}\n\n',
  ].join("");
  assert.deepEqual(feedAll(true, stream, 5), {
    cacheRead: 30,
    input: 45,
    model: "gemini-3.8-flash",
    output: 30,
  });
});

test("whole JSON answers: Chat Completions and Anthropic", () => {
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

test("an answer with no usage, or that is not JSON, gives nothing and does not throw", () => {
  assert.deepEqual(feedAll(false, "<html>bad gateway</html>"), {});
  assert.deepEqual(feedAll(true, "data: [DONE]\n\n"), {});
});

test.each([
  [
    {
      type: "content_block_delta",
      delta: { type: "thinking_delta", thinking: "abc" },
    },
    3,
  ],
  [{ type: "response.reasoning_summary_text.delta", delta: "é" }, 2],
  [{ type: "response.reasoning_text.delta", delta: "abc" }, 3],
  [{ type: "response.audio.delta", delta: "AQID" }, 4],
  [{ type: "response.output_audio.delta", delta: "Ag==" }, 4],
  [
    {
      type: "response.image_generation_call.partial_image",
      partial_image_b64: "AQIDBA==",
    },
    8,
  ],
  [
    {
      candidates: [
        {
          content: {
            parts: [
              { thought: true, text: "abc" },
              { inlineData: { mimeType: "image/png", data: "AQID" } },
            ],
          },
        },
      ],
    },
    7,
  ],
  [
    {
      candidates: [
        { content: { role: "model" } },
        { content: { parts: [{ text: "ok" }] } },
      ],
    },
    2,
  ],
  [
    {
      candidates: [{ content: { parts: [{ text: "abc" }] } }],
      usageMetadata: { candidatesTokenCount: 3, thoughtsTokenCount: 20_000 },
    },
    20_003,
  ],
] as const)(
  "streamed thinking and encoded output on cancellation count their own bytes %j",
  (data, expected) => {
    const reader = usageReader(true, { countDeltas: true });
    reader.feed(Buffer.from(`data: ${JSON.stringify(data)}\n\n`));
    reader.done();
    const { streamedOutput, reportedReasoning } = reader.cancellation;
    assert.equal(streamedOutput + reportedReasoning, expected);
  }
);

test.each([
  [{ type: "text", text: "abc" }, 3],
  [{ type: "arguments_delta", arguments: '{"a":1}' }, 7],
  [{ type: "thought_summary", content: { type: "text", text: "é" } }, 2],
  [{ type: "image", mime_type: "image/png", data: "AQID" }, 4],
  [{ type: "thought_signature", signature: "not output" }, 0],
] as const)(
  "an Interactions stream cut off before its counts has what was sent %j",
  (delta, expected) => {
    const reader = usageReader(true, { countDeltas: true });
    const data = { delta, event_type: "step.delta", index: 0 };
    reader.feed(
      Buffer.from(`event: step.delta\ndata: ${JSON.stringify(data)}\n\n`)
    );
    reader.done();
    const { streamedOutput, reportedReasoning } = reader.cancellation;
    assert.equal(streamedOutput + reportedReasoning, expected);
  }
);

test("an empty input placeholder on message_start is absent until real usage arrives", () => {
  const initial =
    'data: {"type":"message_start","message":{"usage":{"input_tokens":0,"output_tokens":0}}}\n\n';
  assert.deepEqual(feedAll(true, initial), {});
  assert.deepEqual(
    feedAll(
      true,
      `${initial}data: {"type":"message_delta","usage":{"input_tokens":42,"output_tokens":4}}\n\n`
    ),
    { input: 42, output: 4 }
  );
});
