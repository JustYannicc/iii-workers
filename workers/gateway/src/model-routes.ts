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
 * What CLIProxyAPI serves under `/v1/` that is no model call (its routes, v8): `/v1/tunnel`, a
 * WebSocket relay between peers of one key, and the realtime routes that mint a short-lived key a
 * browser then uses on its own. Its management API (`/v0/management`), its page and its sign-in
 * callbacks are outside `/v1/` and refused already.
 */
const NOT_A_MODEL_CALL = [
  /^\/v1\/tunnel(?:\/|$)/u,
  /\/client_secrets$/u,
  /^\/v1\/realtime\/(?:transcription_)?sessions$/u,
];

/**
 * Whether the front door relays a request for `url`. Only plain paths under the model routes,
 * in origin form (an absolute target such as `http://example.com/…` is refused): no `.` or `..`
 * segment, no empty segment and no percent-encoding, so no spelling of another route gets
 * through; and none of the proxy's routes there that are no model call.
 */
export const isModelRoute = (url: string | undefined): boolean => {
  const path = pathOf(url);
  return (
    MODEL_ROUTE.test(path) &&
    !WALKS.test(path) &&
    !NOT_A_MODEL_CALL.some((route) => route.test(path))
  );
};

export const NOT_A_MODEL_ROUTE = JSON.stringify({
  error: "front door: only model routes (/v1/…, /v1beta/…) are relayed",
});
