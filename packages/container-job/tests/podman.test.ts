import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect } from "effect";
import { test } from "vitest";

import { makeRunner, scratch } from "../src/podman.ts";
import type { Executor } from "../src/podman.ts";

test("an offline worker can only start isolated jobs and cleans its own leftovers", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "offline-job-"));
  t.onTestFinished(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });
  const notes = path.join(dataDir, "containers");
  await mkdir(notes);
  await writeFile(path.join(notes, "other-0123456789ab"), "");
  await writeFile(path.join(notes, "render-0123456789ab"), "");
  const calls: (readonly string[])[] = [];
  const run: Executor = (_bin, args) =>
    Effect.sync(() => {
      calls.push(args);
      return {
        ok: true,
        stdout: "",
        says: "",
        code: 0,
        timedOut: false,
        ms: 0,
      };
    });
  await Effect.runPromise(
    Effect.gen(function* render() {
      const runner = yield* makeRunner(
        {
          worker: "render",
          image: "localhost/render:1",
          concurrency: 1,
          dataDir,
          containerCommand: "podman",
          limits: Effect.succeed({ seconds: 300, cpus: 1, memoryGb: 2 }),
        },
        run
      );
      yield* runner.swept;
      assert.equal(
        yield* Effect.flip(runner.session({ allowPrivate: false })),
        "This worker has no link guard."
      );
      const folder = yield* scratch(dataDir);
      const session = yield* runner.session("nothing");
      yield* session.copy(
        "out",
        path.join(folder, "result"),
        "/work/result",
        20
      );
    }).pipe(Effect.scoped)
  );
  assert.deepEqual(
    calls.map((args) => args[0]),
    ["rm", "rm", "run", "cp", "rm", "rm"]
  );
  const launch = calls.find(([command]) => command === "run");
  assert.ok(launch);
  assert.ok(launch.includes("--network=none"));
  assert.ok(launch.includes("--pull=never"));
  assert.ok(launch.includes("signalbox.render=job"));
  assert.ok(launch.includes("localhost/render:1"));
  assert.deepEqual(await readdir(notes), ["other-0123456789ab"]);
  assert.deepEqual(await readdir(path.join(dataDir, "passing")), []);
});
