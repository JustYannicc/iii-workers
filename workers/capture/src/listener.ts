// Tailscale Serve supplies the authenticated login. Never bind this listener to the network.
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { Effect, Fiber, Layer, Schedule } from "effect";
import type { Schema } from "effect";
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
import { tellOfDevices } from "./key-notice.ts";
import { keyPlace, openList } from "./key-place.ts";
import { isKeyRequest, listAway, makeKeys } from "./keys.ts";
import type { Keys } from "./keys.ts";
import { keepMarks, marksIn } from "./marks.ts";
import { askedFor, page } from "./pages.ts";
import type { Page } from "./pages.ts";
import { ListenerFailed, listenerPlace } from "./place.ts";
import type { Place } from "./place.ts";
import { hasExactly } from "./same.ts";
import { bindSocket, releaseSocket, SocketRefused } from "./socket.ts";
import type { Bound } from "./socket.ts";
import {
  audioBytes,
  originalRef,
  pictureOf,
  recent,
  recentRefs,
  recordingChecksum,
  StoreBucket,
} from "./store.ts";
import { body, declared, upload } from "./upload.ts";
import { validId } from "./validation.ts";

const httpStatus = {
  conflict: 409,
  invalid: 400,
  missing: 404,
  refused: 403,
  too_large: 413,
  unavailable: 503,
  voice_unavailable: 503,
} as const;

const reply = (
  res: ServerResponse,
  delivery: Delivery,
  code: number,
  value?: Uint8Array | readonly Item[] | Schema.JsonObject | Page,
  type = "audio/wav"
) => {
  if (res.destroyed || res.writableEnded) {
    return;
  }
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const raw = value instanceof Uint8Array;
  const data = raw ? value : Buffer.from(JSON.stringify(value ?? {}));
  beginResponse(
    res,
    code,
    data.byteLength,
    raw ? type : "application/json",
    delivery
  );
  sendBytes(res, data);
};

const SAME = "/same/";
const PICTURES = "/pictures/";
const MAX_MARKS_BYTES = 64 * 1024;
const CAPTURES = "/v1/captures";
const isCaptures = (path: string) =>
  path === CAPTURES || path.startsWith(`${CAPTURES}?`);

/** How many requests of a kind may prepare their answer at once. */
const SLOTS = {
  audio: 1,
  checksum: 1,
  // Several apps, and a person typing into a search field.
  captures: 4,
  history: 2,
  key: 4,
  marks: 2,
  picture: 2,
  previews: 1,
  upload: 1,
};

/** One capture: its contents, its recording and its marks. */
const routeItem = (
  req: IncomingMessage,
  res: ServerResponse,
  delivery: Delivery,
  id: string,
  part: string | undefined
) =>
  Effect.gen(function* routeOneItem() {
    switch (`${req.method} ${part ?? ""}`) {
      case "GET ": {
        const bucket = yield* StoreBucket;
        yield* sendDetail(res, bucket, yield* originalRef(id), delivery);
        return;
      }
      case "GET /audio": {
        reply(res, delivery, 200, yield* audioBytes(id, delivery.reserve));
        return;
      }
      case "GET /checksum": {
        reply(res, delivery, 200, { id, ...(yield* recordingChecksum(id)) });
        return;
      }
      case "PUT /marks": {
        const length = yield* declared(req, MAX_MARKS_BYTES);
        yield* keepMarks(id, yield* marksIn(yield* body(req, length)));
        reply(res, delivery, 200, { id });
        return;
      }
      case "PUT ": {
        const receipt = yield* upload(req, id);
        reply(res, delivery, receipt.created ? 201 : 200, { id: receipt.id });
        return;
      }
      default: {
        if (req.method === "GET" && part?.startsWith(SAME) === true) {
          const digest = part.slice(SAME.length);
          reply(res, delivery, 200, { same: yield* hasExactly(id, digest) });
          return;
        }
        if (req.method === "GET" && part?.startsWith(PICTURES) === true) {
          const digest = part.slice(PICTURES.length);
          const found = yield* pictureOf(id, digest, delivery.reserve);
          reply(res, delivery, 200, found.bytes, found.type);
          return;
        }
        reply(res, delivery, 404);
      }
    }
  });

