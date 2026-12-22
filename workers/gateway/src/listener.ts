import { createServer } from "node:http";
import type { Server } from "node:http";
import type { Duplex } from "node:stream";

import { Effect, Stream } from "effect";

import { NOT_A_MODEL_ROUTE, refuseSocket } from "./model-routes.ts";
import type { DoorLimits } from "./model-routes.ts";
import { settings } from "./settings.ts";

type Current = typeof settings.schema.Type;

const splitListen = (listen: string) => {
  const at = listen.lastIndexOf(":");
  return {
    host: listen.slice(0, at).replaceAll(/^\[|\]$/gu, ""),
    port: Number(listen.slice(at + 1)),
  };
};

type Stop = (sockets: ReadonlySet<Duplex>, graceMs: number) => Promise<void>;
type Attach = (server: Server, onStop: (stop: Stop) => void) => void;

/** A listening front door and every socket it has open, upgraded ones included. */
interface Door {
  readonly stop: Stop | undefined;
  readonly listen: string;
  readonly server: Server;
  readonly sockets: Set<Duplex>;
}

/** How long open connections get at shutdown before they are cut. */
export const SHUTDOWN_GRACE_MS = 5000;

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

export const listenForChanges = (
  limits: DoorLimits,
  shutdownGraceMs: number,
  configure: (next: Current) => void,
  attach: Attach,
  connectRefusal = NOT_A_MODEL_ROUTE
) =>
  Effect.gen(function* listener() {
    const runFork = Effect.runForkWith(yield* Effect.context());
    let door: Door | undefined;
    // A moved listener may still have streams when the process stops.
    const managed = new Set<Door>();
    /** A front door on `listen`, or undefined when it cannot listen there (logged). */
    const open = (listen: string) =>
      Effect.callback<Door | undefined>((resume) => {
        const { host, port } = splitListen(listen);
        const failed = (error: Error) => {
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
        const next = createServer({
          connectionsCheckingInterval: limits.checkEveryMs,
          headersTimeout: limits.headersMs,
          requestTimeout: limits.requestMs,
        });
        let stop: Stop | undefined;
        attach(next, (handler) => {
          stop = handler;
        });
        const opened = { listen, server: next, sockets, stop };
        // A CONNECT asks for a tunnel to another host: never relayed.
        next.on("connect", (_req, socket: Duplex) => {
          refuseSocket(socket, "404 Not Found", connectRefusal);
        });
        next.on("connection", (socket: Duplex) => {
          sockets.add(socket);
          socket.once("close", () => {
            sockets.delete(socket);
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
            if (stop) {
              managed.add(opened);
              next.once("close", () => {
                managed.delete(opened);
              });
            }
            resume(Effect.succeed(opened));
          });
        } catch (error) {
          next.off("error", failed);
          failed(error instanceof Error ? error : new Error("Listen failed"));
          return;
        }
        // Scope closure can interrupt a managed bind before it yields a door.
        return stop
          ? Effect.sync(() => {
              next.close();
            })
          : undefined;
      });

    // The first value is the current one, then every accepted change.
    const follow = (next: Current) =>
      Effect.gen(function* moveIfNeeded() {
        configure(next);
        if (next.listen === (door?.listen ?? "")) {
          return;
        }
        const old = door;
        door = undefined;
        // The old one stops taking connections first, so the new one may take its port; what
        // is running on it finishes within its own limit, then is cut.
        if (old !== undefined) {
          const grace = next.streamTotalMinutes * 60_000;
          const { stop } = old;
          if (stop) {
            const done = stop(old.sockets, grace);
            runFork(
              Effect.promise(async () => {
                await done;
              })
            );
          } else {
            runFork(drain(old, grace));
          }
        }
        if (next.listen !== "") {
          door = yield* open(next.listen);
        }
      });

    yield* Effect.addFinalizer(() => {
      if (door && !door.stop) {
        return drain(door, shutdownGraceMs);
      }
      return Effect.promise(async () => {
        await Promise.all(
          Array.from(managed, async (item) => {
            await item.stop?.(item.sockets, shutdownGraceMs);
          })
        );
      });
    });
    yield* settings.changes.pipe(Stream.runForEach(follow), Effect.forkScoped);
  });
