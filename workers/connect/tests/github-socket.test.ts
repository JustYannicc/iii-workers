// The socket a service on this machine asks for the GitHub login on (src/github-socket.ts): who gets
// what, and the socket itself, made in a folder that is there and closed to others, never over
// anything but a socket, and made again when it is gone.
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
import { IncomingMessage, request } from "node:http";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Fiber, Schema, Struct } from "effect";
import { TestClock } from "effect/testing";
import { waitFor } from "iii-effect";
import { afterAll, beforeAll, onTestFinished, test } from "vitest";

import { codeSignInLive } from "../src/code-sign-in.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { removeAccountLive, setDefaultAccountLive } from "../src/functions.ts";
import { listenForLogin } from "../src/github-socket.ts";
import { entryAt, FIRST, SECOND, world } from "./github-sign-in-world.ts";

const folder = () => {
  const made = mkdtempSync(path.join(tmpdir(), "ghs-"));
  onTestFinished(() => {
    rmSync(made, { force: true, recursive: true });
  });
  return made;
};

/** What Node says of a server that listens. */
const readServer = Schema.decodeUnknownSync(
  Schema.Struct({ server: Schema.instanceOf(Server) })
);

/** A socket bound by a process that was killed then: its file is there, and nobody answers on it. */
const dead = path.join(mkdtempSync(path.join(tmpdir(), "ghs-")), "github.sock");
beforeAll(() => {
  spawnSync(process.execPath, [
    "-e",
    `require("node:net").createServer().listen(${JSON.stringify(dead)}, () => process.kill(process.pid, "SIGKILL"))`,
  ]);
});
afterAll(() => {
  rmSync(path.dirname(dead), { force: true, recursive: true });
});

const readAnswer = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))
);

const ask = (
  at: string,
  body = JSON.stringify({ right: "push" }),
  url = "/token",
  method = "POST"
) =>
  Effect.promise(async () => {
    const asked = request({ method, path: url, socketPath: at });
    asked.end(body);
    const [answer] = Schema.decodeUnknownSync(
      Schema.Tuple([Schema.instanceOf(IncomingMessage)])
    )(await once(asked, "response"));
    let text = "";
    for await (const chunk of answer.setEncoding("utf-8")) {
      text += String(chunk);
    }
    return { body: readAnswer(text), status: answer.statusCode };
  });

const opened = (at: string) =>
  waitFor(
    "the socket",
    // Its mode is the last thing set.
    Effect.sync(() => existsSync(at) && statSync(at).mode % 0o1000 === 0o660)
  );

/** Runs `then` while connect listens at `at`, and stops listening after it. */
const listening = <A, E, R>(at: string, then: Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* during() {
      yield* listenForLogin(at).pipe(Effect.forkScoped);
      yield* opened(at);
      return yield* then;
    })
  );

const BAD = { body: { error: "bad-request" }, status: 400 };
const NOBODY = { body: { error: "not-connected" }, status: 503 };

test("it hands out the login of the connected account, whatever right is named, and logs only the right", async () => {
  const { connect, lines, run } = await world();
  const at = path.join(folder(), "github.sock");
  assert.deepEqual(await run(listening(at, ask(at))), NOBODY);
  await connect();
  for (const right of ["read", "push", "pulls", "gh-read"]) {
    assert.deepEqual(
      // eslint-disable-next-line no-await-in-loop -- one socket at a time
      await run(listening(at, ask(at, JSON.stringify({ right })))),
      { body: { token: FIRST }, status: 200 }
    );
  }
  assert.ok(lines.some((line) => line.includes('"right":"gh-read"')));
  assert.ok(!lines.some((line) => line.includes(FIRST)));
  assert.equal(existsSync(at), false);
});

test("nothing but the one question is answered", async () => {
  const { connect, run } = await world();
  await connect();
  const at = path.join(folder(), "github.sock");
  await run(
    listening(
      at,
      Effect.gen(function* asking() {
        for (const body of [
          "",
          "{}",
          '{"right":"admin"}',
          '{"right":"read","repository":"x"}',
          `{"right":"read"}${" ".repeat(2000)}`,
          "x".repeat(200_000),
        ]) {
          assert.deepEqual(yield* ask(at, body), BAD);
        }
        assert.deepEqual(yield* ask(at, undefined, "/repositories"), BAD);
        assert.deepEqual(yield* ask(at, undefined, "/token", "PUT"), BAD);
      })
    )
  );
});

test("an account that waits for its person, was not connected on the page or is gone gives nothing", async () => {
  const { connect, made, run } = await world();
  const { account } = await connect();
  const at = path.join(folder(), "github.sock");
  const asked = async () => await run(listening(at, ask(at)));
  made.changeAccount("github", account, (record) => ({
    ...record,
    status: "needs_sign_in",
  }));
  assert.deepEqual(await asked(), {
    body: { error: "sign-in-again" },
    status: 409,
  });
  made.changeAccount("github", account, (record) => ({
    ...Struct.omit(record, ["begun_on_page"]),
    status: "connected",
  }));
  assert.deepEqual(await asked(), NOBODY);
  made.changeAccount("github", account, (record) => ({
    ...record,
    begun_on_page: true,
  }));
  const again = await asked();
  assert.equal(again.status, 200);
  await run(removeAccountLive.handler({ account, service: "github" }));
  assert.deepEqual(await asked(), NOBODY);
});

