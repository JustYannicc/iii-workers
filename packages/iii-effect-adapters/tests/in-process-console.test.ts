// Where a handler's output goes: `Console` (effect alone) and `Stdio`, `Terminal` (from
// @effect/platform-node) write to the process, never to the invocation's wide event, while
// `Effect.log` lands on the event.
import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { NodeStdio, NodeTerminal } from "@effect/platform-node";
import {
  Console,
  Effect,
  Exit,
  Layer,
  Schema,
  Stdio,
  Stream,
  Terminal,
} from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";

import { at, eventOf, runServed } from "./support/in-process-served.ts";

const MARK = "effx-in-process-output";

const speak = defineFunction({
  description: "Writes a line through Console, Stdio, Terminal and Effect.log.",
  id: "effx-in-process::speak",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

const speakLive = implement(speak, () =>
  Effect.gen(function* speakEverywhere() {
    yield* Console.log(`${MARK} console`);
    const stdio = yield* Stdio.Stdio;
    yield* Stream.make(`${MARK} stdio\n`).pipe(Stream.run(stdio.stdout()));
    const terminal = yield* Terminal.Terminal;
    yield* terminal.display(`${MARK} terminal\n`);
    yield* Effect.log(`${MARK} effect-log`);
    return {};
  }).pipe(Effect.orDie)
);

await test("Console, Stdio and Terminal go to the process's own output, not the wide event; Effect.log goes on the event", async () => {
  const consoleLines: string[] = [];
  const stdoutWrites: string[] = [];
  const consoleSpy = mock.method(console, "log", (...args: unknown[]) => {
    consoleLines.push(args.map(String).join(" "));
  });
  const write = process.stdout.write.bind(process.stdout);
  // Keeps our own lines out of the test runner's output, and lets everything else through.
  const stdoutSpy = mock.method(
    process.stdout,
    "write",
    (chunk: unknown, ...rest: unknown[]): boolean => {
      const text =
        chunk instanceof Uint8Array
          ? new TextDecoder().decode(chunk)
          : String(chunk);
      if (!text.includes(MARK)) {
        return Boolean(Reflect.apply(write, process.stdout, [chunk, ...rest]));
      }
      stdoutWrites.push(text);
      const done = rest.find((each) => typeof each === "function");
      if (typeof done === "function") {
        queueMicrotask(() => {
          Reflect.apply(done, undefined, [null]);
        });
      }
      return true;
    }
  );
  try {
    const { events, exit } = await runServed(
      serve(speakLive).pipe(
        Layer.provide(Layer.mergeAll(NodeStdio.layer, NodeTerminal.layer))
      ),
      call(speak, {})
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(consoleLines, [`${MARK} console`]);
    assert.deepEqual(stdoutWrites.toSorted(), [
      `${MARK} stdio\n`,
      `${MARK} terminal\n`,
    ]);
    const recorded = eventOf(events, speak.id);
    // Effect.log is one of the event's `requestLogs`; the rest appears nowhere in it.
    const logs = at(recorded, "requestLogs");
    assert.ok(Array.isArray(logs));
    assert.deepEqual(
      logs.map((line: unknown) => at(line, "message")),
      [`${MARK} effect-log`]
    );
    const event = JSON.stringify(recorded);
    assert.equal(event.includes(`${MARK} console`), false);
    assert.equal(event.includes(`${MARK} stdio`), false);
    assert.equal(event.includes(`${MARK} terminal`), false);
  } finally {
    consoleSpy.mock.restore();
    stdoutSpy.mock.restore();
  }
});
