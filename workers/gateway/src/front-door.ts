// The front door: a listener of the worker's own that relays model traffic to the first
// instance, byte for byte, and records each turn as a call of gateway::turn. It listens while
// the worker runs, moves when the listen setting changes, and needs no key of its own: each
// caller's key passes through to the proxy, which checks it.
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { Effect, FiberSet, Layer, Option, Stream } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { BalanceTriggers } from "./balance-triggers.ts";
import { capDoor } from "./cap-door.ts";
import { DestinationNotAllowed } from "./destination-error.ts";
import { AllowedDestinations, checkTrafficOrigin } from "./destinations.ts";
import { LIMITS_TIMING, limitsDoor } from "./limits-door.ts";
import type { LimitsTiming } from "./limits-door.ts";
import {
  DOOR_LIMITS,
  isModelRoute,
  isReservedRoute,
  NOT_A_MODEL_ROUTE,
  NOT_A_WEBSOCKET,
  refuseSocket,
} from "./model-routes.ts";
import type { DoorLimits } from "./model-routes.ts";
import { isWebSocketHandshake, relayUpgrade } from "./relay-upgrade.ts";
import { relayHttp } from "./relay.ts";
import type { Target } from "./relay.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings, Instance } from "./settings.ts";
import { turn } from "./turn-contract.ts";
import type { TurnFacts } from "./turn-contract.ts";
import { framingOf } from "./upstream-request.ts";

type Current = typeof settings.schema.Type;

/** Where the first instance takes traffic, and the limits, from the current settings. */
const targetOf = (
  current: Current,
  allowed: Effect.Success<typeof AllowedDestinations>
): Target | DestinationNotAllowed | undefined => {
  const instance: Instance | undefined = current.instances[0];
  if (instance === undefined) {
    return undefined;
  }
  const url = checkTrafficOrigin(allowed, instance);
  if (url instanceof DestinationNotAllowed) {
    return url;
  }
  return {
    connectMs: current.connectSeconds * 1000,
    idleMs: current.streamIdleSeconds * 1000,
    instance: instance.name,
    totalMs: current.streamTotalMinutes * 60_000,
    url,
  };
};

const refusalBody = (failure: DestinationNotAllowed | undefined) =>
  JSON.stringify(
    failure === undefined
      ? { error: "front door: no instance is configured" }
      : {
          error: {
            _tag: failure._tag,
            field: failure.field,
            instance: failure.instance,
            message: failure.message,
          },
        }
  );

const refuse = (
  res: ServerResponse,
  failure: DestinationNotAllowed | undefined
) => {
  res.writeHead(503, { "content-type": "application/json" });
  res.end(refusalBody(failure));
};

const splitListen = (listen: string) => {
  const at = listen.lastIndexOf(":");
  return {
    host: listen.slice(0, at).replaceAll(/^\[|\]$/gu, ""),
    port: Number(listen.slice(at + 1)),
  };
};

/** A listening front door and every socket it has open, upgraded ones included. */
interface Door {
  readonly listen: string;
  readonly server: Server;
  readonly sockets: Set<Duplex>;
}

/** How long open connections get at shutdown before they are cut. */
const SHUTDOWN_GRACE_MS = 5000;

/**
 * Stop taking connections at once (the port is free again), let open ones finish for up to
 * `graceMs`, then cut what is left. Completes when every connection is gone.
 */
const drain = (door: Door, graceMs: number) =>
  Effect.callback<undefined>((resume) => {
    const cut = setTimeout(() => {
      for (const socket of door.sockets) {
        socket.destroy();
      }
    }, graceMs);
    door.server.close(() => {
      clearTimeout(cut);
      resume(Effect.undefined);
    });
    door.server.closeIdleConnections();
    return Effect.sync(() => {
      clearTimeout(cut);
    });
  });

/**
 * The front door; `shutdownGraceMs` is how long open connections get when it stops, `limits`
 * what it holds a caller to, `timing` the pace of its own limits read (`GET /v1/iii/limits`).
 */
