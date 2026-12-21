import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";

import { Effect, Layer, Logger } from "effect";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import { managedConfig, TeamConfigInvalidError } from "../src/team/config.ts";
import { managedTeam, socketDoor } from "../src/team/managed.ts";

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
