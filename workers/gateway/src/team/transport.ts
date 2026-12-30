import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { socketStatusPath } from "managed-contract/socket-status";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

import { inferenceKey } from "../inference-key.ts";
import { DOOR_LIMITS, refuseSocket } from "../model-routes.ts";
import { ownLimitHeader, refusedBefore, tooMany } from "../queue-share.ts";
import type { QueueShare, Visit } from "../queue-share.ts";
import { isWebSocketHandshake } from "../relay-upgrade.ts";
import { takeIn } from "../take-in.ts";
import { framingOf } from "../upstream-request.ts";
import { responsesEndings } from "./answer.ts";
import { delivered } from "./delivered.ts";
import { toolUpload } from "./identity.ts";
import type { RefusedField } from "./request-fields.ts";
import {
  bodyLimit,
  claudeConversation,
  operation,
  parseInference,
  readBody,
} from "./request.ts";
import type { Inference, Operation } from "./request.ts";
import { monitor, StaleOwnerError } from "./stream-guard.ts";
import type { StreamAuthority } from "./stream-guard.ts";
import { confirmed, UnconfirmedTurnError } from "./unconfirmed-turn.ts";
import { verifierUnavailable } from "./verification.ts";

export interface Refusal {
  readonly status: 400 | 401 | 403 | 404 | 429 | 502 | 503;
  readonly code:
    | "invalid_request"
    | "previous_response_not_found"
    | "unauthorized"
    | "forbidden"
    | "rate_limited"
    | "model_unavailable"
    | "capacity"
    | "inventory_unavailable"
    | "unavailable"
    | "not_found"
    | "upstream_failed";
  readonly retryAfterSeconds?: number;
}

const unauthorized: Refusal = { status: 401, code: "unauthorized" };
const invalid: Refusal = { status: 400, code: "invalid_request" };
const unavailable: Refusal = { status: 503, code: "unavailable" };

export type Output = {
  readonly signal: AbortSignal;
  readonly waitForOutput?: (signal: AbortSignal) => Promise<void>;
  /** Settles once the caller has the turn's ending. A gone caller aborts. */
  readonly delivered?: Promise<unknown>;
  /** Called once this request got its turn and an account. A refused one ends
   * anyway. */
  readonly decided?: (() => void) | undefined;
} & (
  | {
      readonly sendEvent: (json: string) => void;
      readonly write?: never;
    }
  | {
      readonly sendEvent?: never;
      readonly write: (
        bytes: Uint8Array,
        stream: boolean,
        attempt?: AbortSignal
      ) => Promise<void>;
    }
);

interface Authorized extends StreamAuthority {
  readonly holder?: { readonly caller: string; readonly credential: string };
  readonly discover: (
    signal: AbortSignal
  ) => Promise<readonly { model: string; provider: string }[]>;
  readonly dispatch: (
    request: Inference,
    output: Output
  ) => Promise<Refusal | undefined>;
}

type Route = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export interface DoorOptions {
  readonly onFieldRefusal?: (field: RefusedField) => void;
  readonly authorize: (key: string, signal: AbortSignal) => Promise<Authorized>;
  readonly access: Route;
  readonly console: Route;
  readonly health: (probe: "/livez" | "/readyz") => Promise<boolean>;
  /** The refusal for a request that carries no turn, once a drain has begun. */
  readonly refusal?: () => Refusal | undefined;
  /** What one person may have waiting here. Without it nobody is limited. */
  readonly share?: QueueShare;
  /** Told how many requests of a key the Gateway refused before this one. */
  readonly onRefusedBefore?: (credential: string, count: number) => void;
  readonly totalMs: number;
}

