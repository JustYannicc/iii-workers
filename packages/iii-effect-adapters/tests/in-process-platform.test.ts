// FileSystem, Path and ChildProcess from @effect/platform-node inside handlers served on
// `testLayer`: what they do, and what is left once an invocation or the worker ends.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import {
  Deferred,
  Effect,
  Exit,
  FileSystem,
  Glob,
  Layer,
  Path,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  serve,
} from "iii-effect";

import { alive, eventOf, runServed } from "./support/in-process-served.ts";
import { untilAsync } from "./support/wait.ts";

const fileRoundTrip = defineFunction({
  description: "Writes, reads and watches a file in a temporary directory.",
  id: "effx-in-process::files",
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({
    directory: Schema.String,
    globbed: Schema.Array(Schema.String),
    matches: Schema.Boolean,
    read: Schema.String,
    seen: Schema.String,
  }),
});

const fileRoundTripLive = implement(fileRoundTrip, ({ text }) =>
  Effect.gen(function* files() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    // Removed when the invocation's scope closes.
    const directory = yield* fs.makeTempDirectoryScoped();
    const file = path.join(directory, "note.txt");
    yield* fs.writeFileString(file, text);
    const read = yield* fs.readFileString(file);
    // The watcher starts when the stream is pulled: write until it reports the second file.
    const second = path.join(directory, "second.txt");
    const seen = yield* Effect.raceFirst(
      fs.watch(directory).pipe(
        Stream.filter((event) => event.path.endsWith("second.txt")),
        Stream.runHead,
        Effect.map((event) => (event._tag === "None" ? "" : event.value.path))
      ),
      fs
        .writeFileString(second, text)
        .pipe(Effect.andThen(Effect.sleep("10 millis")), Effect.forever)
    );
    // FileSystem.glob lists the directory; Glob matches a path without touching the disk.
    const globbed = yield* fs.glob("*.txt", { root: directory });
    const matches = Glob.match(Glob.make("**/*.txt"), "a/b/note.txt");
    (yield* EvlogLogger).set({ files: { directory } });
    return {
      directory,
      globbed: globbed.toSorted(),
      matches,
      read,
      seen: path.basename(seen),
    };
  }).pipe(Effect.orDie)
);

await test("FileSystem and Path read, write, glob and watch a temporary directory in a handler, removed when the invocation ends", async () => {
  const { events, exit } = await runServed(
    serve(fileRoundTripLive).pipe(Layer.provide(NodeServices.layer)),
    call(fileRoundTrip, { text: "hello" })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.read, "hello");
  assert.equal(exit.value.seen, "second.txt");
  assert.deepEqual(exit.value.globbed, ["note.txt", "second.txt"]);
  assert.equal(exit.value.matches, true);
  // The scoped temporary directory went with the invocation's scope.
  assert.equal(existsSync(exit.value.directory), false);
  const event = eventOf(events, fileRoundTrip.id);
  assert.deepEqual(event.files, { directory: exit.value.directory });
});

const lines = defineFunction({
  description: "Streams the lines a child process prints.",
  id: "effx-in-process::lines",
  input: Schema.Struct({ count: Schema.Int }),
  output: Schema.Struct({ lines: Schema.Array(Schema.String) }),
});

const linesLive = implement(lines, ({ count }) =>
  Effect.gen(function* streamLines() {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const printed = yield* spawner
      .streamLines(
        ChildProcess.make(process.execPath, [
          "-e",
          `for (let i = 0; i < ${count}; i++) console.log("line " + i)`,
        ])
      )
      .pipe(Stream.runCollect);
    return { lines: printed };
  }).pipe(Effect.orDie)
);

await test("ChildProcessSpawner streams a child's stdout inside a handler", async () => {
  const { exit } = await runServed(
    serve(linesLive).pipe(Layer.provide(NodeServices.layer)),
    call(lines, { count: 3 })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.lines, ["line 0", "line 1", "line 2"]);
});

// A child that runs until something stops it.
const forever = () =>
  ChildProcess.make(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);

const spawnIn = defineFunction({
  description: "Spawns a child in the invocation's scope and holds or returns.",
  id: "effx-in-process::spawn",
  input: Schema.Struct({ hold: Schema.Boolean }),
  output: Schema.Struct({ pid: Schema.Int }),
});

/** The handler hands the child's pid to the test, then holds until `release` (or returns). */
const spawnLive = (
  pid: Deferred.Deferred<number>,
  release: Deferred.Deferred<undefined>
) =>
  implement(spawnIn, ({ hold }) =>
    Effect.gen(function* spawnChild() {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      // No scope of its own: the child belongs to the invocation's scope.
      const handle = yield* spawner.spawn(forever());
      yield* Deferred.succeed(pid, handle.pid);
      if (hold) {
        yield* Deferred.await(release);
      }
      return { pid: handle.pid };
    }).pipe(Effect.orDie)
  );

const spawnWorker = (
  pid: Deferred.Deferred<number>,
  release: Deferred.Deferred<undefined>
) => serve(spawnLive(pid, release)).pipe(Layer.provide(NodeServices.layer));

await test("a child spawned in a handler is killed when its invocation returns", async () => {
  const pid = Deferred.makeUnsafe<number>();
  const release = Deferred.makeUnsafe<undefined>();
  const { exit } = await runServed(
    spawnWorker(pid, release),
    call(spawnIn, { hold: false })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // The release waits for the child to exit, so it is gone by the time the call answers.
  assert.equal(alive(exit.value.pid), false);
});

await test("a child of a running invocation is killed when the worker stops", async () => {
  const pid = Deferred.makeUnsafe<number>();
  const release = Deferred.makeUnsafe<undefined>();
  const { events, exit } = await runServed(
    spawnWorker(pid, release),
    // The call never answers: the program returns once the child runs, and the layer closes.
    Effect.gen(function* stopWhileRunning() {
      yield* Effect.forkChild(call(spawnIn, { hold: true }));
      const child = yield* Deferred.await(pid);
      assert.equal(alive(child), true);
      return child;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(alive(exit.value), false);
  assert.equal(eventOf(events, spawnIn.id).outcome, "interrupted");
});

await test("a caller that gives up does not stop the invocation or its child (testLayer)", async () => {
  const pid = Deferred.makeUnsafe<number>();
  const release = Deferred.makeUnsafe<undefined>();
  let child = 0;
  const { exit } = await runServed(
    spawnWorker(pid, release),
    Effect.gen(function* giveUp() {
      const answer = yield* Effect.exit(
        call(spawnIn, { hold: true }, { timeout: "20 millis" })
      );
      child = yield* Deferred.await(pid);
      assert.ok(Exit.isFailure(answer));
      // The caller has its TIMEOUT; the invocation still holds its child.
      const stillThere = alive(child);
      yield* Deferred.succeed(release, undefined);
      return stillThere;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value, true);
  await untilAsync(
    "the released invocation's child exits",
    () => !alive(child)
  );
});

await test("a child spawned in a worker-level layer is killed when the layer closes", async () => {
  let child = 0;
  const holder = Layer.effectDiscard(
    Effect.gen(function* spawnForWorker() {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const handle = yield* Effect.orDie(spawner.spawn(forever()));
      child = handle.pid;
    })
  ).pipe(Layer.provide(NodeServices.layer));
  const { exit } = await runServed(
    holder,
    Effect.sync(() => alive(child))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value, true);
  assert.equal(alive(child), false);
});
