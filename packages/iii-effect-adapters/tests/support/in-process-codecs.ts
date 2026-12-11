// Fixtures of in-process-codecs.test.ts: what a CLI run needs around it, and a protobuf descriptor.
import {
  Effect,
  FileSystem,
  Layer,
  Path,
  Result,
  Stdio,
  Terminal,
} from "effect";
import { ChildProcessSpawner } from "effect/process";
import { ProtobufDescriptor } from "effect/protobuf";

// Command.runWith needs FileSystem, Path, Terminal, Stdio and a spawner; a handler gives it inert ones.
export const cliEnvironment = Layer.mergeAll(
  FileSystem.layerNoop({}),
  Path.layer,
  Stdio.layerTest({}),
  Layer.succeed(
    Terminal.Terminal,
    Terminal.make({
      columns: Effect.succeed(80),
      display: () => Effect.void,
      readInput: Effect.die("no terminal in a worker"),
      readLine: Effect.die("no terminal in a worker"),
      rows: Effect.succeed(24),
      size: Effect.die("no terminal in a worker"),
    })
  ),
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() => Effect.die("no processes"))
  )
);

// message Point { int32 x = 1; int32 y = 2; string label = 3; }
const registry = Result.getOrThrow(
  ProtobufDescriptor.make([
    {
      message_type: [
        {
          field: [
            { label: 1, name: "x", number: 1, type: 5 },
            { label: 1, name: "y", number: 2, type: 5 },
            { label: 1, name: "label", number: 3, type: 9 },
          ],
          name: "Point",
        },
      ],
      name: "point.proto",
      syntax: "proto3",
    },
  ])
);
const point = registry.getMessage("Point");
if (point === undefined) {
  throw new Error("the Point descriptor did not resolve");
}
export const Point = point;
