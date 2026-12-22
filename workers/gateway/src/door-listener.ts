import { once } from "node:events";
import { chmodSync, lstatSync, realpathSync, unlinkSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";
import paths from "node:path";
import type { Duplex } from "node:stream";

import { Effect, Schema } from "effect";

import { NOT_A_MODEL_ROUTE, refuseSocket } from "./model-routes.ts";
import type { DoorLimits } from "./model-routes.ts";
import { personalDrain } from "./personal-drain.ts";

/** A listening front door and every socket it has open, upgraded ones included. */
interface Door {
  readonly stop: ReturnType<typeof personalDrain>;
  readonly sockets: Set<Duplex>;
}

// Only retire a socket that refused a connection and is still the same file.
// The parent directory must be controlled by the operator.
const preparePath = async (path: string) => {
  if (
    !paths.isAbsolute(path) ||
    path.includes("\0") ||
    Buffer.byteLength(path) > (process.platform === "linux" ? 107 : 103)
  ) {
    throw new Error("Invalid Unix socket path");
  }
  const old = lstatSync(path, { throwIfNoEntry: false });
  if (old === undefined) {
    return;
  }
  if (!old.isSocket()) {
    throw new Error("The Unix socket path is not a socket");
  }
  const probe = connect({ path });
  try {
    await once(probe, "connect", { signal: AbortSignal.timeout(1000) });
    throw new Error("The Unix socket path is in use");
  } catch (error) {
    if (
      !Schema.is(Schema.Struct({ code: Schema.Literal("ECONNREFUSED") }))(error)
    ) {
      throw error;
    }
  } finally {
    probe.destroy();
  }
  const now = lstatSync(path);
  if (!now.isSocket() || old.dev !== now.dev || old.ino !== now.ino) {
    throw new Error("The Unix socket path is in use");
  }
  unlinkSync(path);
};

export const bindUnix = async (server: Server, path: string) => {
  await preparePath(path);
  // Node binds the pipe synchronously. The mask is process-wide, so even
  // concurrent file creation must retain owner access until we restore it.
  const previous = process.umask(0o177);
  try {
    server.listen({ path });
  } finally {
    process.umask(previous);
  }
};

const socketPath = (value: string) => {
  const absolute = paths.resolve(value);
  try {
    return paths.join(
      realpathSync(paths.dirname(absolute)),
      paths.basename(absolute)
    );
  } catch {
    return absolute;
  }
};

const conflictsWithManagedSocket = (listen: string) => {
  const managed = process.env.GATEWAY_MANAGED_SOCKET;
  return (
    managed !== undefined &&
    managed !== "" &&
    socketPath(listen) === socketPath(managed)
  );
};

/** A personal Unix listener, scoped beside the TCP listener, with the same request handlers. */
export const listenUnix = (
  listen: string,
  limits: DoorLimits,
  shutdownGraceMs: number,
  attach: (server: Server) => void
) => {
  if (listen === "") {
    return Effect.void;
  }
  return Effect.acquireRelease(
    Effect.gen(function* openUnix() {
      const runFork = Effect.runForkWith(yield* Effect.context());
      return yield* Effect.callback<Door | undefined>((resume) => {
        if (!paths.isAbsolute(listen) || conflictsWithManagedSocket(listen)) {
          runFork(
            Effect.logError(
              "the personal front door could not listen on the configured Unix socket"
            )
          );
          resume(Effect.succeed(undefined));
          return;
        }

        const sockets = new Set<Duplex>();
        const next = createServer({
          connectionsCheckingInterval: limits.checkEveryMs,
          headersTimeout: limits.headersMs,
          requestTimeout: limits.requestMs,
        });
        let settled = false;
        const stop = personalDrain(next);
        attach(next);
        next.on("connect", (_req, socket: Duplex) => {
          refuseSocket(socket, "404 Not Found", NOT_A_MODEL_ROUTE);
        });
        next.on("connection", (socket: Duplex) => {
          sockets.add(socket);
          socket.once("close", () => {
            sockets.delete(socket);
          });
        });
        next.maxConnections = limits.maxConnections;

        const opened = { stop, sockets };
        const failed = (error: Error) => {
          if (settled) {
            return;
          }
          settled = true;
          next.off("listening", ready);
          next.off("error", failed);
          runFork(
            Effect.logError(
              "the personal front door could not listen on the configured Unix socket",
              error
            )
          );
          if (next.listening) {
            next.close();
          }
          resume(Effect.succeed(undefined));
        };
        const ready = () => {
          try {
            chmodSync(listen, 0o660);
          } catch (error) {
            failed(
              error instanceof Error
                ? error
                : new Error("Socket mode change failed")
            );
            return;
          }
          settled = true;
          next.off("error", failed);
          next.on("error", (error) => {
            runFork(
              Effect.logError(
                "the personal front door's Unix listener failed",
                error
              )
            );
          });
          runFork(
            Effect.logInfo("the personal front door listens on a Unix socket")
          );
          resume(Effect.succeed(opened));
        };
        next.once("listening", ready);
        next.once("error", failed);
        bindUnix(next, listen).catch(failed);
      });
    }),
    (door) =>
      door === undefined
        ? Effect.void
        : Effect.promise(async () => {
            await door.stop(door.sockets, shutdownGraceMs);
          })
  ).pipe(Effect.asVoid);
};
