// Tailscale Serve supplies the authenticated login. Never bind this listener to the network.
import { constants } from "node:buffer";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Data, Effect, Layer } from "effect";
import type { IIIWorker } from "iii-effect";

import { CaptureError } from "./contracts.ts";
import type { Item } from "./contracts.ts";
import { sendDetail, sendOriginals } from "./detail-response.ts";
import { accept } from "./handlers.ts";
import {
  audioBytes,
  originalRef,
  recent,
  recentRefs,
  StoreBucket,
} from "./store.ts";
import { maxAudio, validId, validItem } from "./validation.ts";

const refusal = (reason: "invalid" | "too_large") =>
  new CaptureError({ reason });

const body = (req: IncomingMessage, limit: number) =>
  Effect.tryPromise({
    try: async () => {
      const length = Number(req.headers["content-length"]);
      if (!Number.isSafeInteger(length) || length <= 0) {
        throw refusal("invalid");
      }
      if (length > limit) {
        throw refusal("too_large");
      }
      // Content-Length is a declaration, not authorization to reserve that much memory.
      const chunks: Buffer[] = [];
      let offset = 0;
      for await (const chunk of req) {
        if (!Buffer.isBuffer(chunk) || offset + chunk.length > length) {
          throw refusal("invalid");
        }
        chunks.push(chunk);
        offset += chunk.length;
      }
      if (!req.complete || offset !== length) {
        throw refusal("invalid");
      }
      return Buffer.concat(chunks, length);
    },
    catch: (error) =>
      error instanceof CaptureError ? error : refusal("invalid"),
  });

const metadata = (bytes: Buffer) =>
  Effect.try({
    try: () => {
      const value: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      );
      if (!validItem(value)) {
        throw refusal("invalid");
      }
      return value;
    },
    catch: () => refusal("invalid"),
  });

const upload = (req: IncomingMessage, id: string) =>
  Effect.gen(function* uploadOriginal() {
    const type = req.headers["content-type"]
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    const header = req.headers["x-flint-item"];
    if (type === "application/json" && header === undefined) {
      const item = yield* metadata(
        yield* body(req, constants.MAX_STRING_LENGTH)
      );
      if (item.id !== id || item.audio !== "") {
        return yield* refusal("invalid");
      }
      return yield* accept(item);
    }
    if (type !== "audio/wav" || header === undefined || Array.isArray(header)) {
      return yield* refusal("invalid");
    }
    const decoded = Buffer.from(header, "base64");
    if (decoded.length > 32_768 || decoded.toString("base64") !== header) {
      return yield* refusal("invalid");
    }
    const item = yield* metadata(decoded);
    if (item.id !== id || item.audio !== "wav") {
      return yield* refusal("invalid");
    }
    return yield* accept(item, yield* body(req, maxAudio));
  });

const httpStatus = {
  conflict: 409,
  invalid: 400,
  missing: 404,
  too_large: 413,
  unavailable: 503,
  voice_unavailable: 503,
} as const;

const reply = (
  res: ServerResponse,
  code: number,
  value?: Uint8Array | readonly Item[] | { readonly id: string }
) => {
  if (res.destroyed || res.writableEnded) {
    return;
  }
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const audio = value instanceof Uint8Array;
  const data = audio ? value : Buffer.from(JSON.stringify(value ?? {}));
  if (code >= 400) {
    res.setHeader("connection", "close");
  }
  res.writeHead(code, {
    "cache-control": "no-store",
    "content-length": data.byteLength,
    "content-type": audio ? "audio/wav" : "application/json",
    "x-content-type-options": "nosniff",
  });
  res.setTimeout(30_000, () => {
    res.destroy();
  });
  res.end(data);
};

const route = (req: IncomingMessage, res: ServerResponse, idleMs: number) =>
  Effect.gen(function* routeDevice() {
    const path = req.url ?? "";
    if (req.method === "GET" && path === "/v1/recent") {
      yield* sendOriginals(res, yield* StoreBucket, yield* recentRefs, idleMs);
      return;
    }
    if (req.method === "GET" && path === "/v1/previews") {
      reply(res, 200, yield* recent());
      return;
    }
    const match = /^\/v1\/items\/(?<id>[^/]+)(?<suffix>\/audio)?$/u.exec(path);
    const id = match?.groups?.id;
    const suffix = match?.groups?.suffix;
    if (id !== undefined && validId(id)) {
      if (req.method === "GET" && suffix === undefined) {
        yield* sendDetail(
          res,
          yield* StoreBucket,
          yield* originalRef(id),
          idleMs
        );
        return;
      }
      if (req.method === "GET" && suffix === "/audio") {
        reply(res, 200, yield* audioBytes(id));
        return;
      }
      if (req.method === "PUT" && suffix === undefined) {
        const receipt = yield* upload(req, id);
        reply(res, receipt.created ? 201 : 200, { id: receipt.id });
        return;
      }
    }
    reply(res, 404);
  });

const transferKind = (req: IncomingMessage) => {
  if (req.method === "PUT") {
    return "upload";
  }
  return req.url?.endsWith("/audio") === true ? "audio" : "history";
};

export const makeListener = (login: string, idleMs = 30_000) =>
  Effect.gen(function* makeDeviceListener() {
    const run = Effect.runForkWith(yield* Effect.context<IIIWorker>());
    const active = { upload: 0, audio: 0, history: 0 };
    return createServer(
      { maxHeaderSize: 65_536, requestTimeout: 600_000 },
      (req, res) => {
        const owner = req.headersDistinct["tailscale-user-login"];
        if (
          !login ||
          owner?.length !== 1 ||
          owner[0]?.trim().toLowerCase() !== login.toLowerCase()
        ) {
          reply(res, 403);
          return;
        }
        // Only one WAV per direction. A new history read may arrive before the
        // previous pipeline has closed its file, even after the client got all bytes.
        const slot = transferKind(req);
        if (active[slot] >= (slot === "history" ? 2 : 1)) {
          reply(res, 503);
          return;
        }
        active[slot] += 1;
        let released = false;
        const release = () => {
          if (!released) {
            released = true;
            active[slot] -= 1;
          }
        };
        res.once("finish", release);
        run(
          route(req, res, idleMs).pipe(
            Effect.match({
              onFailure: ({ reason }) => {
                reply(res, httpStatus[reason]);
              },
              onSuccess: (value) => value,
            }),
            Effect.catchCause(() =>
              Effect.sync(() => {
                reply(res, 503);
              })
            ),
            Effect.ensuring(
              Effect.sync(() => {
                if (slot !== "audio" || res.destroyed || res.writableFinished) {
                  release();
                } else {
                  res.once("close", release);
                }
              })
            )
          )
        );
      }
    );
  });

class ListenerBindFailed extends Data.TaggedError("ListenerBindFailed")<{
  readonly port: number;
}> {}

export const deviceListener = Layer.effectDiscard(
  Effect.gen(function* bindDevices() {
    const login = process.env.CAPTURE_ALLOWED_LOGIN?.trim();
    if (login === undefined || login === "") {
      return;
    }
    const port = Number(process.env.CAPTURE_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      return yield* Effect.die(new Error("CAPTURE_PORT must be a TCP port"));
    }
    const server = yield* makeListener(login);
    yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          server.listen(port, "127.0.0.1");
          await once(server, "listening");
        },
        catch: () => new ListenerBindFailed({ port }),
      }),
      () =>
        Effect.sync(() => {
          server.close();
          server.closeAllConnections();
        })
    );
  })
);
