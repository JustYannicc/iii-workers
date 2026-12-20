import assert from "node:assert/strict";

import { test } from "vitest";

import { requestBound } from "../src/cap-request.ts";

const read = (json: string) => requestBound(Buffer.from(json));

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

test("native snake-case candidate counts and competing spellings use the largest count", () => {
  assert.deepEqual(
    read(
      '{"generation_config":{"candidate_count":5},"n":2,"generationConfig":{"candidateCount":3}}'
    ),
    { candidates: 5 }
  );
});

test("reject repeated top-level names, even escaped or after long inputs, but allow nested repeats and strings", () => {
  assert.equal(read('{"model":"first","mo\\u0064el":"other"}'), "duplicate");
  assert.equal(
    read(`{"model":"first","input":"${"x".repeat(300_000)}","model":"other"}`),
    "duplicate"
  );
  assert.equal(read('{"x":1,"x":2}'), "duplicate");
  assert.deepEqual(
    read(
      JSON.stringify({
        model: "example",
        input: '" } , "n":2',
        items: [{ n: 1 }, { n: 2 }],
      })
    ),
    { model: "example", candidates: 1 }
  );
  assert.deepEqual(
    read('{"model":"first","nested":{"model":"other","model":"last"}}'),
    { model: "first", candidates: 1 }
  );
});

test.each([
  [{ reasoning: { effort: "high" } }, 24_576],
  [{ reasoning_effort: "minimal" }, 512],
  [{ max_reasoning_tokens: 120 }, 120],
  [{ reasoning: { max_reasoning_tokens: 33 } }, 33],
  [{ thinking: { type: "enabled", budget_tokens: 1024 } }, 1024],
  [{ output_config: { effort: "low" } }, 1024],
  [{ generationConfig: { thinkingConfig: { thinkingBudget: 123 } } }, 123],
  [{ generation_config: { thinking_config: { thinking_budget: 124 } } }, 124],
  [{ generationConfig: { thinkingConfig: { thinkingLevel: "MEDIUM" } } }, 8192],
  [{ reasoning: { effort: "auto" } }, 0],
  [{ thinking: { type: "disabled", budget_tokens: 100 } }, 0],
] as const)("the cancellation budget for %j is %d tokens", (body, budget) => {
  const bound = read(JSON.stringify(body));
  assert.notEqual(bound, "duplicate");
  assert.equal(bound === "duplicate" ? -1 : (bound.reasoning ?? 0), budget);
});

test("unreadable budgets preserve independent effort, token and candidate limits", () => {
  assert.deepEqual(
    read(
      JSON.stringify({
        model: "example",
        reasoning: { effort: "high", max_tokens: null },
        thinking: { budget_tokens: "invalid" },
        generationConfig: {
          candidateCount: 3,
          thinkingConfig: { thinkingBudget: 50, thinkingLevel: 123 },
        },
      })
    ),
    {
      model: "example",
      candidates: 3,
      reasoning: 24_576,
      unreadableReasoning: true,
    }
  );
  assert.deepEqual(
    read(
      '{"reasoning":{"notes":{"a":1,"a":2},"effort":"none"},"thinking":{"budget_tokens":92}}'
    ),
    { candidates: 1, reasoning: 92 }
  );
});
