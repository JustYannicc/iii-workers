// A guarded socket's own life (src/guarded-socket.ts), on the one connect opens
// (src/github-runner-socket.ts): made in a folder that is there and closed to others, never over
// anything but a socket, made again when it is gone, and held up by nobody who asks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { ChannelListener } from "node:diagnostics_channel";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { Server } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { waitFor } from "iii-effect";
import { afterAll, beforeAll, onTestFinished, test } from "vitest";

import { listenForRunners } from "../src/github-runner-socket.ts";
import { world } from "./github-sign-in-world.ts";
import {
  ask,
  LIST,
  opened,
  ownFolder,
  QUESTION,
  ready,
  refusal,
} from "./runner-socket-world.ts";

/** What Node says of a server that listens. */
const readServer = Schema.decodeUnknownSync(
  Schema.Struct({ server: Schema.instanceOf(Server) })
);

/** The servers that begin to listen from now on, in their order. */
const serversFrom = () => {
  const servers: Server[] = [];
  const heard: ChannelListener = (message) => {
    servers.push(readServer(message).server);
  };
  subscribe("tracing:net.server.listen:asyncStart", heard);
  onTestFinished(() => {
    unsubscribe("tracing:net.server.listen:asyncStart", heard);
  });
  return servers;
};

/** A socket bound by a process that was killed then: its file is there, and nobody answers on it. */
const dead = path.join(mkdtempSync(path.join(tmpdir(), "ghr-")), "runner.sock");
beforeAll(() => {
  spawnSync(process.execPath, [
    "-e",
    `require("node:net").createServer().listen(${JSON.stringify(dead)}, () => process.kill(process.pid, "SIGKILL"))`,
  ]);
});
afterAll(() => {
  rmSync(path.dirname(dead), { force: true, recursive: true });
});

const NOBODY = refusal("not-connected", 503);

/** A connection of its own that has said `words` so far. */
const saying = (at: string, words: string) =>
  Effect.promise(async () => {
    const connection = connect(at);
    onTestFinished(() => {
      connection.destroy();
    });
    // Ended by the other side is what these tests are about.
    connection.on("error", () => {
      connection.destroy();
    });
    await once(connection, "connect");
    connection.write(words);
    return connection;
  });
/** All of a question but its last letters. */
const HALF = `POST /runner-registration HTTP/1.1\r\nhost: x\r\ncontent-length: 999\r\n\r\n{`;

test("a question longer than any is refused, however well it reads, and read to its end", async () => {
  const { at, during } = await opened(false);
  const answers = await during(
    Effect.all([
      ask(at, QUESTION + " ".repeat(1024 - QUESTION.length)),
      ask(at, QUESTION + " ".repeat(1025 - QUESTION.length)),
      ask(at, "x".repeat(200_000)),
    ])
  );
  assert.deepEqual(answers, [
    NOBODY,
    refusal("bad-request", 400),
    refusal("bad-request", 400),
  ]);
});

test("an answer is kept nowhere, and ends its connection", async () => {
  const { at, during } = await opened(false);
  const said = await during(
    Effect.gen(function* twice() {
      const question = `POST /runner-registration HTTP/1.1\r\nhost: x\r\ncontent-length: ${QUESTION.length}\r\n\r\n${QUESTION}`;
      const connection = yield* saying(at, question + question);
      return yield* Effect.promise(async () => {
        let text = "";
        for await (const chunk of connection.setEncoding("utf-8")) {
          text += String(chunk);
        }
        return text;
      });
    })
  );
  assert.equal(said.split("HTTP/1.1 ").length, 2);
  assert.match(said, /^cache-control: no-store\r$/mu);
});

