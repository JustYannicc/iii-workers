// The Unix socket the page listens on, for the server that ends HTTPS. Nobody but this worker's user and
// root can open or replace it, so no other program can answer under the page's name; the passkeys lie in
// the same folder.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  lstatSync,
  mkdirSync,
  readlinkSync,
  renameSync,
  unlinkSync,
} from "node:fs";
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

/**
 * Whether only this user and root can change where the path leads: every folder on the way, and
 * every link, is theirs, and nobody else may move what lies in those folders.
 */
const isKept = (folder: string) => {
  const names = folder.split(path.sep);
  let at: string = path.sep;
  let links = 0;
  for (;;) {
    const { mode, uid } = lstatSync(at);
    if (
      (uid !== 0 && uid !== process.getuid?.()) ||
      (has(mode, OTHERS_WRITE) && !has(mode, STICKY))
    ) {
      return false;
    }
    let next = names.shift();
    while (next === "" || next === ".") {
      next = names.shift();
    }
    if (next === undefined) {
      return true;
    }
    // Nothing up to here is a link, so ".." is the folder this one lies in.
    const to = path.join(at, next);
    const found = lstatSync(to);
    if (!found.isSymbolicLink()) {
      at = to;
      continue;
    }
    links += 1;
    if (
      links > MOST_LINKS ||
      (found.uid !== 0 && found.uid !== process.getuid?.())
    ) {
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
