import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { gzipSync, gunzipSync } from "node:zlib";

import { Effect, Schema } from "effect";
import { memoryState, waitFor } from "iii-effect";
import { test } from "vitest";

import { identity, key, withDoor } from "./cap-door-fixture.ts";
import { SSE, responseOf } from "./relay-fixtures.ts";

const model = "private-request-model";
assert.ok(SSE[0] !== undefined);
const start = SSE[0].replace("claude-haiku-5-5", model);
const message = start + SSE[1];
const stream = async (
  path: string,
  events: string,
  cancel: boolean,
  body: typeof Schema.JsonObject.Type = {},
  compressed = false
) => {
  const wire = compressed ? gzipSync(events) : Buffer.from(events);
  let result: unknown;
  await withDoor(
    memoryState(),
    async (port, recorded) => {
      const req = request({
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: { "x-api-key": key },
      });
      req.end(JSON.stringify({ model, stream: true, ...body }));
      const res = await responseOf(req);
      assert.equal(res.statusCode, 200);
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        if (cancel && Buffer.concat(chunks).length >= wire.length) {
          res.destroy();
        }
      });
      await once(res, "close");
      const sent = Buffer.concat(chunks);
      assert.deepEqual(sent, wire);
      assert.equal((compressed ? gunzipSync(sent) : sent).toString(), events);
      await Effect.runPromise(
        waitFor("turn recorded", () =>
          recorded.some((event) => event.action === "gateway::turn")
        )
      );
      result = recorded.find((event) => event.action === "gateway::turn");
      assert.doesNotMatch(
        JSON.stringify(result),
        /hello|overloaded_error|private detail/u
      );
    },
    [
      {
        ...identity,
        models: [Schema.is(Schema.String)(body.model) ? body.model : model],
        endpoints: [path],
        tokens: 5000,
      },
    ],
    (req, res) => {
      req.resume();
      if (compressed) {
        res.setHeader("content-encoding", "gzip");
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(wire);
      if (!cancel) {
        res.end();
      }
    }
  );
  return result;
};

const broken = {
  outcome: "upstream-failed",
  status: 200,
  streamed: true,
  upstreamSent: true,
  usageEstimated: true,
  estimateReason: "usage_unreadable",
  chargedInput: 500,
  chargedOutput: 12,
};

test("a normally closed Anthropic stream with an error is bounded and ignores message_start's placeholder", async () => {
  const error =
    'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"private detail"}}\n\n';
  const result = await stream("/v1/messages", message + error, false);
  assert.partialDeepStrictEqual(result, {
    gateway: { turn: { ...broken, tokens: { input: 12, cacheRead: 3 } } },
  });
  assert.doesNotMatch(JSON.stringify(result), /"output":/u);
});

test.each([
  'event: error\ndata: {"error":{"message":"private detail"}}\n\n',
  'data: {"type":"response.failed","response":{"status":"failed","usage":{"input_tokens":2,"output_tokens":3}}}\n\n',
  "event: response.failed\ndata: {}\n\n",
])(
  "a stream error overrides earlier normal usage even with a clean close (%s)",
  async (failure) => {
    const data =
      'data: {"type":"response.completed","response":{"usage":{"input_tokens":2,"output_tokens":3}}}\n\n';
    assert.partialDeepStrictEqual(
      await stream("/v1/responses", data + failure, false),
      { gateway: { turn: broken } }
    );
  }
);

test("only a message_delta can supply a Messages stream output count", async () => {
  const result = await stream(
    "/v1/messages",
    `${message}data: {"type":"message_stop","usage":{"output_tokens":1}}\n\n`,
    false
  );
  assert.partialDeepStrictEqual(result, {
    gateway: { turn: { ...broken, outcome: "completed" } },
  });
  assert.doesNotMatch(JSON.stringify(result), /"output":/u);
});

test.each([
  [{}, 5],
  [{ thinking: { type: "enabled", budget_tokens: 1024 } }, 1029],
] as const)(
  "a client hang-up pays for visible Anthropic text and the requested budget %j",
  async (body, output) => {
    const result = await stream("/v1/messages", message, true, body);
    assert.partialDeepStrictEqual(result, {
      gateway: {
        turn: {
          outcome: "client-gone",
          usageEstimated: true,
          estimateReason: "client_cancelled",
          tokens: { input: 12, cacheRead: 3 },
          chargedInput: 15,
          chargedOutput: output,
          estimatedUsd: (15 + output * 2) / 1e6,
        },
      },
    });
    assert.doesNotMatch(JSON.stringify(result), /"output":/u);
  }
);

test.each([
  ["/v1/messages", message + SSE[2], 15, 7],
  [
    "/v1/responses",
    'data: {"type":"response.output_text.delta","delta":"hi"}\n\n',
    500,
    2,
  ],
  [
    "/v1/chat/completions",
    'data: {"choices":[{"delta":{"content":"hey"}}]}\n\n',
    500,
    3,
  ],
  [
    "/v1beta/models/private-request-model:streamGenerateContent",
    'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"hidden"},{"text":"hey"}]}}]}\n\n',
    500,
    9,
  ],
] as const)(
  "cancelled %s uses reported output or visible text and falls back to bounded input",
  async (path, data, input, output) => {
    const result = await stream(path, data, true);
    assert.partialDeepStrictEqual(result, {
      gateway: {
        turn: {
          estimateReason: "client_cancelled",
          chargedInput: input,
          chargedOutput: output,
        },
      },
    });
  }
);