test("no more than 32 are connected at once, and none for longer than a question takes", async () => {
  const servers = serversFrom();
  const { at, during } = await opened(false);
  await during(
    Effect.gen(function* crowded() {
      const server = servers.at(-1);
      assert.ok(server);
      assert.deepEqual(
        [
          server.requestTimeout,
          server.headersTimeout,
          server.maxRequestsPerSocket,
        ],
        [10_000, 10_000, 1]
      );
      const held = yield* Effect.all(
        Array.from({ length: 32 }, () => saying(at, HALF))
      );
      const over = yield* saying(at, HALF);
      yield* waitFor(
        "the one too many to be ended",
        Effect.sync(() => over.destroyed)
      );
      assert.ok(held.every(({ destroyed }) => !destroyed));
      // With their time used up they go at the next look, which Node by itself takes every 30 s.
      for (const connection of held) {
        connection.resume();
      }
      server.requestTimeout = 1;
      server.headersTimeout = 1;
      yield* waitFor(
        "those whose time is used up to be ended",
        Effect.sync(() => held.every(({ destroyed }) => destroyed)),
        { within: "15 seconds" }
      );
    })
  );
});

/** A connection whose question the server has begun to read, and waits for the end of. */
const halfAsked = (server: Server | undefined, at: string) =>
  Effect.zipWith(
    Effect.promise(async () => {
      assert.ok(server);
      await once(server, "request");
    }),
    saying(at, HALF),
    (_read, connection) => connection,
    { concurrent: true }
  );

test("whoever hangs up in the middle of a question ends nothing but that", async () => {
  const servers = serversFrom();
  let broken = 0;
  const hear = () => {
    broken += 1;
  };
  process.on("unhandledRejection", hear);
  onTestFinished(() => {
    process.off("unhandledRejection", hear);
  });
  const { at, during } = await opened(false);
  await during(
    Effect.gen(function* hangsUp() {
      const connection = yield* halfAsked(servers.at(-1), at);
      connection.destroy();
      assert.deepEqual(yield* ask(at), NOBODY);
    })
  );
  assert.equal(broken, 0);
});

test("when connect stops, nobody stays connected and nothing listens", async () => {
  const servers = serversFrom();
  const { at, during } = await opened(false);
  const connection = await during(
    Effect.suspend(() => halfAsked(servers.at(-1), at))
  );
  connection.resume();
  await Effect.runPromise(
    waitFor(
      "the connection to end",
      Effect.sync(() => connection.destroyed),
      { within: "5 seconds" }
    )
  );
  assert.equal(servers.at(-1)?.listening, false);
  assert.equal(existsSync(at), false);
});

test("what a killed connect left under the name it opens with first is no hindrance", async () => {
  const { at, during } = await opened(false);
  writeFileSync(path.join(path.dirname(at), `.${process.pid}`), "");
  assert.deepEqual(await during(ask(at)), NOBODY);
});

/** Runs a test of the socket's life on a clock of its own. */
const onItsClock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.scoped(effect).pipe(Effect.provide(TestClock.layer()));
const soonOpened = (at: string) => ready(at).pipe(TestClock.withLive);

test("it waits for its folder, and opens again when the folder was made anew", async () => {
  const { lines, run } = await world();
  const later = path.join(ownFolder(), "later");
  const at = path.join(later, "runner.sock");
  await run(
    onItsClock(
      Effect.gen(function* waits() {
        yield* listenForRunners(at, LIST).pipe(Effect.forkScoped);
        yield* TestClock.adjust("5 minutes");
        assert.equal(
          lines.filter((line) => line.includes("folder is not there")).length,
          1
        );
        for (const round of ["made", "made again"]) {
          rmSync(later, { force: true, recursive: true });
          mkdirSync(later, { mode: 0o750 });
          yield* TestClock.adjust("1 minute");
          yield* soonOpened(at);
          assert.deepEqual(yield* ask(at), NOBODY, round);
        }
      })
    )
  );
});

test("a folder it cannot look into for a while does not end it", async () => {
  const { lines, run } = await world();
  const home = ownFolder();
  const at = path.join(home, "runner.sock");
  await run(
    onItsClock(
      Effect.gen(function* shut() {
        yield* listenForRunners(at, LIST).pipe(Effect.forkScoped);
        yield* soonOpened(at);
        chmodSync(home, 0o000);
        yield* TestClock.adjust("3 minutes");
        chmodSync(home, 0o700);
        yield* TestClock.adjust("1 minute");
        yield* soonOpened(at);
        assert.deepEqual(yield* ask(at), NOBODY);
      })
    )
  );
  assert.ok(
    lines.some((line) => line.includes("could not be opened (EACCES)"))
  );
});

