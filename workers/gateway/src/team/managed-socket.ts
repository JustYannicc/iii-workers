import { lstatSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import pathsNode from "node:path";

import { Deferred, Effect } from "effect";

import { DOOR_LIMITS } from "../model-routes.ts";
import type { ManagedStartupReporter } from "./config-error.ts";
import { managedConfig } from "./config.ts";
import { TeamUnavailable } from "./runtime.ts";
import type { Opener } from "./runtime.ts";
import { teamDoor } from "./transport.ts";

// Decides whether a connected peer may send anything. It runs on a paused
// socket before any byte is read; false, an error or no answer closes it.
export type AcceptPeer = (socket: Socket) => Promise<boolean>;

type StatusRoute = (
  writer: Parameters<Opener>[1],
  request: IncomingMessage,
  response: ServerResponse
) => Promise<void>;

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
  (
    path: string,
    accept: AcceptPeer,
    reportRefusal?: ManagedStartupReporter,
    status?: StatusRoute
  ): Opener =>
  (options, writer) =>
    Effect.gen(function* openSocket() {
      const free = yield* Effect.try({
        try: () =>
          validSocketPath(path) &&
          lstatSync(path, { throwIfNoEntry: false }) === undefined,
        catch: () => {
          reportRefusal?.(77);
          return new TeamUnavailable();
        },
      });
      if (!free) {
        reportRefusal?.(77);
        return yield* Effect.fail(new TeamUnavailable());
      }
      const connections = new Set<Socket>();
      // Node's request count omits upgrades. Check the same socket in
      // both handlers before either can start work.
      const used = new WeakSet<Socket>();
      const door = teamDoor(options, {
        // Host does not select a destination here. Let admission see a
        // hostless message before Node can answer it on its own.
        requireHostHeader: false,
        ...(status && {
          status: async (req, res) => {
            await status(writer, req, res);
          },
        }),
        admit: (req) => {
          if (req.httpVersion !== "1.1" || used.has(req.socket)) {
            return false;
          }
          used.add(req.socket);
          return true;
        },
      });
      let listening = false;
      // Unsupported expectations also bypass the request handler.
      door.server.on("checkExpectation", (req) => {
        req.socket.destroy();
      });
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
          if (!listening) {
            reportRefusal?.(77);
          }
          Deferred.doneUnsafe(broken, Effect.fail(new TeamUnavailable()));
          resume(Effect.fail(new TeamUnavailable()));
        });
        // The process-wide mask is set only for the synchronous bind. A
        // thread-pool mkdir or open in that window could lose owner execute.
        const previous = process.umask(0o117);
        try {
          try {
            front.listen({ path, exclusive: true }, () => {
              listening = true;
              resume(Effect.undefined);
            });
          } catch {
            if (!listening) {
              reportRefusal?.(77);
            }
            resume(Effect.fail(new TeamUnavailable()));
          }
        } finally {
          process.umask(previous);
        }
      });
      return Deferred.await(broken);
    });

// Keep the socket reserved by configuration identical to the one we bind.
export const socketDoor = (
  path: string,
  accept: AcceptPeer,
  reportRefusal?: ManagedStartupReporter,
  status?: StatusRoute
) => ({
  read: (env: NodeJS.ProcessEnv) =>
    managedConfig({ ...env, POOLS_SOCKET: path }, reportRefusal),
  open: listen(path, accept, reportRefusal, status),
  ...(reportRefusal !== undefined && { reportRefusal }),
});
