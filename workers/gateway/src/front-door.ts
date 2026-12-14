// The front door: a listener of the worker's own that relays model traffic to the first
// instance, byte for byte, and records each turn as a call of gateway::turn. It listens while
// the worker runs, moves when the listen setting changes, and needs no key of its own: each
// caller's key passes through to the proxy, which checks it.
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { Effect, Layer, Option, Stream } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { BalanceTriggers } from "./balance-triggers.ts";
import { DestinationNotAllowed } from "./destination-error.ts";
import { AllowedDestinations, checkTrafficOrigin } from "./destinations.ts";
import { isModelRoute, NOT_A_MODEL_ROUTE } from "./model-routes.ts";
import { relayHttp, relayUpgrade } from "./relay.ts";
import type { Target } from "./relay.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings, Instance } from "./settings.ts";
import { turn } from "./turn-contract.ts";
import type { TurnFacts } from "./turn-contract.ts";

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

/** The front door; `shutdownGraceMs` is how long open connections get when it stops. */
export const frontDoorWith = (shutdownGraceMs: number) =>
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
      const record = (facts: TurnFacts) => {
        runFork(
          call(turn, facts).pipe(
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
          const next = createServer((req, res) => {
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
            arrived(target.instance);
            relayHttp(req, res, target, record);
          });
          // A CONNECT asks for a tunnel to another host: never relayed.
          next.on("connect", (_req, socket: Duplex) => {
            socket.end(
              `HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(NOT_A_MODEL_ROUTE)}\r\n\r\n${NOT_A_MODEL_ROUTE}`
            );
          });
          next.on("connection", (socket: Duplex) => {
            sockets.add(socket);
            socket.once("close", () => {
              sockets.delete(socket);
            });
          });
          next.on("upgrade", (req, socket, head) => {
            if (!isModelRoute(req.url)) {
              socket.end(
                `HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(NOT_A_MODEL_ROUTE)}\r\n\r\n${NOT_A_MODEL_ROUTE}`
              );
              return;
            }
            if (
              target === undefined ||
              target instanceof DestinationNotAllowed
            ) {
              const body = refusalBody(target);
              socket.end(
                `HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
              );
              return;
            }
            arrived(target.instance);
            relayUpgrade(req, socket, head, target, record);
          });
          // No request or header timeout of Node's own: the relay's limits decide.
          next.requestTimeout = 0;
          next.headersTimeout = 0;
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
