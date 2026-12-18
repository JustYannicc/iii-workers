import assert from "node:assert/strict";

import { test } from "vitest";

import { observeAnswer } from "../src/team/answer.ts";

const encoder = new TextEncoder();

const feedAt = (
  observer: ReturnType<typeof observeAnswer>,
  frame: string,
  nowMs: number,
  chunkSize = Number.POSITIVE_INFINITY
) => {
  const bytes = encoder.encode(frame);
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    observer.feed(bytes.subarray(offset, offset + chunkSize), nowMs);
  }
};

test("Responses SSE tracks first output, terminal duration and only usage counts across split UTF-8 chunks", () => {
  const observer = observeAnswer("/v1/responses?stream=true", true, 100);
  feedAt(
    observer,
    'event: response.created\ndata: {"type":"response.created","response":{"usage":null}}\n\n',
    105,
    3
  );
  feedAt(
    observer,
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"é"}\n\n',
    140,
    2
  );
  feedAt(
    observer,
    'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":30,"input_tokens_details":{"cached_tokens":10},"output_tokens":4}}}\n\n',
    190,
    5
  );

  assert.deepEqual(observer.done(200), {
    cacheRead: 10,
    cacheWrite: null,
    failed: false,
    firstTokenMs: 40,
    generationMs: 50,
    input: 30,
    output: 4,
  });
});

test("Anthropic usage makes uncached input inclusive of both cache counters", () => {
  const observer = observeAnswer("/v1/messages", true, 0);
  feedAt(
    observer,
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":40,"cache_read_input_tokens":9,"cache_creation_input_tokens":5}}}\n\n',
    10
  );
  feedAt(
    observer,
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hello"}}\n\n',
    20
  );
  feedAt(
    observer,
    'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":21}}\n\n',
    30
  );
  feedAt(
    observer,
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    70
  );

  assert.deepEqual(observer.done(80), {
    cacheRead: 9,
    cacheWrite: 5,
    failed: false,
    firstTokenMs: 20,
    generationMs: 50,
    input: 54,
    output: 21,
  });
});

test("chat completions finish on a terminal choice or the [DONE] marker", () => {
  const observer = observeAnswer("/v1/chat/completions", true, 100);
  feedAt(
    observer,
    'data: {"object":"chat.completion.chunk","choices":[{"delta":{"content":"hello"},"finish_reason":null}]}\n\n',
    125
  );
  feedAt(
    observer,
    'data: {"object":"chat.completion.chunk","choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":3}}}\n\n',
    155
  );
  feedAt(observer, "data: [DONE]\n\n", 160);

  assert.deepEqual(observer.done(170), {
    cacheRead: 3,
    cacheWrite: null,
    failed: false,
    firstTokenMs: 25,
    generationMs: 30,
    input: 12,
    output: 2,
  });
});

test("WebSocket forwarding emits each JSON SSE data payload and omits SSE metadata and [DONE]", () => {
  const forwarded: string[] = [];
  const observer = observeAnswer("/v1/responses", true, 0, (json) => {
    forwarded.push(json);
  });
  feedAt(
    observer,
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"one"}\n\nevent: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\ndata: [DONE]\n\n',
    50
  );

  assert.deepEqual(forwarded, [
    '{"type":"response.output_text.delta","delta":"one"}',
    '{"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}',
  ]);
  assert.equal(observer.done(55).failed, false);
});

test("stream errors and missing terminal events fail while preserving parsed usage", () => {
  const interrupted = observeAnswer("/v1/responses", true, 0);
  feedAt(
    interrupted,
    'data: {"type":"response.output_text.delta","delta":"partial"}\n\ndata: {"type":"response.incomplete","response":{"usage":{"input_tokens":2}}}\n\n',
    10
  );
  assert.deepEqual(interrupted.done(20), {
    cacheRead: null,
    cacheWrite: null,
    failed: true,
    firstTokenMs: 10,
    generationMs: 0,
    input: 2,
    output: null,
  });

  const missingTerminal = observeAnswer("/v1/messages", true, 0);
  feedAt(
    missingTerminal,
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n',
    5
  );
  assert.equal(missingTerminal.done(8).failed, true);

  const error = observeAnswer("/v1/responses", true, 0);
  feedAt(error, 'data: {"type":"error","error":{"code":"busy"}}\n\n', 5);
  assert.equal(error.done(8).failed, true);
});

test("oversized stream events and whole bodies are discarded within fixed bounds", () => {
  const forwarded: string[] = [];
  const stream = observeAnswer("/v1/responses", true, 0, (json) => {
    forwarded.push(json);
  });
  const largeDelta = JSON.stringify({
    type: "response.output_text.delta",
    delta: "x".repeat(270 * 1024),
  });
  assert.throws(() => {
    feedAt(stream, `data: ${largeDelta}\n\n`, 1);
  }, /Invalid provider event/u);
  feedAt(stream, 'data: {"type":"response.completed"}\n\n', 2);
  assert.deepEqual(forwarded, []);
  assert.equal(stream.done(2).failed, true);

  const whole = observeAnswer("/v1/messages", false, 0);
  whole.feed(
    encoder.encode(
      `{"usage":{"input_tokens":1},"text":"${"x".repeat(4 * 1024 * 1024)}"}`
    ),
    1
  );
  assert.deepEqual(whole.done(2), {
    cacheRead: null,
    cacheWrite: null,
    failed: true,
    firstTokenMs: null,
    generationMs: null,
    input: null,
    output: null,
  });
});