// The events that end a turn, the same ones its accounting ends on. A client
// may send its next create as soon as it sees one, so the door publishes them
// only after the turn has settled.
const terminal = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ type: Schema.Literals(responsesEndings) })
  )
);
// Decoded, not matched: a type may be spelled with JSON escapes.
const isTerminal = (event: string) => Option.isSome(terminal(event));
const success = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ type: Schema.Literal("response.completed") })
  )
);
const isSuccess = (event: string) => Option.isSome(success(event));
const upstreamFailed: Refusal = { status: 502, code: "upstream_failed" };

interface FieldRefusal {
  readonly status: 400;
  readonly field: RefusedField;
}

const refusalError = (failure: Refusal | FieldRefusal) => {
  if ("code" in failure) {
    return { code: failure.code, message: failure.code };
  }
  const { field } = failure;
  if (field === "stream") {
    return {
      code: "stream_unsupported",
      message: "Team WebSocket requests do not support stream: false.",
    };
  }
  return field === "generate"
    ? {
        code: "prepare_unsupported",
        message: "Team requests do not support generate: false.",
      }
    : {
        code: `${field}_unsupported`,
        message: `Team requests do not support ${field}.`,
      };
};

const refusalBody = (failure: Refusal | FieldRefusal) =>
  JSON.stringify({ error: refusalError(failure) });

const refusalEvent = (failure: Refusal | FieldRefusal) =>
  JSON.stringify({
    type: "error",
    status: failure.status,
    error: refusalError(failure),
    // An event has no headers of its own, and this wait is the whole point.
    ...(failure === tooMany && {
      headers: { "retry-after": String(tooMany.retryAfterSeconds) },
    }),
  });

const parseTurn = (path: Operation, data: Buffer, websocket: boolean) => {
  let refusal: FieldRefusal | Refusal | undefined;
  const request = parseInference(path, data, websocket, (field) => {
    refusal =
      field === "previous_response_id"
        ? { status: 400, code: "previous_response_not_found" }
        : { status: 400, field };
  });
  return request ?? refusal;
};

const reject = (
  res: ServerResponse,
  failure: Refusal | FieldRefusal,
  observe?: DoorOptions["onFieldRefusal"]
) => {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  if ("field" in failure && observe) {
    res.once("finish", () => {
      observe(failure.field);
    });
  }
  if (
    "retryAfterSeconds" in failure &&
    failure.retryAfterSeconds !== undefined
  ) {
    res.setHeader("retry-after", failure.retryAfterSeconds);
    // Who has too many answers running. The Gateway can say that by itself from
    // then on. The queue's share it knows anyway.
    if (failure.code === tooMany.code && failure !== tooMany) {
      res.setHeader(ownLimitHeader, failure.retryAfterSeconds);
    }
  }
  res.writeHead(failure.status, {
    connection: "close",
    "content-type": "application/json",
  });
  res.end(refusalBody(failure));
};

export { StaleOwnerError } from "./stream-guard.ts";

const identityUnavailable: Refusal = { ...unavailable, retryAfterSeconds: 1 };

const authenticate = async (
  options: DoorOptions,
  req: IncomingMessage,
  signal: AbortSignal
): Promise<Authorized | Refusal> => {
  const key = inferenceKey(req);
  if (key === undefined) {
    return unauthorized;
  }
  try {
    return await options.authorize(
      key,
      AbortSignal.any([signal, AbortSignal.timeout(5000)])
    );
  } catch (error) {
    return error instanceof StaleOwnerError || verifierUnavailable(error)
      ? identityUnavailable
      : unauthorized;
  }
};

const httpOutput = (
  res: ServerResponse,
  signal: AbortSignal,
  watcher: ReturnType<typeof monitor>
): Output => ({
  signal,
  delivered: delivered(res),
  waitForOutput: watcher.beforeOutput,
  write: async (bytes, stream, attempt = signal) => {
    attempt.throwIfAborted();
    watcher.assertCurrent();
    if (!res.headersSent) {
      res.writeHead(200, {
        "content-type": stream ? "text/event-stream" : "application/json",
      });
    }
    if (!res.write(bytes)) {
      await once(res, "drain", { signal: attempt });
    }
  },
});

