import { lstatSync } from "node:fs";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import pathsNode from "node:path";

import { Deferred, Effect } from "effect";
import { handoverRoute } from "managed-contract/routes";

import { DOOR_LIMITS } from "../model-routes.ts";
import { managedConfig } from "./config.ts";
import {
  managedLayer,
  statusHolder,
  TeamUnavailable,
  notFound,
} from "./runtime.ts";
import type { ManagedReason, Opener, StatusHolder } from "./runtime.ts";
import { teamDoor } from "./transport.ts";
import type { DoorOptions } from "./transport.ts";

// Only workers/pools may import the gateway/managed entry point.
// A reserved path describes framing. It does not enable a control handler.
const closedControl: DoorOptions["access"] = async (req, res) => {
  const row = req.method === "POST" ? handoverRoute(req.url) : undefined;
  if (row) {
    const length = req.headers["content-length"];
    if (
      req.headers["sec-fetch-site"] !== undefined ||
      length === undefined ||
      req.headers["transfer-encoding"] !== undefined
    ) {
      res.writeHead(400);
      res.end();
      return;
    }
    if (Number(length) > row.maxBodyBytes) {
      res.writeHead(413);
      res.end();
      return;
    }
  }
  await notFound(req, res);
};

export { statusHolder } from "./runtime.ts";
export type { ManagedReason, StatusHolder } from "./runtime.ts";

// Decides whether a connected peer may send anything. It runs on a paused
// socket before any byte is read; false, an error or no answer closes it.
export type AcceptPeer = (socket: Socket) => Promise<boolean>;

const peerMs = 2000;

const admitted = async (accept: AcceptPeer, socket: Socket) => {
  const timeout = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => {
    timeout.resolve(false);
  }, peerMs);
  try {
    return await Promise.race([accept(socket), timeout.promise]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};

// Listens on a Unix socket this process creates. An existing path is never
// replaced: a stale socket or anything else there refuses startup. The
// socket is bound under umask 0117 (owner and group read and write only).
// Closing the listener removes the path it bound; the directory must be one
// only this worker can write, so nothing else can have replaced it.
export const socketDoor =
  (path: string, accept: AcceptPeer): Opener =>
  (options) =>
    Effect.gen(function* openSocket() {
      if (
        !pathsNode.isAbsolute(path) ||
        pathsNode.normalize(path) !== path ||
        path.endsWith("/") ||
        path.includes("\0") ||
        Buffer.byteLength(path) > (process.platform === "linux" ? 107 : 103) ||
        lstatSync(path, { throwIfNoEntry: false }) !== undefined
      ) {
        return yield* Effect.fail(new TeamUnavailable());
      }
      const connections = new Set<Socket>();
      const door = teamDoor({
        ...options,
        access: closedControl,
        console: closedControl,
      });
      door.server.maxRequestsPerSocket = 1;
      door.server.prependListener("request", (_req, res) => {
        res.setHeader("connection", "close");
      });
      const front = createServer({ pauseOnConnect: true }, (socket) => {
        connections.add(socket);
        socket.once("close", () => {
          connections.delete(socket);
        });
        socket.on("error", () => {
          socket.destroy();
        });
        const connect = async () => {
          if (
            !(await admitted(accept, socket)) ||
            socket.destroyed ||
            !front.listening
          ) {
            socket.destroy();
            return;
          }
          door.server.emit("connection", socket);
          socket.resume();
        };
        connect().catch(() => {
          socket.destroy();
        });
      });
      front.maxConnections = DOOR_LIMITS.maxConnections;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          front.close();
          for (const socket of connections) {
            socket.destroy();
          }
          door.close();
        })
      );
      const broken = yield* Deferred.make<never, TeamUnavailable>();
      yield* Effect.callback<undefined, TeamUnavailable>((resume) => {
        front.on("error", () => {
          Deferred.doneUnsafe(broken, Effect.fail(new TeamUnavailable()));
          resume(Effect.fail(new TeamUnavailable()));
        });
        const previous = process.umask(0o117);
        try {
          front.listen({ path, exclusive: true }, () => {
            resume(Effect.undefined);
          });
        } finally {
          process.umask(previous);
        }
      });
      return Deferred.await(broken);
    });

export interface ManagedStatus {
  readonly protocol: 1;
  readonly ready: boolean;
  readonly reason?: ManagedReason;
}

// Reads the team's state as the closed status the Gateway polls. A probe
// that fails or hangs answers not ready.
export const readStatus = async (
  status: StatusHolder
): Promise<ManagedStatus> => {
  const timeout = Promise.withResolvers<ManagedReason>();
  const timer = setTimeout(() => {
    timeout.resolve("starting");
  }, 1500);
  try {
    const reason = await Promise.race([status.probe(), timeout.promise]);
    if (status.draining) {
      return { protocol: 1, ready: false, reason: "draining" };
    }
    return reason === undefined
      ? { protocol: 1, ready: true }
      : { protocol: 1, ready: false, reason };
  } catch {
    return { protocol: 1, ready: false, reason: "starting" };
  } finally {
    clearTimeout(timer);
  }
};

// The managed team: the team runtime on a Unix socket, configured from the
// worker's own environment.
export const managedTeam = (
  accept: AcceptPeer,
  path = process.env.POOLS_SOCKET
) => {
  const status = statusHolder();
  return {
    status,
    layer: managedLayer(
      (env) => managedConfig({ ...env, POOLS_SOCKET: path }),
      (config) => socketDoor(config.socket, accept),
      status
    ),
  };
};

export type ManagedTeam = ReturnType<typeof managedTeam>;