const route = (
  req: IncomingMessage,
  res: ServerResponse,
  delivery: Delivery,
  keys: Keys | undefined
) =>
  Effect.gen(function* routeDevice() {
    const path = req.url ?? "";
    if (keys !== undefined && isKeyRequest(path)) {
      const { status, value } = yield* keys.answer(req);
      reply(res, delivery, status, value);
      return;
    }
    if (req.method === "GET" && path === "/v1/recent") {
      const bucket = yield* StoreBucket;
      yield* sendOriginals(res, bucket, yield* recentRefs, delivery);
      return;
    }
    if (req.method === "GET" && path === "/v1/previews") {
      reply(res, delivery, 200, yield* recent());
      return;
    }
    if (req.method === "GET" && isCaptures(path)) {
      const params = new URLSearchParams(path.slice(CAPTURES.length));
      reply(res, delivery, 200, yield* page(yield* askedFor(params)));
      return;
    }
    const match =
      /^\/v1\/items\/(?<id>[^/]+)(?<part>\/audio|\/checksum|\/marks|\/(?:same|pictures)\/[\da-f]{64})?$/u.exec(
        path
      );
    const id = match?.groups?.id;
    if (id !== undefined && validId(id)) {
      yield* routeItem(req, res, delivery, id, match?.groups?.part);
      return;
    }
    reply(res, delivery, 404);
  });

const transferKind = (req: IncomingMessage) => {
  if (isKeyRequest(req.url ?? "")) {
    return "key";
  }
  if (req.method === "PUT") {
    return req.url?.endsWith("/marks") === true ? "marks" : "upload";
  }
  // Both read a whole recording back from storage.
  if (/\/checksum$|\/same\/[^/]*$/u.test(req.url ?? "")) {
    return "checksum";
  }
  if (req.url?.includes(PICTURES) === true) {
    return "picture";
  }
  if (isCaptures(req.url ?? "")) {
    return "captures";
  }
  if (req.url === "/v1/previews") {
    return "previews";
  }
  return req.url?.endsWith("/audio") === true ? "audio" : "history";
};

/** Why a key keeps this request out: a status and what to say, or nothing. */
const keptOut = (
  keys: Keys | undefined,
  req: IncomingMessage,
  res: ServerResponse
) => {
  if (keys === undefined || isKeyRequest(req.url ?? "")) {
    return;
  }
  try {
    const code = keys.refuses(req, res);
    return code === undefined
      ? undefined
      : { status: code === "ONLY_PUTS_IN" ? 403 : 401, value: { code } };
  } catch {
    // The list can't be read. The device keeps what it has and tries again.
    return { status: 503, value: {} };
  }
};

export const makeListener = (
  login: string,
  idleMs = DEFAULT_IDLE_MS,
  keys?: Keys
) =>
  Effect.gen(function* makeDeviceListener() {
    const run = Effect.runForkWith(yield* Effect.context<IIIWorker>());
    const track = downloads(yield* downloadLimits);
    const active = {
      audio: 0,
      captures: 0,
      checksum: 0,
      history: 0,
      key: 0,
      marks: 0,
      picture: 0,
      previews: 0,
      upload: 0,
    };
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
        const refusal = keptOut(keys, req, res);
        if (refusal !== undefined) {
          if (refusal.status === 503) {
            run(listAway);
          }
          reply(res, delivery, refusal.status, refusal.value);
          return;
        }
        if (active[slot] >= SLOTS[slot]) {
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
            download ? { ...delivery, reserve: download.reserve } : delivery,
            keys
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
        if (req.method === "GET") {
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

/** The devices with keys, from the environment; `undefined` when there are none. */
const deviceKeys = Effect.gen(function* openDeviceKeys() {
  const place = yield* keyPlace(process.env);
  if (place === undefined) {
    return;
  }
  const list = yield* Effect.acquireRelease(openList(place), (open) =>
    Effect.sync(open.close)
  );
  if (list.isNew) {
    yield* Effect.logWarning(
      "Capture made a new list of device keys. Nobody is on it."
    );
  }
  // Whoever couldn't be told of a new device at once is told later.
  yield* tellOfDevices(list).pipe(
    Effect.repeat(Schedule.spaced("5 minutes")),
    Effect.forkScoped
  );
  return makeKeys(place, list);
});

export const deviceListener = Layer.effectDiscard(
  Effect.gen(function* bindDevices() {
    const place = yield* listenerPlace(process.env);
    if (place !== undefined) {
      const keys = yield* deviceKeys;
      yield* listen(
        yield* makeListener(place.login, DEFAULT_IDLE_MS, keys),
        place
      );
    }
  })
);
