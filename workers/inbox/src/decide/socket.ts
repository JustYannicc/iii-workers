// The Unix socket the page listens on, for the server that ends HTTPS. Nobody but this worker's user and
// root can open or replace it, so no other program can answer under the page's name; the passkeys lie in
// the same folder.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import type { Stats } from "node:fs";
import type { Server } from "node:http";
import path from "node:path";

import { Effect } from "effect";

import { PageFailed } from "./place.ts";

const OWNER_ONLY = 0o700;
/** The parts of a mode: what the group and everyone else may do, and whether they may write. */
const OTHERS = 0o077;
const OTHERS_WRITE = 0o022;
const STICKY = 0o1000;
/** The longest path every system takes for a socket; one that is too long is cut without a word. */
const LONGEST = 103;

const has = (mode: number, bits: number) =>
  // oxlint-disable-next-line no-bitwise -- a file's mode is a set of bits.
  (mode & bits) !== 0;

/** How many links a path may lead through, as Linux has it. */
const MOST_LINKS = 40;

/** One line of uid_map: the first number here, the first outside, and how many. */
const UID_LINE = /^\s*(?<first>\d+)\s+\d+\s+(?<count>\d+)\s*$/u;

/**
 * Whether a user has a number in this process's user namespace. A service manager can start the worker in
 * one that knows no user but the worker's own: root's files then show the same number there as those of
 * any other user it does not know.
 */
export const knownIn = (uidMap: string) => {
  const ranges = uidMap.split("\n").flatMap((line) => {
    const found = UID_LINE.exec(line)?.groups;
    return found === undefined
      ? []
      : [{ count: Number(found.count), first: Number(found.first) }];
  });
  return (uid: number) =>
    ranges.some(({ count, first }) => uid >= first && uid < first + count);
};

/** Without a map to read, as on macOS, every number is its user's own. */
const knownHere = () => {
  try {
    return knownIn(readFileSync("/proc/self/uid_map", "utf-8"));
  } catch {
    return () => true;
  }
};

/**
 * Whether only this user and root can change where the path leads: every folder on the way, and
 * every link, is theirs, and nobody else may move what lies in those folders.
 *
 * Where root has no number, an owner without one is taken for root only from "/" down to the first folder
 * of this user's own, and not for what lies in a folder others may write in. That those folders are root's
 * can only be seen from outside the namespace. A link below them that leads back to "/" is refused there:
 * whoever looks from outside stops at this user's own folder, and would not see where it leads.
 */
export const isKept = (
  folder: string,
  isKnown: (uid: number) => boolean = knownHere(),
  look: (
    at: string
  ) => Pick<Stats, "isSymbolicLink" | "mode" | "uid"> = lstatSync
) => {
  const own = process.getuid?.();
  if (own === undefined || !isKnown(own)) {
    return false;
  }
  const names = folder.split(path.sep);
  let at: string = path.sep;
  let links = 0;
  let isAboveOwn = true;
  const isTrusted = (uid: number) =>
    uid === own || (isKnown(0) ? uid === 0 : isAboveOwn && !isKnown(uid));
  for (;;) {
    const { mode, uid } = look(at);
    const isShared = has(mode, OTHERS_WRITE);
    if (!isTrusted(uid) || (isShared && !has(mode, STICKY))) {
      return false;
    }
    isAboveOwn &&= uid !== own;
    let next = names.shift();
    while (next === "" || next === ".") {
      next = names.shift();
    }
    if (next === undefined) {
      return true;
    }
    // Nothing up to here is a link, so ".." is the folder this one lies in.
    const to = path.join(at, next);
    const found = look(to);
    if (isShared && !isKnown(found.uid)) {
      return false;
    }
    if (!found.isSymbolicLink()) {
      at = to;
      continue;
    }
    links += 1;
    if (links > MOST_LINKS || !isTrusted(found.uid)) {
      return false;
    }
    const target = readlinkSync(to);
    names.unshift(...target.split(path.sep));
    if (path.isAbsolute(target)) {
      at = path.sep;
    }
  }
};

/**
 * Makes the folder when it is missing. True when it is this user's, closed to everyone else, and
 * nobody else can swap it, a folder above it or a link on the way.
 */
export const isPrivate = (folder: string) => {
  mkdirSync(folder, { mode: OWNER_ONLY, recursive: true });
  const found = lstatSync(folder);
  return (
    found.isDirectory() &&
    found.uid === process.getuid?.() &&
    !has(found.mode, OTHERS) &&
    isKept(path.dirname(folder))
  );
};

/** The socket at this path; undefined when nothing is there. Fails when something else is. */
const socketAt = (socket: string) => {
  const found = lstatSync(socket, { throwIfNoEntry: false });
  if (found !== undefined && !found.isSocket()) {
    throw new Error("not a socket");
  }
  return found;
};

const failed = (reason: PageFailed["reason"], detail: string) =>
  new PageFailed({ detail, reason });

/**
 * Listens under a name of its own and then takes the path by a rename. When it stops, Node removes
 * the name it bound, whoever listens there by then, so that must not be the path itself. Returns
 * which file the socket is.
 */
const open = async (server: Server, socket: string) => {
  const bound = path.join(
    path.dirname(socket),
    `.${randomBytes(4).toString("hex")}`
  );
  server.listen(bound);
  await once(server, "listening");
  try {
    const { ino } = lstatSync(bound);
    renameSync(bound, socket);
    return ino;
  } catch (error) {
    server.close();
    throw error;
  }
};

export const listen = (server: Server, socket: string) =>
  Effect.acquireRelease(
    Effect.gen(function* openSocket() {
      if (Buffer.byteLength(socket) > LONGEST) {
        return yield* failed(
          "misconfigured",
          `INBOX_DECIDE_SOCKET is longer than the ${LONGEST} bytes a socket's path may have`
        );
      }
      const isClosed = yield* Effect.try({
        catch: () => failed("bind", "the folder of INBOX_DECIDE_SOCKET"),
        try: () => isPrivate(path.dirname(socket)),
      });
      if (!isClosed) {
        return yield* failed(
          "misconfigured",
          "INBOX_DECIDE_SOCKET must be in a folder of this worker's user that nobody else can enter or replace"
        );
      }
      yield* Effect.try({
        catch: () =>
          failed(
            "misconfigured",
            "INBOX_DECIDE_SOCKET names something that is not a socket"
          ),
        try: () => socketAt(socket),
      });
      return yield* Effect.tryPromise({
        catch: () => failed("bind", "INBOX_DECIDE_SOCKET"),
        try: async () => await open(server, socket),
      });
    }),
    (ino) =>
      Effect.sync(() => {
        // Another instance may listen there by now: only this one's own socket goes. Asked while
        // it is open, since its number is free for another file once it is closed.
        if (lstatSync(socket, { throwIfNoEntry: false })?.ino === ino) {
          unlinkSync(socket);
        }
        server.close();
        server.closeAllConnections();
      })
  );