export const frontDoorWith = (
  shutdownGraceMs: number,
  limits: DoorLimits = DOOR_LIMITS,
  timing: LimitsTiming = LIMITS_TIMING
) =>
  Layer.effectDiscard(
    Effect.gen(function* frontDoor() {
      const context = yield* Effect.context<IIIWorker | CurrentSettings>();
      const runFork = Effect.runForkWith(context);
      const balancer = Option.getOrUndefined(
        yield* Effect.serviceOption(BalanceTriggers)
      );
      const allowed = yield* AllowedDestinations;
      let target = targetOf(yield* settings.get, allowed);
      let door: Door | undefined;

      // A turn's record must never hold up or break the relay: it is sent after the answer, and a
      // failure to record is logged, not passed on. A model turn brings the account's new limit
      // figures, so the balancer works the shares out again (turns that come together, once).
      const records = yield* FiberSet.make();
      const sendRecord = yield* FiberSet.runtime(records)<IIIWorker>();
      yield* Effect.addFinalizer(() => FiberSet.awaitEmpty(records));
      const record = (facts: TurnFacts) => {
        sendRecord(
          call(turn, facts).pipe(
            Effect.asVoid,
            Effect.catchCause((cause) =>
              Effect.logWarning("a turn was not recorded", cause)
            )
          )
        );
        if (
          balancer !== undefined &&
          (facts.model !== undefined ||
            facts.status === 429 ||
            (facts.websocket &&
              facts.status === 101 &&
              facts.outcome === "completed"))
        ) {
          runFork(balancer.nudge(facts.instance, "turn"));
        }
      };
      const capped = yield* capDoor(record);
      const poolLimits = yield* limitsDoor(timing, capped.caps);
      // A request after a quiet spell: stale shares are worked out again, without holding it up.
      const arrived = (instance: string) => {
        if (balancer !== undefined) {
          runFork(balancer.request(instance));
        }
      };

      /** A front door on `listen`, or undefined when it cannot listen there (logged). */
      const open = (listen: string) =>
        Effect.callback<Door | undefined>((resume) => {
          const { host, port } = splitListen(listen);
          const failed = (error: unknown) => {
            runFork(
              Effect.logError(
                `the front door could not listen on ${listen}`,
                error
              )
            );
            resume(Effect.succeed(undefined));
          };
          if (!Number.isInteger(port) || port < 0 || port > 65_535) {
            failed(new RangeError(`${port} is not a port`));
            return;
          }
          const sockets = new Set<Duplex>();
          const next = createServer(
            {
              connectionsCheckingInterval: limits.checkEveryMs,
              headersTimeout: limits.headersMs,
              requestTimeout: limits.requestMs,
            },
            (req, res) => {
              // The gateway's own segment is answered here, before anything is relayed.
              if (isReservedRoute(req.url)) {
                const live =
                  target instanceof DestinationNotAllowed ? undefined : target;
                poolLimits.answer(req, res, live);
                return;
              }
              if (!isModelRoute(req.url)) {
                res.writeHead(404, { "content-type": "application/json" });
                res.end(NOT_A_MODEL_ROUTE);
                return;
              }
              if (
                target === undefined ||
                target instanceof DestinationNotAllowed
              ) {
                refuse(res, target);
                return;
              }
              const framing = framingOf(req);
              if ("refused" in framing) {
                res.writeHead(framing.status, {
                  connection: "close",
                  "content-type": "application/json",
                });
                res.end(
                  JSON.stringify({ error: `front door: ${framing.refused}` })
                );
                return;
              }
              const live = target;
              capped.relay(req, res, (done, body) => {
                arrived(live.instance);
                relayHttp(req, res, live, framing, done, body);
              });
            }
          );
          // A CONNECT asks for a tunnel to another host: never relayed.
          next.on("connect", (_req, socket: Duplex) => {
            refuseSocket(socket, "404 Not Found", NOT_A_MODEL_ROUTE);
          });
          next.on("connection", (socket: Duplex) => {
            sockets.add(socket);
            socket.once("close", () => {
              sockets.delete(socket);
            });
          });
          next.on("upgrade", (req, socket, head) => {
            // No upgrade under the gateway's own segment, and none of it reaches the proxy.
            if (isReservedRoute(req.url) || !isModelRoute(req.url)) {
              refuseSocket(socket, "404 Not Found", NOT_A_MODEL_ROUTE);
              return;
            }
            if (!isWebSocketHandshake(req)) {
              refuseSocket(socket, "400 Bad Request", NOT_A_WEBSOCKET);
              return;
            }
            if (
              target === undefined ||
              target instanceof DestinationNotAllowed
            ) {
              refuseSocket(
                socket,
                "503 Service Unavailable",
                refusalBody(target)
              );
              return;
            }
            const live = target;
            capped.relay(req, socket, (done) => {
              arrived(live.instance);
              relayUpgrade(req, socket, head, live, done);
            });
          });
          next.maxConnections = limits.maxConnections;
          next.once("error", failed);
          try {
            next.listen(port, host, () => {
              next.off("error", failed);
              next.on("error", (error) => {
                runFork(
                  Effect.logError("the front door's listener failed", error)
                );
              });
              runFork(Effect.logInfo(`the front door listens on ${listen}`));
              resume(Effect.succeed({ listen, server: next, sockets }));
            });
          } catch (error) {
            next.off("error", failed);
            failed(error);
          }
        });

      // The first value is the current one, then every accepted change.
      const follow = (next: Current) =>
        Effect.gen(function* moveIfNeeded() {
          target = targetOf(next, allowed);
          capped.configure(next.caps);
          if (next.listen === (door?.listen ?? "")) {
            return;
          }
          const old = door;
          door = undefined;
          // The old one stops taking connections first, so the new one may take its port; what
          // is running on it finishes within its own limit, then is cut.
          if (old !== undefined) {
            runFork(drain(old, next.streamTotalMinutes * 60_000));
          }
          if (next.listen !== "") {
            door = yield* open(next.listen);
          }
        });

      yield* Effect.addFinalizer(() =>
        door === undefined ? Effect.void : drain(door, shutdownGraceMs)
      );
      yield* settings.changes.pipe(
        Stream.runForEach(follow),
        Effect.forkScoped
      );
    })
  );

export const frontDoorLayer = frontDoorWith(SHUTDOWN_GRACE_MS);
