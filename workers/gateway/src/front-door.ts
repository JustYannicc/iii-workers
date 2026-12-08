// The front door: a listener of the worker's own that relays model traffic to the first
// instance, byte for byte, and records each turn as a call of gateway::turn. It listens while
// the worker runs, moves when the listen setting changes, and needs no key of its own: each
// caller's key passes through to the proxy, which checks it.
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { Effect, Layer, Stream } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { relayHttp, relayUpgrade } from "./relay.ts";
import type { Target } from "./relay.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings, Instance } from "./settings.ts";
import { turn } from "./turn-contract.ts";
import type { TurnFacts } from "./turn-contract.ts";

type Current = typeof settings.schema.Type;

/** Where the first instance takes traffic, and the limits, from the current settings. */
const targetOf = (current: Current): Target | undefined => {
  const instance: Instance | undefined = current.instances[0];
  if (instance === undefined) {
    return undefined;
  }
  return {
    connectMs: current.connectSeconds * 1000,
    idleMs: current.streamIdleSeconds * 1000,
    instance: instance.name,
    totalMs: current.streamTotalMinutes * 60_000,
    url: new URL(instance.trafficUrl ?? instance.url),
  };
};

const noInstance = (res: ServerResponse) => {
  res.writeHead(503, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "front door: no instance is configured" }));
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

export const frontDoorLayer = Layer.effectDiscard(
  Effect.gen(function* frontDoor() {
    const context = yield* Effect.context<IIIWorker | CurrentSettings>();
    const runFork = Effect.runForkWith(context);
    let current = yield* settings.get;
    let door: Door | undefined;

    // A turn's record must never hold up or break the relay: it is sent after the answer, and a
    // failure to record is logged, not passed on.
    const record = (facts: TurnFacts) => {
      runFork(
        call(turn, facts).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("a turn was not recorded", cause)
          )
        )
      );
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
          const target = targetOf(current);
          if (target === undefined) {
            noInstance(res);
            return;
          }
          relayHttp(req, res, target, record);
        });
        next.on("connection", (socket: Duplex) => {
          sockets.add(socket);
          socket.once("close", () => {
            sockets.delete(socket);
          });
        });
        next.on("upgrade", (req, socket, head) => {
          const target = targetOf(current);
          if (target === undefined) {
            socket.destroy();
            return;
          }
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
        current = next;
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
      door === undefined ? Effect.void : drain(door, SHUTDOWN_GRACE_MS)
    );
    yield* settings.changes.pipe(Stream.runForEach(follow), Effect.forkScoped);
  })
);
