// What the front door relays: model traffic, and nothing else the proxy serves. Its management
// API and page and its sign-in callbacks stay at the proxy's own address, so a device that reaches
// the front door reaches models and nothing more, even with the proxy's management key.
import type { Duplex } from "node:stream";

import { pathOf } from "./relay-headers.ts";

/**
 * The API versions model clients call: OpenAI's and Anthropic's (`/v1/…`, models, chat,
 * responses, messages, WebSocket turns) and Gemini's (`/v1beta/…`).
 */
const MODEL_ROUTE = /^\/v1(?:beta)?\/[\w:.@+-]+(?:\/[\w:.@+-]+)*$/u;

/** A path segment that would walk out of the model routes once a server cleans the path. */
const WALKS = /(?:^|\/)\.{1,2}(?:\/|$)/u;

/**
 * What CLIProxyAPI serves under `/v1/` that is no model call through the front door (its routes,
 * v8): `/v1/tunnel`, a WebSocket relay between peers of one key, and the realtime and live routes,
 * some of which mint a short-lived key a browser then uses on its own. Its management API (`/v0/management`), its page and its sign-in
 * callbacks are outside `/v1/` and refused already.
 */
const NOT_A_MODEL_CALL = [
  /^\/v1\/tunnel(?:\/|$)/u,
  // Realtime voice and Codex's live calls (`/v1/realtime…`, `/v1/live…`): sessions, calls and
  // translations, some of which mint a short-lived key. No tool goes through the front door for
  // them; they stay at the proxy's own address.
  /^\/v1\/(?:realtime|live)(?:\/|$)/u,
  /\/client_secrets$/u,
];

/**
 * The gateway's own segment, `/v1/iii` and everything under it, in any letter case: answered by the
 * front door itself (`GET /v1/iii/limits`) or refused, and never relayed to the proxy.
 */
const RESERVED = /^\/v1\/iii(?:\/|$)/iu;

/** Whether `url` is in the gateway's own segment, which is matched before any relay or upgrade. */
export const isReservedRoute = (url: string | undefined): boolean =>
  RESERVED.test(pathOf(url));

/**
 * Whether the front door relays a request for `url`. Only plain paths under the model routes,
 * in origin form (an absolute target such as `http://example.com/…` is refused): no `.` or `..`
 * segment, no empty segment and no percent-encoding, so no spelling of another route gets
 * through; and none of the proxy's routes there that are no model call, nor the gateway's own.
 */
export const isModelRoute = (url: string | undefined): boolean => {
  const path = pathOf(url);
  return (
    MODEL_ROUTE.test(path) &&
    !WALKS.test(path) &&
    !RESERVED.test(path) &&
    !NOT_A_MODEL_CALL.some((route) => route.test(path))
  );
};

export const NOT_A_MODEL_ROUTE = JSON.stringify({
  error: "front door: only model routes (/v1/…, /v1beta/…) are relayed",
});

/**
 * The front door's own bounds: how long a caller may take to send a request's headers, and the
 * whole request; how often Node looks for one that is late; and how many connections it holds at
 * once (past that, new ones are refused). An answer streaming back is held to the relay's limits.
 */
export interface DoorLimits {
  readonly headersMs: number;
  readonly requestMs: number;
  readonly checkEveryMs: number;
  readonly maxConnections: number;
}

export const DOOR_LIMITS: DoorLimits = {
  checkEveryMs: 1000,
  headersMs: 20_000,
  maxConnections: 512,
  requestMs: 300_000,
};

/** Answer a socket the front door will not relay, then end it: nothing of it is kept open. */
export const refuseSocket = (
  socket: Duplex,
  status: string,
  body: string,
  retryAfterSeconds?: number
) => {
  const retry =
    retryAfterSeconds === undefined
      ? ""
      : `Retry-After: ${retryAfterSeconds}\r\n`;
  socket.write(
    `HTTP/1.1 ${status}\r\nConnection: close\r\n${retry}Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    () => {
      socket.destroy();
    }
  );
};

export const NOT_A_WEBSOCKET = JSON.stringify({
  error:
    "front door: an upgrade is relayed only as a WebSocket handshake (GET, Upgrade: websocket, no body)",
});
