// Where a handler's output goes: `Console` (effect alone) and `Stdio`, `Terminal` (from
// @effect/platform-node) write to the process, never to the invocation's wide event, while
// `Effect.log` lands on the event.
import assert from "node:assert/strict";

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
import { test, vi } from "vitest";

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

test("Console, Stdio and Terminal go to the process's own output, not the wide event; Effect.log goes on the event", async () => {
  // Watched, not replaced: everything still reaches the process's output.
  const consoleSpy = vi.spyOn(console, "log");
  const stdoutSpy = vi.spyOn(process.stdout, "write");
  try {
    const { events, exit } = await runServed(
      serve(speakLive).pipe(
        Layer.provide(Layer.mergeAll(NodeStdio.layer, NodeTerminal.layer))
      ),
      call(speak, {})
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    const consoleLines = consoleSpy.mock.calls.map((args) =>
      args.map(String).join(" ")
    );
    const stdoutWrites = stdoutSpy.mock.calls
      .map(([chunk]) =>
        chunk instanceof Uint8Array ? new TextDecoder().decode(chunk) : chunk
      )
      .filter((text) => text.includes(MARK));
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
    consoleSpy.mockRestore();
    stdoutSpy.mockRestore();
  }
});