// What the request line alone refuses. A draining writer refuses a turn only
// once its body has arrived: closing on an upload could hide the answer
// behind a reset.
const early = (
  options: DoorOptions,
  req: IncomingMessage,
  path: Operation | undefined
): Refusal | undefined => {
  if (req.method === "GET" && req.url === "/v1/models") {
    return options.refusal?.();
  }
  return path === undefined || req.method !== "POST"
    ? { code: "not_found", status: 404 }
    : undefined;
};

// Only a request that provably never left may invite another try.
const lost = (res: ServerResponse, unconfirmed: boolean) => {
  if (!unconfirmed) {
    reject(res, unavailable);
    return;
  }
  if (!res.headersSent) {
    res.setHeader("x-should-retry", "false");
  }
  reject(res, upstreamFailed);
};

// Only a door behind the Gateway, whose peer was checked, believes its count and
// tells it when a request has had its turn.
type Door = DoorOptions & { readonly handedOver?: boolean };

const recognize = (
  options: Door,
  req: IncomingMessage,
  { holder }: Authorized,
  visit: Visit | undefined
) => {
  if (!holder) {
    return;
  }
  visit?.known(holder);
  const count = refusedBefore(req);
  if (options.handedOver === true && count > 0) {
    options.onRefusedBefore?.(holder.credential, count);
  }
};

// Whose place it takes comes first, since that asks nobody.
const enter = async (
  options: Door,
  req: IncomingMessage,
  res: ServerResponse,
  signal: AbortSignal,
  turn: boolean
): Promise<{ auth: Authorized; visit: Visit | undefined } | Refusal> => {
  const key = turn ? inferenceKey(req) : undefined;
  const visit = key === undefined ? undefined : options.share?.arrive(key);
  if (key !== undefined && options.share && !visit) {
    await takeIn(req);
    return tooMany;
  }
  res.once("close", () => {
    visit?.leave();
  });
  const auth = await authenticate(options, req, signal);
  if ("status" in auth) {
    return auth;
  }
  recognize(options, req, auth, visit);
  return { auth, visit };
};

// The key can have ended while the content arrived.
const ended = async (
  watcher: ReturnType<typeof monitor>,
  signal: AbortSignal
): Promise<Refusal | undefined> => {
  let refused: Refusal | undefined;
  try {
    await watcher.recheck();
    signal.throwIfAborted();
  } catch (error) {
    await watcher.beforeRefusal();
    refused =
      error instanceof StaleOwnerError || verifierUnavailable(error)
        ? identityUnavailable
        : unauthorized;
  }
  return refused;
};