test("a server that fails after it opened is said, and another takes its place", async () => {
  const { lines, run } = await world();
  const at = path.join(ownFolder(), "runner.sock");
  const servers = serversFrom();
  await run(
    onItsClock(
      Effect.gen(function* fails() {
        yield* listenForRunners(at, LIST).pipe(Effect.forkScoped);
        yield* soonOpened(at);
        const [first] = servers;
        assert.ok(first);
        first.emit("error", new Error("accept failed"));
        yield* TestClock.adjust("1 minute");
        yield* waitFor(
          "another server",
          Effect.sync(() => servers.length > 1 && !first.listening)
        ).pipe(TestClock.withLive);
        yield* soonOpened(at);
        assert.deepEqual(yield* ask(at), NOBODY);
      })
    )
  );
  assert.ok(lines.some((line) => line.includes("server on the socket ended")));
});

test("it opens over a socket whose connect was killed, and one that ends leaves its successor's", async () => {
  const { run } = await world();
  const at = dead;
  assert.ok(statSync(at).isSocket());
  const left = statSync(at).ino;
  await run(
    onItsClock(
      Effect.gen(function* follows() {
        const first = yield* listenForRunners(at, LIST).pipe(Effect.forkScoped);
        yield* soonOpened(at);
        assert.notEqual(statSync(at).ino, left);
        assert.deepEqual(yield* ask(at), NOBODY);
        const { ino } = statSync(at);
        yield* listenForRunners(at, LIST).pipe(Effect.forkScoped);
        yield* waitFor(
          "the successor",
          Effect.sync(() => statSync(at).ino !== ino)
        ).pipe(TestClock.withLive);
        yield* Fiber.interrupt(first);
        assert.deepEqual(yield* ask(at), NOBODY);
      })
    )
  );
  assert.equal(existsSync(at), false);
});

test("the longest path a socket can have still opens, whatever connect calls it at first", async () => {
  const { run } = await world();
  const home = ownFolder();
  const at = path.join(
    home,
    "s".repeat(103 - Buffer.byteLength(home) - path.sep.length)
  );
  assert.equal(Buffer.byteLength(at), 103);
  await run(
    onItsClock(
      Effect.gen(function* longest() {
        yield* listenForRunners(at, LIST).pipe(Effect.forkScoped);
        yield* soonOpened(at);
        assert.deepEqual(yield* ask(at), NOBODY);
      })
    )
  );
});

test("a socket that cannot be opened is said, and connect runs on", async () => {
  const { lines, run } = await world();
  const at = path.join(ownFolder(), `${"long".repeat(40)}.sock`);
  await run(
    onItsClock(
      Effect.gen(function* fails() {
        yield* listenForRunners(at, LIST).pipe(Effect.forkScoped);
        yield* waitFor(
          "the reason",
          Effect.sync(() =>
            lines.some((line) => line.includes("path is too long"))
          )
        ).pipe(TestClock.withLive);
      })
    )
  );
});

test("a folder anybody can enter, or something else in its place, gets no socket and is left alone", async () => {
  const { lines, run } = await world();
  const open = ownFolder();
  const taken = path.join(ownFolder(), "runner.sock");
  chmodSync(open, 0o755);
  writeFileSync(taken, "mine");
  await run(
    onItsClock(
      Effect.gen(function* tries() {
        yield* listenForRunners(path.join(open, "runner.sock"), LIST).pipe(
          Effect.forkScoped
        );
        yield* listenForRunners(taken, LIST).pipe(Effect.forkScoped);
        yield* listenForRunners("relative.sock", LIST);
        yield* listenForRunners(undefined, LIST);
        yield* TestClock.adjust("2 minutes");
      })
    )
  );
  assert.equal(existsSync(path.join(open, "runner.sock")), false);
  assert.equal(statSync(taken).isFile(), true);
  for (const why of ["anybody", "something else", "absolute path"]) {
    assert.equal(lines.filter((line) => line.includes(why)).length, 1, why);
  }
});
