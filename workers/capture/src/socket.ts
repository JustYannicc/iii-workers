// Bind under a unique name. libuv removes that name on close, so it cannot
// unlink a newer listener at the published path.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmod, link, lstat, readdir, rename, unlink } from "node:fs/promises";
import type { Server } from "node:http";
import { connect } from "node:net";
import path from "node:path";

import { Data, Schema } from "effect";

/** A umask that leaves a new file to its owner alone. */
const OWNER_ONLY = 0o177;
/** A timeout is inconclusive. Only connection refused proves a stale socket. */
const PROBE_MS = 2000;

/** Why the socket was not taken; `detail` names the path or what is wrong with it. */
export class SocketRefused extends Data.TaggedError("SocketRefused")<{
  readonly reason: "folder" | "in_use" | "not_a_socket" | "unknown";
  readonly detail: string;
}> {
  /** What a failed start prints: the reason and the path or variable it concerns. */
  override get message() {
    return `${this.reason}: ${this.detail}`;
  }
}

/** The file this process bound, by device and inode. */
export interface Bound {
  readonly dev: bigint;
  readonly ino: bigint;
}

/** Group or others may write it: the mode bits 0o020 and 0o002. */
const writableByOthers = (mode: number) =>
  Math.floor(mode / 0o20) % 2 === 1 || Math.floor(mode / 0o2) % 2 === 1;

/** The socket's folder must be a folder owned by this user that nobody else may write. */
const checkFolder = async (socket: string) => {
  const folder = path.dirname(socket);
  const info = await lstat(folder).catch(() => null);
  if (info === null || !info.isDirectory()) {
    return new SocketRefused({
      detail: `${folder} is not a folder`,
      reason: "folder",
    });
  }
  const me = process.geteuid?.();
  if (info.uid !== me) {
    return new SocketRefused({
      detail: `${folder} is not owned by this worker's user`,
      reason: "folder",
    });
  }
  return writableByOthers(info.mode)
    ? new SocketRefused({
        detail: `${folder} may be written by its group or by others`,
        reason: "folder",
      })
    : undefined;
};

const refusedConnection = Schema.is(
  Schema.Struct({ code: Schema.Literal("ECONNREFUSED") })
);
const exists = Schema.is(Schema.Struct({ code: Schema.Literal("EEXIST") }));
const missing = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }));

/** Whether something answers on the socket at `socket`. */
const answers = async (
  socket: string
): Promise<"live" | "stale" | "unknown"> => {
  const probe = connect({ path: socket });
  try {
    await once(probe, "connect", { signal: AbortSignal.timeout(PROBE_MS) });
    return "live";
  } catch (error) {
    return refusedConnection(error) ? "stale" : "unknown";
  } finally {
    probe.destroy();
  }
};

const sameFile = (a: Bound, b: Bound) => a.dev === b.dev && a.ino === b.ino;
const inUse = (detail: string) =>
  new SocketRefused({ detail, reason: "in_use" });
const temporaryName = /^\.cap-(?:t[\da-f]{12}|g[\da-f]{1,16})$/iu;

// link creates a name only if it is free. Never overwrite a file that appeared
// while the worker was binding or probing the old socket.
const claim = async (temporary: string, target: string, socket: string) => {
  try {
    await link(temporary, target);
  } catch (error) {
    if (exists(error)) {
      throw inUse(socket);
    }
    throw error;
  }
};

const existing = async (socket: string) => {
  try {
    return await lstat(socket, { bigint: true });
  } catch (error) {
    if (!missing(error)) {
      throw error;
    }
    return null;
  }
};

const publish = async (temporary: string, socket: string) => {
  const old = await existing(socket);
  if (old === null) {
    await claim(temporary, socket, socket);
    await unlink(temporary);
    return;
  }
  if (!old.isSocket()) {
    throw new SocketRefused({ detail: socket, reason: "not_a_socket" });
  }
  const state = await answers(socket);
  if (state === "live") {
    throw inUse(socket);
  }
  if (state !== "stale" || old.uid !== BigInt(process.geteuid?.() ?? -1)) {
    throw new SocketRefused({ detail: socket, reason: "unknown" });
  }
  // Two starts can both see the same stale inode. A hard link to our live
  // listener claims that inode for replacement. Recheck it under the claim.
  const guard = path.join(
    path.dirname(socket),
    `.cap-g${old.ino.toString(16)}`
  );
  await claim(temporary, guard, socket);
  try {
    const current = await lstat(socket, { bigint: true });
    if (!sameFile(current, old)) {
      throw inUse(socket);
    }
    await rename(temporary, socket);
  } finally {
    await unlink(guard);
  }
};

/**
 * Remove the temporary sockets in `folder` a start that stopped between listen and rename left:
 * this user's, named as bindSocket names them, with nothing answering on them. One that answers
 * is another start in progress and stays. Answers the names removed.
 */
export const clearLeftovers = async (folder: string) => {
  const entries = await readdir(folder);
  const names = entries.filter((name) => temporaryName.test(name));
  const me = process.geteuid?.();
  const outcomes = await Promise.allSettled(
    names.map(async (name) => {
      const at = path.join(folder, name);
      const info = await lstat(at, { bigint: true });
      const ours = info.isSocket() && info.uid === BigInt(me ?? -1);
      if (!ours || (await answers(at)) !== "stale") {
        return false;
      }
      return await releaseSocket(at, info);
    })
  );
  return names.filter(
    (_, index) =>
      outcomes[index]?.status === "fulfilled" && outcomes[index].value
  );
};

/** Bind `server` at `socket` with `mode`, or say why not. */
export const bindSocket = async (
  server: Server,
  socket: string,
  mode: number
): Promise<Bound | SocketRefused> => {
  const refused = await checkFolder(socket);
  if (refused !== undefined) {
    return refused;
  }
  if (temporaryName.test(path.basename(socket))) {
    return new SocketRefused({ detail: socket, reason: "unknown" });
  }
  await clearLeftovers(path.dirname(socket));
  // Short, beside the path: a socket's whole path has to fit in about 100 bytes.
  const temporary = path.join(
    path.dirname(socket),
    `.cap-t${randomBytes(6).toString("hex")}`
  );
  // The socket file is made while listen() runs, with the umask's mode: none but the owner's.
  const umask = process.umask(OWNER_ONLY);
  try {
    server.listen(temporary);
  } finally {
    process.umask(umask);
  }
  await once(server, "listening");
  try {
    await chmod(temporary, mode);
    const { dev, ino } = await lstat(temporary, { bigint: true });
    await publish(temporary, socket);
    return { dev, ino };
  } catch (error) {
    server.close();
    server.closeAllConnections();
    throw error;
  }
};

/**
 * Remove the socket at `socket` if it is still the file this process bound. Called while the
 * server still listens: until the unlink, a start probing the path finds it live and refuses;
 * after it, a start finds nothing there and binds, and the server's close then unlinks only the
 * temporary name, which is long gone.
 */
export const releaseSocket = async (socket: string, bound: Bound) => {
  const now = await existing(socket);
  if (now === null || !sameFile(now, bound)) {
    return false;
  }
  await unlink(socket);
  return true;
};
