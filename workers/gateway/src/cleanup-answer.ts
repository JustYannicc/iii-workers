// The door's own answers to a dictation app, in the shape of the OpenAI chat API.
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

import { CLEANUP_MODEL } from "./cleanup-peek.ts";
import type { Refusal } from "./cleanup-request.ts";
import { present } from "./fields.ts";

const send = (
  res: ServerResponse,
  status: number,
  type: string,
  body: string
) => {
  res.writeHead(status, {
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
    "content-type": type,
  });
  res.end(body);
};

export const refuse = (
  res: ServerResponse,
  { code, message, retryAfter, service, status }: Refusal
) => {
  const type = status < 500 ? "invalid_request_error" : "server_error";
  if (retryAfter !== undefined) {
    res.setHeader("retry-after", String(retryAfter));
  }
  const body = JSON.stringify({
    error: { code, message, type, ...present({ service }) },
  });
  send(res, status, "application/json", body);
};

/** `text` as a chat completion, whole or as the stream an app asked for. */
export const reply = (res: ServerResponse, text: string, stream: boolean) => {
  const same = {
    created: Math.floor(Date.now() / 1000),
    id: `chatcmpl-${randomUUID()}`,
    model: CLEANUP_MODEL,
  };
  const message = { content: text, role: "assistant" };
  if (!stream) {
    const body = JSON.stringify({
      ...same,
      choices: [{ finish_reason: "stop", index: 0, message }],
      object: "chat.completion",
    });
    send(res, 200, "application/json", body);
    return;
  }
  const chunks = [
    { delta: message, finish_reason: null, index: 0 },
    { delta: {}, finish_reason: "stop", index: 0 },
  ].map((choice) =>
    JSON.stringify({
      ...same,
      choices: [choice],
      object: "chat.completion.chunk",
    })
  );
  const body = [...chunks, "[DONE]"].map((data) => `data: ${data}\n\n`);
  send(res, 200, "text/event-stream", body.join(""));
};