const inference = async (
  options: Door,
  req: IncomingMessage,
  res: ServerResponse
) => {
  const path = operation(req.url);
  const refused = early(options, req, path);
  if (refused) {
    reject(res, refused);
    return;
  }
  const stop = new AbortController();
  const { signal } = stop;
  res.once("close", () => {
    stop.abort();
  });
  signal.addEventListener(
    "abort",
    () => {
      if (!res.writableFinished) {
        res.destroy();
      }
    },
    { once: true }
  );
  const lifetime = setTimeout(() => {
    stop.abort();
  }, options.totalMs);
  res.once("close", () => {
    clearTimeout(lifetime);
  });
  const entered = await enter(options, req, res, signal, path !== undefined);
  if (signal.aborted) {
    return;
  }
  if ("status" in entered) {
    reject(res, entered);
    return;
  }
  const { auth, visit } = entered;
  if (path === undefined) {
    const models = await auth.discover(signal);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        object: "list",
        data: models.map(({ model, provider }) => ({
          id: model,
          object: "model",
          owned_by: provider,
        })),
      })
    );
    return;
  }
  const watcher = monitor(auth, stop);
  const body = await readBody(req);
  const request = body && parseTurn(path, body, false);
  if (!request || signal.aborted) {
    await watcher.beforeRefusal();
    reject(res, invalid);
    return;
  }
  const gone = await ended(watcher, signal);
  if (gone) {
    reject(res, gone);
    return;
  }
  if ("status" in request) {
    reject(res, request, options.onFieldRefusal);
    return;
  }
  if (visit?.wait() === false) {
    reject(res, tooMany);
    return;
  }
  let told = false;
  let failure: Refusal | undefined;
  try {
    failure = await auth.dispatch(
      { ...request, affinity: request.affinity ?? claudeConversation(req) },
      {
        ...httpOutput(res, signal, watcher),
        decided: () => {
          visit?.leave();
          // The provider's first word can take long. The Gateway's place in the queue
          // is free, and hearing that once is enough.
          if (options.handedOver === true && !told && !res.headersSent) {
            told = true;
            res.writeProcessing();
          }
        },
      }
    );
    if (failure?.status !== 401) {
      await confirmed(failure, async () => {
        await watcher.beforeOutput(signal);
      });
    }
  } catch (error) {
    await watcher.beforeRefusal();
    lost(res, error instanceof UnconfirmedTurnError);
    return;
  }
  if (failure?.status === 401) {
    await watcher.beforeRefusal();
    reject(res, unauthorized);
    return;
  }
  if (failure) {
    reject(res, failure);
    return;
  }
  res.end();
};

// The identity and administration rows of the managed handover table.
const isControl = (req: IncomingMessage) =>
  req.url?.startsWith("/access/v1/") === true ||
  req.url?.startsWith("/pool/v1/") === true;

const handle = async (
  options: Door,
  req: IncomingMessage,
  res: ServerResponse
) => {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  const control = isControl(req);
  // The identity and administration rows take POST only: any other method
  // is the same empty 404 as a path outside the table, before any framing.
  if (control && req.method !== "POST") {
    res.writeHead(404, { connection: "close", "content-length": 0 });
    res.end();
    return;
  }
  if (req.rawHeaders.length > 256 || "refused" in framingOf(req)) {
    reject(res, invalid);
    return;
  }
  if (req.method === "GET" && (req.url === "/readyz" || req.url === "/livez")) {
    res.writeHead((await options.health(req.url)) ? 200 : 503);
    res.end();
    return;
  }
  if (req.url?.startsWith("/access/v1/") === true) {
    await options.access(req, res);
    return;
  }
  if (req.url?.startsWith("/pool/v1/") === true) {
    await options.console(req, res);
    return;
  }
  await inference(options, req, res);
};

