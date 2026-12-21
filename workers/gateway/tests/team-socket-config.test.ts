import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import pathsNode from "node:path";
import { inspect } from "node:util";

import { Effect, Layer, Logger } from "effect";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import { managedConfig, TeamConfigInvalidError } from "../src/team/config.ts";
import { managedTeam, socketDoor } from "../src/team/managed.ts";
import { directory, recorder } from "./team-socket-fixture.ts";

test("a null byte in the managed socket path never reaches startup errors or logs", async () => {
  const marker = randomUUID();
  const path = `/tmp/${marker}\0models.sock`;
  const door = socketDoor(path, async () => await Promise.resolve(false));
  for (const read of [
    () => managedConfig({ POOLS_SOCKET: path }),
    () => door.read({}),
  ]) {
    assert.throws(
      read,
      (thrown) =>
        thrown instanceof TeamConfigInvalidError &&
        thrown.message === "Invalid team gateway configuration" &&
        !inspect(thrown).includes(marker)
    );
  }

  const logs: string[] = [];
  const { layer, status } = managedTeam(door);
  const failure = await Effect.runPromise(
    Layer.build(layer).pipe(
      Effect.scoped,
      Effect.flip,
      Effect.provide(
        Layer.merge(
          testLayer(),
          Logger.layer([
            Logger.make(({ message, cause }) => {
              logs.push(inspect({ message, cause }));
            }),
          ])
        )
      )
    )
  );
  assert.equal(failure._tag, "TeamUnavailable");
  assert.ok(!inspect(failure).includes(marker));
  assert.deepEqual(logs, []);
  assert.equal(await status.probe(), "starting");
});

test("a failed managed listener bind reports only its fixed refusal group", async () => {
  const file = pathsNode.join(directory(), "occupied");
  writeFileSync(file, "", { mode: 0o600 });
  try {
    const reports: number[] = [];
    const door = socketDoor(
      file,
      async () => await Promise.resolve(false),
      (code) => {
        reports.push(code);
      }
    );
    const failure = await Effect.runPromise(
      door
        .open(recorder().options)
        .pipe(
          Effect.flatten,
          Effect.scoped,
          Effect.flip,
          Effect.provide(testLayer())
        )
    );
    assert.equal(failure._tag, "TeamUnavailable");
    assert.deepEqual(reports, [77]);
  } finally {
    unlinkSync(file);
  }
});
