import { once } from "node:events";
import { lstatSync, unlinkSync } from "node:fs";
import type { Server } from "node:http";
import { connect } from "node:net";
import paths from "node:path";
import type { Duplex } from "node:stream";

import { Effect, Schema } from "effect";

const splitListen = (listen: string) => {
  const at = listen.lastIndexOf(":");
  return {
    host: listen.slice(0, at).replaceAll(/^\[|\]$/gu, ""),
    port: Number(listen.slice(at + 1)),
  };
};

/** A listening front door and every socket it has open, upgraded ones included. */
export interface Door {
  readonly listen: string;
  readonly server: Server;
  readonly sockets: Set<Duplex>;
}

/**
 * Stop taking connections at once (the port is free again), let open ones finish for up to
 * `graceMs`, then cut what is left. Completes when every connection is gone.
 */
export const drain = (door: Door, graceMs: number) =>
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

export const bind = async (
  server: Server,
  path: string,
  kind: "tcp" | "unix"
) => {
  if (kind === "tcp") {
    server.listen(splitListen(path));
    return;
  }
  await preparePath(path);
  // Node binds a pipe synchronously. Keep it private until chmod, even with
  // a permissive service umask. No asynchronous work runs under this mask.
  const previous = process.umask(0o777);
  try {
    server.listen({ path });
  } finally {
    process.umask(previous);
  }
};