const websocket = (
  ws: WebSocket,
  auth: Authorized,
  stop: AbortController,
  arrive: () => Visit | undefined,
  { totalMs, onFieldRefusal, share }: DoorOptions
) => {
  const { signal } = stop;
  const lifetime = setTimeout(() => {
    stop.abort();
  }, totalMs);
  const close = () => {
    stop.abort();
  };
  ws.once("close", close);
  ws.on("error", close);
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(lifetime);
      ws.terminate();
    },
    { once: true }
  );
  const watcher = monitor(auth, stop);
  let busy = false;
  // The ending before. A caller who stops reading waits here, and holds one
  // place at most.
  let before: Promise<undefined> | undefined;
  const checkOutput = () => {
    signal.throwIfAborted();
    watcher.assertCurrent();
    if (ws.bufferedAmount > bodyLimit || ws.readyState !== ws.OPEN) {
      stop.abort();
      signal.throwIfAborted();
    }
  };
  const sendEvent = (data: string, sent?: () => void) => {
    checkOutput();
    ws.send(data, sent);
  };
  // Returns the events that end the turn, held until it has settled.
  const turn = async (
    data: Buffer,
    sent: Promise<unknown>,
    visit: Visit | undefined
  ): Promise<readonly string[] | FieldRefusal> => {
    const request = parseTurn("/v1/responses", data, true);
    if (!request || "code" in request) {
      return [refusalEvent(request ?? invalid)];
    }
    if ("status" in request) {
      return request;
    }
    await watcher.recheck();
    signal.throwIfAborted();
    if (visit?.wait() === false) {
      return [refusalEvent(tooMany)];
    }
    const held: string[] = [];
    let heldBytes = 0;
    const hold = (event: string) => {
      signal.throwIfAborted();
      heldBytes += Buffer.byteLength(event);
      if (heldBytes > bodyLimit) {
        stop.abort();
        signal.throwIfAborted();
      }
      held.push(event);
    };
    // A turn has exactly one ending. Anything after it makes the answer
    // malformed: nothing follows the ending, and one error replaces it. A
    // dispatch that rejects has not settled, so its turn publishes no ending:
    // the socket closes and the client treats the turn as unknown.
    let endedAt = -1;
    let malformed = false;
    const failure = await auth.dispatch(request, {
      decided: visit?.leave,
      delivered: sent,
      waitForOutput: watcher.beforeOutput,
      sendEvent: (event) => {
        if (endedAt >= 0) {
          malformed = true;
          return;
        }
        const ending = isTerminal(event);
        if (held.length === 0 && !ending) {
          sendEvent(event);
          return;
        }
        if (ending) {
          endedAt = held.length;
        }
        hold(event);
      },
      signal,
    });
    signal.throwIfAborted();
    // A success the attempt could not settle is replaced too. An upstream
    // failure ending stands alone.
    const ending = held[endedAt];
    if (
      endedAt >= 0 &&
      (malformed || (failure && ending !== undefined && isSuccess(ending)))
    ) {
      held.splice(endedAt);
      heldBytes = held.reduce(
        (total, event) => total + Buffer.byteLength(event),
        0
      );
      endedAt = -1;
    }
    // A turn left without an ending ends with one error. A malformed answer
    // ends with the generic one, whatever dispatch refused.
    if (endedAt < 0) {
      hold(
        refusalEvent(malformed ? upstreamFailed : (failure ?? upstreamFailed))
      );
    }
    return held;
  };
  // The next create is welcome once the client can see the turn has ended.
  // Held events wait until the turn has settled, so authorization is checked
  // again before they go out: it may have ended while the turn settled.
  const settle = async (data: Buffer) => {
    await before;
    const flushed = Promise.withResolvers<undefined>();
    const visit = arrive();
    let ending: readonly string[] | FieldRefusal;
    try {
      ending =
        share && !visit
          ? [refusalEvent(tooMany)]
          : await turn(data, flushed.promise, visit);
    } finally {
      visit?.leave();
    }
    await watcher.recheck();
    signal.throwIfAborted();
    await watcher.beforeOutput(signal);
    busy = false;
    if ("field" in ending) {
      checkOutput();
      const sent = Promise.withResolvers<Error | undefined>();
      ws.send(refusalEvent(ending), sent.resolve);
      const error = await sent.promise;
      if (error) {
        throw error;
      }
      onFieldRefusal?.(ending.field);
      return;
    }
    // Frames leave in order, so the last one stands for all of them.
    before = flushed.promise;
    const last = ending.length - 1;
    for (const [at, event] of ending.entries()) {
      sendEvent(event, () => {
        if (at === last) {
          flushed.resolve(undefined);
        }
      });
    }
  };
  ws.on("message", (data, binary) => {
    if (binary || !Buffer.isBuffer(data) || busy) {
      close();
      return;
    }
    busy = true;
    settle(data).catch(close);
  });
};

