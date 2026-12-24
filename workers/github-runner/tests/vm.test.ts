// The program that makes a machine: what it is given, and what its exit code means.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect, Fiber, Option, Redacted, Result } from "effect";
import { waitFor } from "iii-effect";
import { test } from "vitest";

import { readOperator } from "../src/operator.ts";
import { Machines, machinesBy } from "../src/vm.ts";
import { program } from "./machine-stand-in.ts";

const JIT = "ONE-JOB-SECRET";

const run = (command: readonly [string, ...string[]]) =>
  Effect.gen(function* one() {
    const machines = yield* Machines;
    return yield* machines.run("Ada/jobs", Redacted.make(JIT));
  }).pipe(Effect.provide(machinesBy(command)));

test("the order goes in on the pipe alone, and the exit code says how it went", async () => {
  for (const [script, ended] of [
    ["exit 0", { how: "ran" }],
    [
      "echo 'not started: 9 GiB\\033[31m free'; echo more; exit 75",
      { how: "later", why: "not started: 9 GiB?[31m free" },
    ],
    ["exit 75", { how: "later", why: "it gave no reason" }],
    ["echo no; exit 1", { how: "failed" }],
    ["kill -9 $$", { how: "failed" }],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const vm = await program(script);
    // eslint-disable-next-line no-await-in-loop -- one after the other
    assert.deepEqual(await Effect.runPromise(run(vm.command)), ended);
    // eslint-disable-next-line no-await-in-loop -- one after the other
    assert.deepEqual(JSON.parse(await vm.order()), {
      jit: JIT,
      repository: "Ada/jobs",
    });
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const env = await vm.env();
    assert.ok(!env.includes(JIT));
  }
});

test("a program that is not there is a failure, never a crash", async () => {
  assert.deepEqual(await Effect.runPromise(run(["/nowhere/at/all"])), {
    how: "failed",
  });
});

test("a job goes on when the worker stops, and what it says then breaks nothing", async () => {
  const vm = await program(
    'here=$(dirname "$0")\ntouch "$here/up"\nwhile [ ! -e "$here/go" ]; do sleep 0.05; done\necho said || exit 1\ntouch "$here/done"'
  );
  const at = (name: string) => path.join(vm.folder, name);
  await Effect.runPromise(
    Effect.gen(function* stopped() {
      const fiber = yield* Effect.forkChild(run(vm.command));
      yield* waitFor("the program", () => existsSync(at("up")));
      yield* Fiber.interrupt(fiber);
      yield* Effect.promise(async () => {
        await writeFile(at("go"), "");
      });
      yield* waitFor("its end", () => existsSync(at("done")));
    })
  );
});

const ENV = {
  GITHUB_RUNNER_REPOSITORIES: '{"Ada/jobs": 4711}',
  GITHUB_RUNNER_SOCKET: "/run/x/c.sock",
  GITHUB_RUNNER_VM: '["sudo", "-n", "/opt/vm", "run"]',
};

test("whoever runs the engine names the repositories, the socket and the program", () => {
  assert.deepEqual(Result.getOrThrow(readOperator(ENV)), {
    label: "iii",
    repositories: ["Ada/jobs"],
    socket: "/run/x/c.sock",
    vm: ["sudo", "-n", "/opt/vm", "run"],
  });
});

test("what is missing or does not read is named, never its value", () => {
  for (const [name, value, words] of [
    ["GITHUB_RUNNER_REPOSITORIES", "{", "does not read"],
    ["GITHUB_RUNNER_REPOSITORIES", '{"jobs": 1}', "does not read"],
    ["GITHUB_RUNNER_REPOSITORIES", '{"Ada/jobs": "4711"}', "does not read"],
    ["GITHUB_RUNNER_REPOSITORIES", undefined, "is not set"],
    ["GITHUB_RUNNER_VM", "sudo rm", "does not read"],
    ["GITHUB_RUNNER_VM", "[]", "does not read"],
    ["GITHUB_RUNNER_LABEL", "a b", "does not read"],
    ["GITHUB_RUNNER_SOCKET", " ", "is not set"],
  ] as const) {
    assert.deepEqual(
      Option.getOrThrow(
        Result.getFailure(readOperator({ ...ENV, [name]: value }))
      ),
      { problem: `${name} ${words}` }
    );
  }
});
