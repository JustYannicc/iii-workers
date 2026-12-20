import assert from "node:assert/strict";
import { once } from "node:events";

import type { WebSocket } from "ws";

// CLIProxyAPI bdfbde680ea9, sdk/api/handlers/openai/openai_responses_websocket_*.
// _requests.go takes array input. A follow-up may inherit the model.
export const createMessage = (content: string, previous?: string) =>
  JSON.stringify({
    type: "response.create",
    model: "test-model",
    previous_response_id: previous,
    input: [{ type: "message", role: "user", content }],
  });

export const append =
  '{"type":"response.append","input":[{"type":"message","id":"msg-2"}]}';
export const warmup =
  '{"type":"response.create","model":"test-model","input":[],"generate":false}';
export const interrupt = (id: string) =>
  JSON.stringify({ type: "response.interrupt", response_id: id });

// _prewarm.go emits this pair with empty output and zero usage. The
// forwarded completions in _test.go carry output items in response.output.
const response = (id: string) => ({
  id,
  object: "response",
  created_at: 1_750_000_000,
  background: false,
  error: null,
  model: "test-model",
});

export const created = (id: string) =>
  JSON.stringify({
    type: "response.created",
    sequence_number: 0,
    response: { ...response(id), status: "in_progress", output: [] },
  });

export const ending = (
  id: string,
  input: number,
  output: number,
  content?: string
) =>
  JSON.stringify({
    type: "response.completed",
    sequence_number: 1,
    response: {
      ...response(id),
      status: "completed",
      output:
        content === undefined
          ? []
          : [{ type: "message", role: "assistant", id: "out-1", content }],
      usage: {
        input_tokens: input,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: output,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: input + output,
      },
    },
  });

// _forward.go completeResponsesWebsocketLocalInterrupt and
// buildResponsesWebsocketErrorPayload, called by _input.go for a late interrupt.
export const interrupted = (id: string) =>
  JSON.stringify({
    type: "response.incomplete",
    response: {
      id,
      status: "incomplete",
      incomplete_details: { reason: "interrupted" },
      output: [],
    },
  });

export const rejected = (message: string) =>
  JSON.stringify({
    type: "error",
    status: 400,
    error: { type: "invalid_request_error", message },
  });

export const relay = async (from: WebSocket, to: WebSocket, data: string) => {
  const received: Promise<unknown[]> = once(to, "message", {
    signal: AbortSignal.timeout(5000),
  });
  from.send(data);
  const [bytes, binary] = await received;
  assert.equal(binary, false);
  assert.ok(Buffer.isBuffer(bytes));
  assert.ok(bytes.equals(Buffer.from(data)));
};

interface Peers {
  readonly client: WebSocket;
  readonly upstream: WebSocket;
}

// _input.go handles interrupts immediately, ahead of buffered creates.
// _unknown_interrupt_test.go keeps the running turn alive after rejection.
export const rejectedDuringTurn = async ({ client, upstream }: Peers) => {
  await relay(client, upstream, createMessage("first"));
  await relay(upstream, client, created("running"));
  await relay(client, upstream, createMessage("queued"));
  await relay(client, upstream, interrupt("unknown"));
  await relay(
    upstream,
    client,
    rejected("response.interrupt does not target the active upstream response")
  );
  await relay(upstream, client, ending("running", 3, 1));
  await relay(upstream, client, created("queued"));
  await relay(upstream, client, ending("queued", 8, 5));
};

// _test.go, TestForwardResponsesWebsocketDuplexErrorClassificationAfterResponseCreated.
export const recoverOnSocket = async (
  { client, upstream }: Peers,
  error = rejected("bad request")
) => {
  await relay(client, upstream, createMessage("first"));
  await relay(upstream, client, created("r-quota"));
  await relay(client, upstream, createMessage("next"));
  await relay(upstream, client, error);
  await relay(upstream, client, created("r-recovered"));
  await relay(upstream, client, ending("r-recovered", 9, 6));
};

// _forward.go, completeResponsesWebsocketLocalInterrupt, copies the
// interrupt's target into response.id even when the HTTP turn has another ID.
export const interruptHttpTurn = async ({ client, upstream }: Peers) => {
  await relay(client, upstream, createMessage("first"));
  await relay(upstream, client, created("http"));
  await relay(client, upstream, interrupt("old"));
  await relay(upstream, client, interrupted("old"));
  await relay(client, upstream, createMessage("next"));
  await relay(upstream, client, created("after-http"));
  await relay(upstream, client, ending("after-http", 10, 7));
};