test("whole JSON answers extract usage without retaining or forwarding content", () => {
  const forwarded: string[] = [];
  const observer = observeAnswer("/v1/messages", false, 100, (json) => {
    forwarded.push(json);
  });
  observer.feed(
    encoder.encode(
      '{"usage":{"input_tokens":4,"cache_read_input_tokens":2,"output_tokens":3},"content":[{"text":"private answer"}]}'
    ),
    140
  );

  assert.deepEqual(observer.done(150), {
    cacheRead: 2,
    cacheWrite: null,
    failed: false,
    firstTokenMs: null,
    generationMs: null,
    input: 6,
    output: 3,
  });
  assert.deepEqual(forwarded, []);
});

// A WebSocket client sees only the JSON each event carries, so a Responses
// answer it is forwarded ends only on a Responses ending, as the door decides.
const forwardedAnswer = (path = "/v1/responses") =>
  observeAnswer(path, true, 0, () => {
    // What is forwarded is covered above; these tests read the ending.
  });

test("a forwarded Responses answer ends only on a Responses ending its client can see", () => {
  const usage = '"usage":{"input_tokens":2,"output_tokens":3}';
  const endings = {
    untypedCompleted: `event: response.completed\ndata: {"response":{${usage}}}\n\n`,
    doneOnly: `data: {"type":"response.output_text.delta","delta":"one"}\n\ndata: {"type":"response.in_progress","response":{${usage}}}\n\ndata: [DONE]\n\n`,
    messageStop: `data: {"type":"message_stop",${usage}}\n\n`,
    finishReason: `data: {"choices":[{"finish_reason":"stop"}],${usage}}\n\n`,
  };
  for (const frame of Object.values(endings)) {
    const forwarded = forwardedAnswer();
    feedAt(forwarded, frame, 5);
    const result = forwarded.done(8);
    assert.equal(result.failed, true);
    assert.equal(result.input, 2);
    assert.equal(result.output, 3);
    // Over HTTP the client reads the same SSE, so these still end its answer.
    const plain = observeAnswer("/v1/responses", true, 0);
    feedAt(plain, frame, 5);
    assert.equal(plain.done(8).failed, false);
  }
});

test("a forwarded Responses answer ends on each Responses ending however its type is spelled", () => {
  const delta = 'data: {"type":"response.output_text.delta","delta":"one"}\n\n';
  const completed = forwardedAnswer();
  feedAt(completed, delta, 5);
  feedAt(
    completed,
    'data: {"type":"response.\\u0063ompleted","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n',
    9
  );
  assert.deepEqual(
    [completed.done(20).failed, completed.done(20).generationMs],
    [false, 4]
  );
  for (const ending of ["response.failed", "response.incomplete", "error"]) {
    const failed = forwardedAnswer();
    feedAt(failed, delta, 5);
    feedAt(failed, `data: {"type":"${ending}"}\n\n`, 9);
    // The ending was recognized when it arrived, and it is a failure.
    const result = failed.done(20);
    assert.equal(result.failed, true);
    assert.equal(result.generationMs, 4);
  }
});

test("a forwarded Responses answer still reads output and failures from SSE names", () => {
  const completedAt9 =
    'data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n';
  const named = forwardedAnswer();
  feedAt(
    named,
    'event: response.output_text.delta\ndata: {"delta":"hello"}\n\n',
    5
  );
  feedAt(named, completedAt9, 9);
  const result = named.done(20);
  assert.equal(result.failed, false);
  assert.equal(result.firstTokenMs, 5);
  assert.equal(result.generationMs, 4);

  const failure = forwardedAnswer();
  feedAt(failure, 'event: error\ndata: {"message":"busy"}\n\n', 5);
  feedAt(failure, completedAt9, 9);
  assert.equal(failure.done(20).failed, true);
});

test("forwarded answers on other routes keep their own endings", () => {
  const messages = forwardedAnswer("/v1/messages");
  feedAt(messages, 'event: message_stop\ndata: {"type":"message_stop"}\n\n', 5);
  assert.equal(messages.done(8).failed, false);
  for (const ending of [
    'data: {"choices":[{"finish_reason":"stop"}]}\n\n',
    'data: {"choices":[{"delta":{"content":"one"}}]}\n\ndata: [DONE]\n\n',
  ]) {
    for (const path of [
      "/v1/chat/completions",
      "/responses/v1/chat/completions",
    ]) {
      const chat = forwardedAnswer(path);
      feedAt(chat, ending, 5);
      assert.equal(chat.done(8).failed, false);
    }
  }
});