test("with the state worker away it says that GitHub's login cannot be had now", async () => {
  let away = false;
  const { connect, run } = await world(
    {},
    {
      intercept: (asked, proceed) =>
        away && asked.functionId.startsWith("state::")
          ? Effect.die(new Error("state away"))
          : proceed,
    }
  );
  await connect();
  away = true;
  const at = path.join(folder(), "github.sock");
  assert.deepEqual(await run(listening(at, ask(at))), {
    body: { error: "github" },
    status: 502,
  });
});

test.each(["GH_TOKEN", "GH_{ACCOUNT}_TOKEN"])(
  "of several accounts it hands out the default one's, with its copy in %s",
  async (secret) => {
    const { connect, ended, github, run } = await world(
      {},
      {
        entries: (origin) => [
          { ...entryAt(origin), store_as: { readers: ["github"], secret } },
        ],
      }
    );
    await connect();
    const { attempt } = await run(
      codeSignInLive.handler({ account: "other", service: "github" })
    );
    await github.enter(SECOND, { id: 8, login: "grace" });
    assert.equal(await ended(attempt), "done");
    const at = path.join(folder(), "github.sock");
    const asked = async () => await run(listening(at, ask(at)));
    assert.deepEqual(await asked(), { body: { token: FIRST }, status: 200 });
    await run(
      setDefaultAccountLive.handler({ account: "other", service: "github" })
    );
    assert.deepEqual(await asked(), { body: { token: SECOND }, status: 200 });
  }
);

test("until connect has taken the declaration it never says that nobody is connected", async () => {
  const { connect, run } = await world();
  await connect();
  const at = path.join(folder(), "github.sock");
  const outcomes = await run(
    listening(
      at,
      Effect.gen(function* early() {
        const declared = yield* Declared;
        const kept = [...declared.outcomes];
        declared.outcomes.clear();
        const answer = yield* ask(at);
        for (const [index, outcome] of kept) {
          declared.outcomes.set(index, outcome);
        }
        return { answer, later: yield* ask(at) };
      })
    )
  );
  assert.deepEqual(outcomes, {
    answer: { body: { error: "github" }, status: 502 },
    later: { body: { token: FIRST }, status: 200 },
  });
});

const NOT_NOW = { body: { error: "github" }, status: 502 };

test("a declaration that was refused, or does not read, is never told as nobody connected", async () => {
  const { connect, lines, run } = await world();
  await connect();
  const at = path.join(folder(), "github.sock");
  const refusedAs = async (change: (now: Declarations) => Declarations) =>
    await run(
      Effect.gen(function* changed() {
        const now = yield* Declared;
        return yield* listening(at, ask(at)).pipe(
          Effect.provideService(Declared, change(now))
        );
      })
    );
  // As the judge at start leaves one: without where its copy goes.
  assert.deepEqual(
    await refusedAs((now) => ({
      ...now,
      entries: now.entries.map(({ handover: _none, ...entry }) => ({
        ...entry,
        reason: "readers_not_owner",
      })),
      outcomes: new Map([[0, { reason: "readers_not_owner" }]]),
    })),
    NOT_NOW
  );
  assert.ok(lines.some((line) => line.includes("refused: readers_not_owner")));
  // As connect leaves one it could not register.
  assert.deepEqual(
    await refusedAs((now) => ({
      ...now,
      outcomes: new Map([[0, { reason: "description_refused" }]]),
    })),
    NOT_NOW
  );
  assert.ok(
    lines.some((line) => line.includes("refused: description_refused"))
  );
  assert.deepEqual(
    await refusedAs((now) => ({ ...now, entries: [], file: "unreadable" })),
    NOT_NOW
  );
  assert.ok(lines.some((line) => line.includes("declarations do not read")));
  // As the judge itself leaves one it cannot read, and a file that names none.
  assert.deepEqual(
    await refusedAs((now) => ({
      ...now,
      entries: judge([{ description: { id: "github" }, owner: "github" }]),
    })),
    NOT_NOW
  );
  assert.ok(lines.some((line) => line.includes("a declaration does not read")));
  assert.deepEqual(
    await refusedAs((now) => ({ ...now, entries: [] })),
    NOT_NOW
  );
  assert.ok(lines.some((line) => line.includes("no declaration signs in")));
  // Accepted, and nobody but connect was to have it.
  assert.deepEqual(
    await refusedAs((now) => ({
      ...now,
      entries: now.entries.map(({ handover: _none, ...entry }) => entry),
    })),
    NOT_NOW
  );
  assert.ok(lines.some((line) => line.includes("keeps no copy")));
});

