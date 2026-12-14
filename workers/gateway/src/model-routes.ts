// What the front door relays: model traffic, and nothing else the proxy serves. Its management
// API and page and its sign-in callbacks stay at the proxy's own address, so a device that reaches
// the front door reaches models and nothing more, even with the proxy's management key.
import { pathOf } from "./relay-headers.ts";

/**
 * The API versions model clients call: OpenAI's and Anthropic's (`/v1/…`, models, chat,
 * responses, messages, WebSocket turns) and Gemini's (`/v1beta/…`).
 */
const MODEL_ROUTE = /^\/v1(?:beta)?\/[\w:.@+-]+(?:\/[\w:.@+-]+)*$/u;

/** A path segment that would walk out of the model routes once a server cleans the path. */
const WALKS = /(?:^|\/)\.{1,2}(?:\/|$)/u;

/**
 * Whether the front door relays a request for `url`. Only plain paths under the model routes:
 * no `.` or `..` segment, no empty segment and no percent-encoding, so no spelling of another
 * route gets through.
 */
export const isModelRoute = (url: string | undefined): boolean => {
  const path = pathOf(url);
  return MODEL_ROUTE.test(path) && !WALKS.test(path);
};

export const NOT_A_MODEL_ROUTE = JSON.stringify({
  error: "front door: only model routes (/v1/…, /v1beta/…) are relayed",
});
