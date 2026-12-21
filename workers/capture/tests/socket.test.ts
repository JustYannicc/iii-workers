// Where the listener listens: a Unix socket of the mode the machine names, else loopback TCP. The
// answers are the same bytes either way; only who can open it changes. A socket at the path is
// taken over only when nothing answers on it, and a listener that stops removes only its own.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Exit, Layer, Scope } from "effect";
import { afterAll, onTestFinished, test } from "vitest";

import { listen, makeListener } from "../src/listener.ts";
import type { Place } from "../src/place.ts";
import { clearLeftovers } from "../src/socket.ts";
import { refusalOf } from "./socket-refusal.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";
import { exchange } from "./wire-client.ts";
import { answered, get, json, refused } from "./wire-fixtures.ts";
import { LOGIN } from "./wire-harness.ts";

// Short: a socket's whole path has to fit in about 100 bytes.
const FOLDER = await mkdtemp(path.join(tmpdir(), "cs-"));
afterAll(async () => {
  await rm(FOLDER, { force: true, recursive: true });
});

/** A file mode's permission bits: everything below the file type. */
const permissions = (mode: number) => mode % 0o1000;

const socketAt = (name: string, mode = 0o600): Place => ({
  kind: "socket",
  login: LOGIN,
  mode,
  socket: path.join(FOLDER, name),
});

/** The listener bound at `place` over the store's stand-ins, closed with the test. */
const bound = async (place: Place) => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const scope = Effect.runSync(Scope.make());
  onTestFinished(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });
  // The stand-ins live as long as the scope, not just while the listener is bound.
  const live = await Effect.runPromise(
    Layer.buildWithScope(world.layer, scope)
  );
  const exit = await Effect.runPromise(
    Effect.exit(
      Effect.gen(function* bindListener() {
        const server = yield* makeListener(place.login);
        yield* listen(server, place);
        return server;
      }).pipe(Effect.provide(live), Scope.provide(scope))
    )
  );
  return { exit, scope };
};

test("on a socket: its mode is the one named, the login still counts, and it goes on close", async () => {
  const place = socketAt("devices.sock", 0o660);
  const first = await bound(place);
  assert.ok(Exit.isSuccess(first.exit));
  const socket = place.kind === "socket" ? place.socket : "";
  const info = await stat(socket);
  assert.ok(info.isSocket());
  assert.equal(permissions(info.mode), 0o660);
  // The same bytes as over TCP.
  assert.equal(
    await exchange(socket, get("/v1/recent")),
    answered(200, json([]))
  );
  assert.equal(await exchange(socket, get("/v1/recent", [])), refused(403));
  await Effect.runPromise(Scope.close(first.scope, Exit.void));
  await assert.rejects(stat(socket), { code: "ENOENT" });
});

test("on a socket: one nobody answers on, as a run that died leaves it, is replaced", async () => {
  const place = socketAt("stale.sock");
  const socket = place.kind === "socket" ? place.socket : "";
  // A socket file with nothing behind it: bound elsewhere, moved here, its server closed.
  const dead = createSocketServer();
  dead.listen(path.join(FOLDER, ".dead"));
  await once(dead, "listening");
  await rename(path.join(FOLDER, ".dead"), socket);
  dead.close();
  await once(dead, "close");
  const leftBehind = await stat(socket);
  assert.ok(leftBehind.isSocket());
  const next = await bound(place);
  assert.ok(Exit.isSuccess(next.exit));
  assert.equal(
    await exchange(socket, get("/v1/recent")),
    answered(200, json([]))
  );
});

test("on a socket: one a running listener holds is refused, not taken", async () => {
  const place = socketAt("held.sock");
  const socket = place.kind === "socket" ? place.socket : "";
  const first = await bound(place);
  assert.ok(Exit.isSuccess(first.exit));
  const before = await stat(socket);
  const second = await bound(place);
  assert.deepEqual(refusalOf(second.exit), {
    reason: "in_use",
    tag: "SocketRefused",
  });
  const after = await stat(socket);
  assert.equal(after.ino, before.ino);
  assert.equal(
    await exchange(socket, get("/v1/recent")),
    answered(200, json([]))
  );
});

test("on a socket: a listener that stops leaves a newer socket at the path alone", async () => {
  const place = socketAt("newer.sock");
  const socket = place.kind === "socket" ? place.socket : "";
  const old = await bound(place);
  assert.ok(Exit.isSuccess(old.exit));
  // Something newer took the path (its owner removed the old socket and bound its own).
  await rm(socket);
  const newer = createSocketServer((connection) => {
    connection.end("newer");
  });
  newer.listen(socket);
  await once(newer, "listening");
  onTestFinished(() => {
    newer.close();
  });
  const { ino: newerInode } = await stat(socket);
  await Effect.runPromise(Scope.close(old.scope, Exit.void));
  const left = await stat(socket);
  assert.ok(left.isSocket());
  assert.equal(left.ino, newerInode);
});

