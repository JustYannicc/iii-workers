import assert from "node:assert/strict";

import { test } from "vitest";

import { requestBound } from "../src/cap-request.ts";

const read = (json: string) => {
  const body = Buffer.from(json);
  const reader = requestBound();
  for (const byte of body) {
    reader.feed(Buffer.from([byte]));
  }
  reader.end();
  return reader.bound;
};

test("only complete plain requests can use body bytes, and caller ceilings never set output", () => {
  const body = {
    model: "example",
    messages: [{ role: "user", content: 'é🙂 "}' }],
    max_tokens: 1,
    max_completion_tokens: 2,
    max_output_tokens: 3,
    n: 4,
  };
  assert.deepEqual(read(JSON.stringify(body)), {
    model: "example",
    input: Buffer.byteLength(JSON.stringify(body)),
    candidates: 4,
  });
  assert.deepEqual(
    read(JSON.stringify({ generationConfig: { candidateCount: 7 } })),
    {
      candidates: 7,
    }
  );
  assert.deepEqual(
    read(JSON.stringify({ model: "example", candidateCount: 3 })),
    {
      model: "example",
      candidates: 3,
    }
  );
});

test.each([
  { previous_response_id: "prior" },
  { conversation: "prior" },
  { prompt: { id: "prompt" } },
  { input: [{ type: "input_file", file_id: "file" }] },
  { input: [{ type: "input_image", image_url: "image" }] },
  { input: [{ type: "input_audio", audio: "sound" }] },
  { input: "https://example.com/" },
  { tools: [{ type: "web_search" }] },
  { messages: [{ role: "user", content: [{ type: "image" }] }] },
])("bound expanded input by model context for %j", (extra) => {
  assert.deepEqual(
    read(JSON.stringify({ model: "example", input: "text", ...extra })),
    {
      model: "example",
      candidates: 1,
    }
  );
});

test("a partial or oversized body gives no false byte or candidate bound", () => {
  const reader = requestBound();
  reader.feed(Buffer.from('{"model":"example","input":"'));
  assert.deepEqual(reader.bound, {});
  reader.feed(Buffer.alloc(300_000, "x"));
  reader.feed(Buffer.from('","n":2}'));
  reader.end();
  assert.deepEqual(reader.bound, {});
});
