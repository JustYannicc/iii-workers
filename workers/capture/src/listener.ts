// Tailscale Serve supplies the authenticated login. Never bind this listener to the network.
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { Effect, Fiber, Layer } from "effect";
import type { IIIWorker } from "iii-effect";

import type { Item } from "./contracts.ts";
import { sendDetail, sendOriginals } from "./detail-response.ts";
import {
  beginResponse,
  DEFAULT_IDLE_MS,
  sendBytes,
} from "./device-response.ts";
import type { Delivery } from "./device-response.ts";
import { downloadLimits, downloads } from "./downloads.ts";
import { ListenerFailed, listenerPlace } from "./place.ts";
import type { Place } from "./place.ts";
import { bindSocket, releaseSocket, SocketRefused } from "./socket.ts";
import type { Bound } from "./socket.ts";
import {
  audioBytes,
  originalRef,
  recent,
  recentRefs,
  StoreBucket,
} from "./store.ts";
import { upload } from "./upload.ts";
import { validId } from "./validation.ts";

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
  delivery: Delivery,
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
  beginResponse(res, code, data.byteLength, audio, delivery);
  sendBytes(res, data);
};

const route = (req: IncomingMessage, res: ServerResponse, delivery: Delivery) =>
  Effect.gen(function* routeDevice() {
    const path = req.url ?? "";
    if (req.method === "GET" && path === "/v1/recent") {
      yield* sendOriginals(
        res,
        yield* StoreBucket,
        yield* recentRefs,
        delivery
      );
      return;
    }
    if (req.method === "GET" && path === "/v1/previews") {
      reply(res, delivery, 200, yield* recent());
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
          delivery
        );
        return;
      }
      if (req.method === "GET" && suffix === "/audio") {
        reply(res, delivery, 200, yield* audioBytes(id, delivery.reserve));
        return;
      }
      if (req.method === "PUT" && suffix === undefined) {
        const receipt = yield* upload(req, id);
        reply(res, delivery, receipt.created ? 201 : 200, { id: receipt.id });
        return;
      }
    }
    reply(res, delivery, 404);
  });

const transferKind = (req: IncomingMessage) => {
  if (req.method === "PUT") {
    return "upload";
  }
  if (req.url === "/v1/previews") {
    return "previews";
  }
  return req.url?.endsWith("/audio") === true ? "audio" : "history";
};

export const makeListener = (login: string, idleMs = DEFAULT_IDLE_MS) =>
  Effect.gen(function* makeDeviceListener() {
    const run = Effect.runForkWith(yield* Effect.context<IIIWorker>());
    const track = downloads(yield* downloadLimits);
    const active = { upload: 0, audio: 0, history: 0, previews: 0 };
    return createServer(
      { maxHeaderSize: 65_536, requestTimeout: 600_000 },
      (req, res) => {
        // Limit preparation, never the time a remote device takes to read.
        const slot = transferKind(req);
        let acquired = false;
        const release = () => {
          if (acquired) {
            acquired = false;
            active[slot] -= 1;
          }
        };
        const delivery = { idleMs, prepared: release };
        const owner = req.headersDistinct["tailscale-user-login"];
        if (
          !login ||
          owner?.length !== 1 ||
          owner[0]?.trim().toLowerCase() !== login.toLowerCase()
        ) {
          reply(res, delivery, 403);
          return;
        }
        if (active[slot] >= (slot === "history" ? 2 : 1)) {
          reply(res, delivery, 503);
          return;
        }
        active[slot] += 1;
        acquired = true;
        const download = req.method === "GET" ? track(res) : undefined;
        const job = run(
          route(
            req,
            res,
            download ? { ...delivery, reserve: download.reserve } : delivery
          ).pipe(
            Effect.match({
              onFailure: ({ reason }) => {
                reply(res, delivery, httpStatus[reason]);
              },
              onSuccess: (value) => value,
            }),
            Effect.catchCause(() =>
              Effect.sync(() => {
                reply(res, delivery, 503);
              })
            ),
            Effect.ensuring(
              Effect.sync(() => {
                release();
                download?.cleaned();
              })
            )
          )
        );
        if (slot !== "upload") {
          res.once("close", () => {
            download?.finish();
            if (!res.writableFinished) {
              run(Fiber.interrupt(job));
            }
          });
        }
      }
    );
  });

/** Listen at `place`; a socket another listener holds, or in a folder others may write, is refused. */
export const listen = (server: Server, place: Place) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      catch: (error) =>
        error instanceof SocketRefused
          ? error
          : new ListenerFailed({
              detail:
                place.kind === "socket"
                  ? place.socket
                  : `127.0.0.1:${place.port}`,
              reason: "bind",
            }),
      try: async (): Promise<Bound | undefined> => {
        if (place.kind === "socket") {
          const bound = await bindSocket(server, place.socket, place.mode);
          if (bound instanceof SocketRefused) {
            throw bound;
          }
          return bound;
        }
        server.listen(place.port, "127.0.0.1");
        await once(server, "listening");
        return undefined;
      },
    }),
    (bound) =>
      Effect.gen(function* closeDeviceListener() {
        // Remove our name while still listening, so a new start cannot mistake
        // this socket for a stale one. Always close even if the directory changed.
        if (place.kind === "socket" && bound !== undefined) {
          yield* Effect.tryPromise(
            async () => await releaseSocket(place.socket, bound)
          ).pipe(
            Effect.catch(() =>
              Effect.logWarning("Could not remove the Capture listener socket.")
            )
          );
        }
        server.close();
        server.closeAllConnections();
      })
  );

export const deviceListener = Layer.effectDiscard(
  Effect.gen(function* bindDevices() {
    const place = yield* listenerPlace(process.env);
    if (place !== undefined) {
      yield* listen(yield* makeListener(place.login), place);
    }
  })
);