test("on a socket: a file that is not a socket at the path is left alone and the start fails", async () => {
  const place = socketAt("taken");
  const socket = place.kind === "socket" ? place.socket : "";
  await writeFile(socket, "not a socket");
  const { exit } = await bound(place);
  assert.deepEqual(refusalOf(exit), {
    reason: "not_a_socket",
    tag: "SocketRefused",
  });
  const kept = await stat(socket);
  assert.ok(kept.isFile());
});

test("on a socket: a folder its group or others may write is refused", async () => {
  const modes = [0o770, 0o707, 0o777];
  const refusals = await Promise.all(
    modes.map(async (mode) => {
      const folder = path.join(FOLDER, `f${mode.toString(8)}`);
      await mkdir(folder);
      await chmod(folder, mode);
      const { exit } = await bound({
        kind: "socket",
        login: LOGIN,
        mode: 0o600,
        socket: path.join(folder, "d.sock"),
      });
      return refusalOf(exit);
    })
  );
  assert.deepEqual(
    refusals,
    modes.map(() => ({ reason: "folder", tag: "SocketRefused" }))
  );
  const missing = await bound(socketAt("no-such-folder/d.sock"));
  assert.deepEqual(refusalOf(missing.exit), {
    reason: "folder",
    tag: "SocketRefused",
  });
});

test("on a socket: stopping removes the path while the server still listens, before it closes", async () => {
  const place = socketAt("order.sock");
  const socket = place.kind === "socket" ? place.socket : "";
  const started = await bound(place);
  assert.ok(Exit.isSuccess(started.exit));
  // When the server has closed, a start probing the path would find nothing answering and bind;
  // the path must already be gone by then, so this listener can no longer remove that one.
  let pathAtClose: boolean | undefined;
  const closed = once(started.exit.value, "close");
  started.exit.value.once("close", () => {
    pathAtClose = existsSync(socket);
  });
  await Effect.runPromise(Scope.close(started.scope, Exit.void));
  await closed;
  assert.equal(pathAtClose, false);
});

test("on a socket: stopping closes the server even when the path cannot be removed", async () => {
  const place = socketAt("locked.sock");
  const socket = place.kind === "socket" ? place.socket : "";
  const started = await bound(place);
  assert.ok(Exit.isSuccess(started.exit));
  // The folder loses its write bit, so the unlink fails; the server must still stop listening.
  // The folder is mkdtemp's, mode 0700, which is what it gets back.
  const folder = path.dirname(socket);
  await chmod(folder, 0o500);
  onTestFinished(async () => {
    await chmod(folder, 0o700);
  });
  const closed = once(started.exit.value, "close");
  await Effect.runPromise(Scope.close(started.scope, Exit.void));
  await closed;
  assert.equal(started.exit.value.listening, false);
});

test("on a socket: temporary sockets a stopped start left are removed, live ones and other names stay", async () => {
  const folder = await mkdtemp(path.join(FOLDER, "t-"));
  await chmod(folder, 0o700);
  const deadAt = async (name: string) => {
    const dead = createSocketServer();
    dead.listen(path.join(folder, ".binding"));
    await once(dead, "listening");
    await rename(path.join(folder, ".binding"), path.join(folder, name));
    dead.close();
    await once(dead, "close");
  };
  await deadAt(".cap-t00000a1b2c3d");
  await deadAt(".notahexname");
  const live = createSocketServer();
  live.listen(path.join(folder, ".cap-t000012345678"));
  await once(live, "listening");
  onTestFinished(() => {
    live.close();
  });
  await writeFile(
    path.join(folder, ".cap-t0000abcdef01"),
    "a file, not a socket"
  );
  const removed = await clearLeftovers(folder);
  assert.deepEqual(removed, [".cap-t00000a1b2c3d"]);
  const left = await readdir(folder);
  assert.deepEqual(left.toSorted(), [
    ".cap-t000012345678",
    ".cap-t0000abcdef01",
    ".notahexname",
  ]);
  // And a start does it before it binds.
  await deadAt(".cap-t00000a1b2c3e");
  const started = await bound({
    kind: "socket",
    login: LOGIN,
    mode: 0o600,
    socket: path.join(folder, "d.sock"),
  });
  assert.ok(Exit.isSuccess(started.exit));
  const after = await readdir(folder);
  assert.ok(!after.includes(".cap-t00000a1b2c3e"), String(after));
});

test.each([false, true])(
  "simultaneous starts leave exactly one owner (stale %s)",
  async (stale) => {
    const place = socketAt(stale ? "race-stale.sock" : "race-empty.sock");
    assert.ok(place.kind === "socket");
    if (stale) {
      const dead = createSocketServer();
      const previous = path.join(FOLDER, ".previous");
      dead.listen(previous);
      await once(dead, "listening");
      await rename(previous, place.socket);
      dead.close();
      await once(dead, "close");
    }
    const contenders = await Promise.all([bound(place), bound(place)]);
    const winners = contenders.filter(({ exit }) => Exit.isSuccess(exit));
    assert.equal(winners.length, 1);
    assert.equal(
      await exchange(place.socket, get("/v1/recent")),
      answered(200, json([]))
    );
  }
);