test("a compressed cancellation counts flushed UTF-8 deltas and uses request bytes when input is missing", async () => {
  const data = 'data: {"type":"response.output_text.delta","delta":"é👍"}\n\n';
  const body = { input: "plain", reasoning: { effort: "low" } };
  const result = await stream("/v1/responses", data, true, body, true);
  assert.partialDeepStrictEqual(result, {
    gateway: {
      turn: {
        estimateReason: "client_cancelled",
        chargedInput: Buffer.byteLength(
          JSON.stringify({ model, stream: true, ...body })
        ),
        chargedOutput: 1030,
      },
    },
  });
});

test.each([
  [0, 40],
  [12, 40],
  [50, 52],
] as const)(
  "a Responses cancel charges the larger of 38 reported reasoning tokens and a %d token budget",
  async (budget, expected) => {
    const data =
      'data: {"type":"response.in_progress","response":{"usage":{"input_tokens":3,"output_tokens":40,"output_tokens_details":{"reasoning_tokens":38}}}}\n\n';
    const result = await stream(
      "/v1/responses",
      data,
      true,
      budget === 0 ? {} : { max_reasoning_tokens: budget }
    );
    assert.partialDeepStrictEqual(result, {
      gateway: {
        turn: {
          tokens: { input: 3, output: 40 },
          estimateReason: "client_cancelled",
          chargedInput: 3,
          chargedOutput: expected,
        },
      },
    });
  }
);

test("a translated Claude start with zero input cannot make a large prompt free", async () => {
  const events = `event: message_start\ndata: {"type":"message_start","message":{"id":"msg_example","type":"message","role":"assistant","model":"private-request-model","stop_sequence":null,"usage":{"input_tokens":0,"output_tokens":0},"content":[],"stop_reason":null}}\n\n${SSE[1]}`;
  const body = { messages: [{ role: "user", content: "x".repeat(64 * 1024) }] };
  const result = await stream("/v1/messages", events, true, body);
  assert.partialDeepStrictEqual(result, {
    gateway: {
      turn: {
        estimateReason: "client_cancelled",
        chargedInput: Buffer.byteLength(
          JSON.stringify({ model, stream: true, ...body })
        ),
        chargedOutput: 5,
      },
    },
  });
  assert.doesNotMatch(JSON.stringify(result), /"input":0/u);
});

test.each([
  [
    "/v1/chat/completions",
    { usage: { prompt_tokens: 2, completion_tokens: 1 } },
  ],
  [
    "/v1beta/models/private-request-model:streamGenerateContent",
    { usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1 } },
  ],
] as const)(
  "a terminal data-only error on %s overrides partial usage",
  async (path, partial) => {
    const events = `data: ${JSON.stringify(partial)}\n\ndata: {"error":{"type":"server_error","message":"private detail"}}\n\n`;
    assert.partialDeepStrictEqual(await stream(path, events, false), {
      gateway: { turn: { ...broken, tokens: { input: 2, output: 1 } } },
    });
  }
);

test.each([
  [{ reasoning: { effort: 23 } }, 12],
  [{ thinking: { budget_tokens: "bad" } }, 12],
  [
    {
      generation_config: {
        thinking_config: { thinking_budget: null },
        candidate_count: 2,
      },
    },
    24,
  ],
  [{ reasoning: { effort: "unknown-level" } }, 12],
  [{ reasoning: { effort: "low", max_tokens: "bad" } }, 1024],
  [
    { reasoning: "wrong", thinking: { type: "enabled", budget_tokens: 100 } },
    100,
  ],
] as const)(
  "invalid reasoning uses the output bound and preserves larger readable budgets %j",
  async (body, budget) => {
    const result = await stream("/v1/messages", message, true, body);
    assert.partialDeepStrictEqual(result, {
      gateway: {
        turn: { estimateReason: "client_cancelled", chargedOutput: 5 + budget },
      },
    });
  }
);

test.each([
  ["", 20_000, 20_003],
  ["(low)", 0, 1027],
  ["(low)", 20_000, 20_003],
  ["(32768)", 20_000, 32_771],
  ["(bad-effort)", 4, 15],
] as const)(
  "a listed chat model%s cancelled with %d reported reasoning tokens charges %d",
  async (suffix, reasoning, expected) => {
    const usage = {
      prompt_tokens: 11,
      completion_tokens: 3 + reasoning,
      completion_tokens_details: { reasoning_tokens: reasoning },
    };
    const data = `data: ${JSON.stringify({ choices: [{ delta: { content: "hey" } }], usage })}\n\n`;
    const result = await stream("/v1/chat/completions", data, true, {
      model: model + suffix,
    });
    assert.partialDeepStrictEqual(result, {
      gateway: {
        turn: {
          estimateReason: "client_cancelled",
          chargedInput: 11,
          chargedOutput: expected,
          estimatedUsd: (11 + 2 * expected) / 1e6,
        },
      },
    });
  }
);