const upgrade = async (
  options: Door,
  server: WebSocketServer,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer
) => {
  socket.pause();
  const stop = new AbortController();
  socket.once("close", () => {
    stop.abort();
  });
  socket.on("error", () => {
    socket.destroy();
  });
  // No identity or administration row is ever an upgrade.
  if (isControl(req)) {
    socket.write(
      "HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      () => {
        socket.destroy();
      }
    );
    return;
  }
  if (
    req.rawHeaders.length > 256 ||
    req.url !== "/v1/responses" ||
    !isWebSocketHandshake(req) ||
    req.headers["sec-websocket-version"] !== "13" ||
    req.headers["sec-websocket-protocol"] !== undefined ||
    req.headers.origin !== undefined
  ) {
    refuseSocket(socket, "400 Bad Request", refusalBody(invalid));
    return;
  }
  const refused = options.refusal?.();
  if (refused) {
    refuseSocket(
      socket,
      "503 Service Unavailable",
      refusalBody(refused),
      refused.retryAfterSeconds
    );
    return;
  }
  const auth = await authenticate(options, req, stop.signal);
  if (socket.destroyed || stop.signal.aborted) {
    return;
  }
  if ("status" in auth) {
    refuseSocket(
      socket,
      auth.status === 503 ? "503 Service Unavailable" : "401 Unauthorized",
      refusalBody(auth),
      auth.retryAfterSeconds
    );
    return;
  }
  recognize(options, req, auth, undefined);
  server.handleUpgrade(req, socket, head, (ws) => {
    const key = inferenceKey(req);
    const arrive = () => {
      const visit = key === undefined ? undefined : options.share?.arrive(key);
      if (auth.holder) {
        visit?.known(auth.holder);
      }
      return visit;
    };
    websocket(ws, auth, stop, arrive, options);
    socket.resume();
  });
};

/** A separate listener so no team path can fall through to the personal relay. */
export const teamDoor = (
  given: DoorOptions,
  connection?: {
    readonly admit: (request: IncomingMessage) => boolean;
    readonly requireHostHeader: boolean;
    readonly status?: Route;
  }
) => {
  const options: Door = { ...given, handedOver: connection !== undefined };
  const upgrades = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: bodyLimit,
  });
  const server = createServer(
    {
      requireHostHeader: connection?.requireHostHeader ?? true,
      headersTimeout: DOOR_LIMITS.headersMs,
      requestTimeout: DOOR_LIMITS.requestMs,
      connectionsCheckingInterval: DOOR_LIMITS.checkEveryMs,
    },
    (req, res) => {
      if (connection) {
        if (!connection.admit(req)) {
          req.socket.destroy();
          return;
        }
        // Node's request limit only advertises close. End the socket even
        // when the client keeps sending a body that we have refused.
        res.shouldKeepAlive = false;
        if (connection.status && req.url === socketStatusPath) {
          res.on("error", () => {
            res.destroy();
          });
          connection.status(req, res).catch(() => {
            res.destroy();
          });
          return;
        }
        res.setHeader("connection", "close");
      }
      const upload = toolUpload(req, res);
      res.on("error", () => {
        if (!res.writableFinished) {
          res.destroy();
        }
      });
      handle(options, req, res).catch(() => {
        if (!upload || upload.active()) {
          reject(res, unavailable);
        }
      });
    }
  );
  server.maxConnections = DOOR_LIMITS.maxConnections;
  // Node truncates headers over its count limit. Keep one extra pair so
  // excessive headers are refused instead of hiding a duplicate credential.
  server.maxHeadersCount = 129;
  server.on("upgrade", (req, socket, head) => {
    if (
      connection &&
      (!connection.admit(req) ||
        (connection.status && req.url === socketStatusPath))
    ) {
      socket.destroy();
      return;
    }
    upgrade(options, upgrades, req, socket, head).catch(() => {
      socket.destroy();
    });
  });
  server.on("connect", (_req, socket) => {
    socket.destroy();
  });
  return {
    server,
    close: () => {
      server.close();
      server.closeAllConnections();
      for (const ws of upgrades.clients) {
        ws.terminate();
      }
      upgrades.close();
    },
  };
};
