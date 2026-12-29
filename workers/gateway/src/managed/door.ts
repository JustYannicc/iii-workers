import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { Effect, Layer, Schedule } from "effect";
import { createLogger } from "evlog";
import { handoverRoute } from "managed-contract/routes";

import { keyPlaces } from "../key-places.ts";
import { listenForChanges } from "../listener.ts";
import { DOOR_LIMITS, isModelRoute, refuseSocket } from "../model-routes.ts";
import { queuePlaces, queueShare } from "../queue-share.ts";
import { pathOf } from "../relay-headers.ts";
import { isWebSocketHandshake } from "../relay-upgrade.ts";
import { settings } from "../settings.ts";
import { TeamPool } from "../team-pool.ts";
import { accessHandler } from "./access.ts";
import { managedDrain, MANAGED_GRACE_MS } from "./drain.ts";
import { open, refuse, retrySeconds, unavailable } from "./exchange.ts";
import type { Target } from "./exchange.ts";
import { models } from "./models.ts";
import type { startup } from "./transport.ts";

type Managed = Omit<
  Extract<ReturnType<typeof startup>, { page: "team" }>,
  "console"
>;
interface Event {
  readonly managed: true;
  readonly route: "inference" | "models" | "ws" | "access";
  readonly status: number;
  readonly durationMs: number;
}

const notFound = '{"gateway":"not_found"}';
const invalidUpgrade = '{"gateway":"invalid_upgrade"}';

const probe = async (res: ServerResponse, target: Target) => {
  const stop = new AbortController();
  res.once("close", () => {
    stop.abort();
  });
  const signal = target.cutoff
    ? AbortSignal.any([stop.signal, target.cutoff])
    : stop.signal;
  const stream = await open(target, signal).catch(() => null);
  const ready = stream !== null;
  stream?.destroy();
  res.writeHead(ready ? 200 : 503, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify({ ready }));
};

export const managedListener = (
  identify: Managed["peer"],
  current: () => Target,
  record: (event: Event) => void = (event) => {
    createLogger({ ...event }).emit();
  }
) => {
  const access = accessHandler(identify);
  const share = queueShare(queuePlaces);
  const places = keyPlaces();
  const used = new WeakSet<IncomingMessage["socket"]>();
  const observe = (route: Event["route"]) => {
    const start = performance.now();
    return (status: number) => {
      record({
        managed: true,
        route,
        status,
        durationMs: Math.round(performance.now() - start),
      });
    };
  };
  const handle = async (
    req: IncomingMessage,
    res: ServerResponse,
    target: Target
  ) => {
    if (used.has(req.socket)) {
      res.destroy();
      return;
    }
    if (req.method === "GET" && req.url === "/livez") {
      res.writeHead(200);
      res.end();
      return;
    }
    if (req.method === "GET" && req.url === "/readyz") {
      await probe(res, target);
      return;
    }
    const route = req.method === "POST" ? handoverRoute(req.url) : undefined;
    if (route && req.headers.upgrade === undefined) {
      used.add(req.socket);
      res.shouldKeepAlive = false;
      // Even a refusal or disconnect would reveal when someone uploaded.
      if (route.bearer !== "tools") {
        const done = observe("access");
        res.once("close", () => {
          done(res.headersSent ? res.statusCode : 499);
        });
      }
      await access(req, res, route, target);
      return;
    }
    if (!isModelRoute(req.url)) {
      refuse(res, 404);
      return;
    }
    const done = observe(
      pathOf(req.url) === "/v1/models" ? "models" : "inference"
    );
    res.once("close", () => {
      done(res.headersSent ? res.statusCode : 499);
    });
    await models(req, { kind: "http", res }, target, share, places);
  };
  return (server: Server) => {
    const drain = managedDrain(server);
    const target = () => ({ ...current(), cutoff: drain.cutoff });
    // Count all raw headers within Node's byte bound, without truncation.
    server.maxHeadersCount = 0;
    server.on("request", (req, res) => {
      req.on("error", () => {
        res.destroy();
      });
      res.on("error", () => {
        res.destroy();
      });
      if (drain.stopping()) {
        refuse(res, 503, isModelRoute(req.url) ? unavailable : undefined);
        return;
      }
      handle(req, res, target()).catch(() => {
        refuse(res, 503);
      });
    });
    server.on("upgrade", (req, socket, head) => {
      socket.on("error", () => {
        socket.destroy();
      });
      if (drain.stopping()) {
        refuseSocket(
          socket,
          "503 Service Unavailable",
          unavailable,
          isModelRoute(req.url) ? retrySeconds : undefined
        );
        return;
      }
      if (used.has(req.socket) || !isModelRoute(req.url)) {
        refuseSocket(socket, "404 Not Found", notFound);
        return;
      }
      if (!isWebSocketHandshake(req)) {
        refuseSocket(socket, "400 Bad Request", invalidUpgrade);
        return;
      }
      const done = observe("ws");
      let status = 499;
      socket.once("close", () => {
        done(status);
      });
      const report = (code: number) => {
        status = code;
      };
      models(
        req,
        { kind: "ws", socket, head, report },
        target(),
        share,
        places
      ).catch(() => socket.destroy());
    });
    return drain.stop;
  };
};

type Current = typeof settings.schema.Type;
const allowed = (value: Current) =>
  value.caps.length === 0 && value.instances.length === 0;

export const managedDoor = <R = never>(
  config: Managed,
  dashboard: Layer.Layer<never, never, R> = Layer.empty
) =>
  Layer.unwrap(
    Effect.gen(function* managedFrontDoor() {
      // The defaults contain no caps or instances. They cannot establish
      // that the stored configuration is safe to serve.
      const loaded = yield* settings.loaded.pipe(
        Effect.repeat({
          schedule: Schedule.spaced("250 millis"),
          until: (read) => read,
        }),
        Effect.timeoutOption("1 minute")
      );
      if (loaded._tag === "None") {
        return yield* Effect.die(
          new Error("Managed gateway settings unavailable")
        );
      }
      let value = yield* settings.get;
      if (!allowed(value)) {
        return yield* Effect.die(
          new Error("Managed mode refuses caps and proxy instances")
        );
      }
      const pool = yield* TeamPool;
      const run = Effect.runPromiseWith(yield* Effect.context());
      const ready = async () => {
        const state = await run(pool.current);
        return allowed(value) && state.configured && state.ready;
      };
      const attach = managedListener(config.peer, () => ({
        connect: config.connect,
        ready,
        connectMs: value.connectSeconds * 1000,
        totalMs: value.streamTotalMinutes * 60_000,
        idleMs: value.streamIdleSeconds * 1000,
      }));
      const listener = listenForChanges(
        DOOR_LIMITS,
        MANAGED_GRACE_MS,
        (next) => {
          value = next;
        },
        (server, onStop) => {
          onStop(attach(server));
        },
        notFound
      );
      // Check settings before registering the dashboard. Drain both in parallel
      // so a slow panel cannot postpone closing the listener.
      return Layer.merge(Layer.effectDiscard(listener), dashboard);
    })
  );
