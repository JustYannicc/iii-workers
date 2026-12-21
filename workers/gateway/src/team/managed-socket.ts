import { lstatSync } from "node:fs";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import pathsNode from "node:path";

import { Deferred, Effect } from "effect";
import { handoverRoute } from "managed-contract/routes";

import { DOOR_LIMITS } from "../model-routes.ts";
import { managedConfig } from "./config.ts";
import { TeamUnavailable, notFound } from "./runtime.ts";
import type { Opener } from "./runtime.ts";
import { teamDoor } from "./transport.ts";
import type { DoorOptions } from "./transport.ts";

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

export const validSocketPath = (path: string) =>
  pathsNode.isAbsolute(path) &&
  pathsNode.normalize(path) === path &&
  !path.endsWith("/") &&
  !path.includes("\0") &&
  Buffer.byteLength(path) <= (process.platform === "linux" ? 107 : 103);

// Listens on a Unix socket this process creates. An existing path is never
// replaced: a stale socket or anything else there refuses startup. The
// socket is bound under umask 0117 (owner and group read and write only).
// Closing the listener removes the path it bound; the directory must be one
// only this worker can write, so nothing else can have replaced it.
const listen =
  (path: string, accept: AcceptPeer): Opener =>
  (options) =>
    Effect.gen(function* openSocket() {
      const free = yield* Effect.try({
        try: () =>
          validSocketPath(path) &&
          lstatSync(path, { throwIfNoEntry: false }) === undefined,
        catch: () => new TeamUnavailable(),
      });
      if (!free) {
        return yield* Effect.fail(new TeamUnavailable());
      }
      const connections = new Set<Socket>();
      // Node's request count omits upgrades. Check the same socket in
      // both handlers before either can start work.
      const used = new WeakSet<Socket>();
      const door = teamDoor(
        {
          ...options,
          access: closedControl,
          console: closedControl,
        },
        (req) => {
          if (req.httpVersion !== "1.1" || used.has(req.socket)) {
            return false;
          }
          used.add(req.socket);
          return true;
        }
      );
      door.server.maxRequestsPerSocket = 1;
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
        // The process-wide mask is set only for the synchronous bind. A
        // thread-pool mkdir or open in that window could lose owner execute.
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

// Keep the socket reserved by configuration identical to the one we bind.
export const socketDoor = (path: string, accept: AcceptPeer) => ({
  read: (env: NodeJS.ProcessEnv) =>
    managedConfig({ ...env, POOLS_SOCKET: path }),
  open: listen(path, accept),
});
