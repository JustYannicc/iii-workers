// One read-aloud turn over its own WebSocket: open, send the configuration and the SSML, collect
// audio and word boundaries until `turn.end`. Every way it can end short is a `TurnFailed` saying
// which, so the caller decides what is worth another attempt.
import { Data, Effect } from "effect";
import { WebSocket } from "ws";
import type { RawData } from "ws";

import { boundariesOf, parseBinary, parseText, unwrapped } from "./protocol.ts";
import type { Boundary } from "./protocol.ts";

export type TurnProblem =
  /** The handshake was answered with an HTTP status: 403 is a token Edge did not take. */
  | {
      readonly kind: "refused";
      readonly status: number;
      readonly date: string | undefined;
    }
  /** Closed before `turn.end`; `audio` says whether any had come. */
  | { readonly kind: "closed"; readonly code: number; readonly audio: boolean }
  | { readonly kind: "silent"; readonly seconds: number }
  | { readonly kind: "network"; readonly detail: string }
  /** A token refused again after the client corrected its clock. */
  | { readonly kind: "clock" }
  | { readonly kind: "unexpected"; readonly detail: string };

export class TurnFailed extends Data.TaggedError("TurnFailed")<{
  readonly problem: TurnProblem;
}> {}

export interface Turn {
  readonly audio: Uint8Array;
  readonly boundaries: readonly Boundary[];
}

export interface TurnRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Sent in order once the socket is open. */
  readonly messages: readonly string[];
  /** Seconds the service may stay quiet before the turn is given up. */
  readonly silence: number;
}

const HANDSHAKE_MS = 10_000;

const bytesOf = (data: RawData): Uint8Array => {
  if (Array.isArray(data)) {
    return new Uint8Array(Buffer.concat(data));
  }
  return new Uint8Array(data);
};

const join = (chunks: readonly Uint8Array[]) => {
  const all = new Uint8Array(
    chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  );
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
};

export const runTurn = (
  request: TurnRequest
): Effect.Effect<Turn, TurnFailed> =>
  Effect.callback<Turn, TurnFailed>((resume, signal) => {
    const audio: Uint8Array[] = [];
    const boundaries: Boundary[] = [];
    let settled = false;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const socket = new WebSocket(request.url, {
      handshakeTimeout: HANDSHAKE_MS,
      headers: { ...request.headers },
      perMessageDeflate: true,
    });
    // The listeners stay on until the socket is gone: a late error or close finds the turn
    // settled and does nothing, and an error with no listener would end the process.
    const stop = () => {
      settled = true;
      clearTimeout(quiet);
      socket.terminate();
    };
    const finish = (outcome: Effect.Effect<Turn, TurnFailed>) => {
      if (settled) {
        return;
      }
      stop();
      resume(outcome);
    };
    const fail = (problem: TurnProblem) => {
      finish(Effect.fail(new TurnFailed({ problem })));
    };
    const listen = () => {
      clearTimeout(quiet);
      if (settled) {
        return;
      }
      quiet = setTimeout(() => {
        fail({ kind: "silent", seconds: request.silence });
      }, request.silence * 1000);
    };
    listen();
    socket.on("unexpected-response", (_request, response) => {
      const { date } = response.headers;
      fail({ date, kind: "refused", status: response.statusCode ?? 0 });
    });
    socket.on("error", (error) => {
      fail({ detail: error.message, kind: "network" });
    });
    socket.on("open", () => {
      for (const message of request.messages) {
        socket.send(message);
      }
    });
    socket.on("close", (code) => {
      fail({ audio: audio.length > 0, code, kind: "closed" });
    });
    socket.on("message", (data, isBinary) => {
      listen();
      if (!isBinary) {
        const { body, headers } = parseText(
          Buffer.from(bytesOf(data)).toString("utf-8")
        );
        const path = headers.get("Path");
        if (path === "audio.metadata") {
          const found = boundariesOf(body);
          if (found === undefined) {
            fail({
              detail: "word boundaries it could not read",
              kind: "unexpected",
            });
            return;
          }
          boundaries.push(...found);
        } else if (path === "turn.end") {
          finish(
            Effect.succeed({
              audio: join(audio),
              boundaries: unwrapped(boundaries),
            })
          );
        }
        return;
      }
      const frame = parseBinary(bytesOf(data));
      if (frame === undefined || frame.headers.get("Path") !== "audio") {
        fail({
          detail: "a binary frame that is not audio",
          kind: "unexpected",
        });
        return;
      }
      // The last audio frame of a turn has no Content-Type and no bytes.
      if (frame.audio.length > 0) {
        audio.push(new Uint8Array(frame.audio));
      }
    });
    signal.addEventListener("abort", stop);
  });