test("why it cannot be handed out is logged once, however often an agent asks, and that it works again", async () => {
  const { connect, lines, run } = await world();
  await connect();
  const at = path.join(folder(), "github.sock");
  await run(
    listening(
      at,
      Effect.gen(function* often() {
        const { outcomes } = yield* Declared;
        const kept = [...outcomes];
        outcomes.clear();
        for (let asked = 0; asked < 5; asked += 1) {
          assert.deepEqual(yield* ask(at), NOT_NOW);
        }
        for (const [index, outcome] of kept) {
          outcomes.set(index, outcome);
        }
        assert.equal((yield* ask(at)).status, 200);
      })
    )
  );
  const said = (words: string) =>
    lines.filter((line) => line.includes(words)).length;
  assert.equal(said("not taken yet"), 1);
  assert.equal(said("handing out the GitHub login works again"), 1);
});

test("an entry that was refused does not hide one that was taken", async () => {
  const { connect, run } = await world();
  await connect();
  const at = path.join(folder(), "github.sock");
  const answer = await run(
    Effect.gen(function* behind() {
      const now = yield* Declared;
      const [entry] = now.entries;
      assert.ok(entry);
      const { handover: _none, ...judged } = entry;
      return yield* listening(at, ask(at)).pipe(
        Effect.provideService(Declared, {
          ...now,
          entries: [
            { ...judged, id: "first", index: 7, reason: "id_twice" },
            ...now.entries,
          ],
        })
      );
    })
  );
  assert.deepEqual(answer, { body: { token: FIRST }, status: 200 });
});

test("with several accounts and none chosen it hands out nobody's, one called main included", async () => {
  const secret = "GH_{ACCOUNT}_TOKEN";
  const { connect, ended, github, lines, made, run } = await world(
    {},
    {
      entries: (origin) => [
        { ...entryAt(origin), store_as: { readers: ["github"], secret } },
      ],
    }
  );
  await connect();
  const { attempt } = await run(
    codeSignInLive.handler({ account: "other", service: "github" })
  );
  await github.enter(SECOND, { id: 8, login: "grace" });
  assert.equal(await ended(attempt), "done");
  made.lose("connect.defaults");
  const at = path.join(folder(), "github.sock");
  assert.deepEqual(await run(listening(at, ask(at))), NOT_NOW);
  assert.ok(lines.some((line) => line.includes("none of its accounts")));
});

/** Runs a test of the socket's life on a clock of its own. */
const onItsClock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.scoped(effect).pipe(Effect.provide(TestClock.layer()));
const soonOpened = (at: string) => opened(at).pipe(TestClock.withLive);

test("it waits for its folder, and opens again when the folder was made anew", async () => {
  const { lines, run } = await world();
  const later = path.join(folder(), "later");
  const at = path.join(later, "github.sock");
  await run(
    onItsClock(
      Effect.gen(function* waits() {
        yield* listenForLogin(at).pipe(Effect.forkScoped);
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
  const home = folder();
  const at = path.join(home, "github.sock");
  await run(
    onItsClock(
      Effect.gen(function* shut() {
        yield* listenForLogin(at).pipe(Effect.forkScoped);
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
  const at = path.join(folder(), "github.sock");
  const servers: Server[] = [];
  const heard: ChannelListener = (message) => {
    servers.push(readServer(message).server);
  };
  subscribe("tracing:net.server.listen:asyncStart", heard);
  onTestFinished(() => {
    unsubscribe("tracing:net.server.listen:asyncStart", heard);
  });
  await run(
    onItsClock(
      Effect.gen(function* fails() {
        yield* listenForLogin(at).pipe(Effect.forkScoped);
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
        const first = yield* listenForLogin(at).pipe(Effect.forkScoped);
        yield* soonOpened(at);
        assert.notEqual(statSync(at).ino, left);
        assert.deepEqual(yield* ask(at), NOBODY);
        const { ino } = statSync(at);
        yield* listenForLogin(at).pipe(Effect.forkScoped);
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
  const home = folder();
  const at = path.join(
    home,
    "s".repeat(103 - Buffer.byteLength(home) - path.sep.length)
  );
  assert.equal(Buffer.byteLength(at), 103);
  assert.deepEqual(await run(listening(at, ask(at))), NOBODY);
});

test("a socket that cannot be opened is said, and connect runs on", async () => {
  const { lines, run } = await world();
  const at = path.join(folder(), `${"long".repeat(40)}.sock`);
  await run(
    onItsClock(
      Effect.gen(function* fails() {
        yield* listenForLogin(at).pipe(Effect.forkScoped);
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
  const open = folder();
  const taken = path.join(folder(), "github.sock");
  chmodSync(open, 0o755);
  writeFileSync(taken, "mine");
  await run(
    onItsClock(
      Effect.gen(function* tries() {
        yield* listenForLogin(path.join(open, "github.sock")).pipe(
          Effect.forkScoped
        );
        yield* listenForLogin(taken).pipe(Effect.forkScoped);
        yield* listenForLogin("relative.sock");
        yield* listenForLogin(undefined);
        yield* TestClock.adjust("2 minutes");
      })
    )
  );
  assert.equal(existsSync(path.join(open, "github.sock")), false);
  assert.equal(statSync(taken).isFile(), true);
  for (const why of ["anybody", "something else", "absolute path"]) {
    assert.equal(lines.filter((line) => line.includes(why)).length, 1, why);
  }
});
