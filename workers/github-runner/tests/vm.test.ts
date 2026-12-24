// The program that makes a machine: what it is given, and what its exit code means.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";

import { Effect, Fiber, Redacted } from "effect";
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
    ["exit 0", "ran"],
    ["exit 75", "later"],
    ["exit 1", "failed"],
    ["kill -9 $$", "failed"],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const vm = await program(script);
    // eslint-disable-next-line no-await-in-loop -- one after the other
    assert.equal(await Effect.runPromise(run(vm.command)), ended);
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
  assert.equal(await Effect.runPromise(run(["/nowhere/at/all"])), "failed");
});

test("stopping the worker tells the program, and waits until it has cleared up", async () => {
  const vm = await program(
    'trap \'touch "$(dirname "$0")/cleared"; exit 143\' TERM\ntouch "$(dirname "$0")/up"\nwhile :; do sleep 0.1; done'
  );
  await Effect.runPromise(
    Effect.gen(function* stopped() {
      const fiber = yield* Effect.forkChild(run(vm.command));
      yield* waitFor("the program", () =>
        existsSync(path.join(vm.folder, "up"))
      );
      yield* Fiber.interrupt(fiber);
    })
  );
  assert.ok(existsSync(path.join(vm.folder, "cleared")));
});

const ENV = {
  GITHUB_RUNNER_REPOSITORIES: '{"Ada/jobs": 4711}',
  GITHUB_RUNNER_SOCKET: "/run/x/c.sock",
  GITHUB_RUNNER_VM: '["sudo", "-n", "/opt/vm", "run"]',
};

test("whoever runs the engine names the repositories, the socket and the program", () => {
  assert.deepEqual(readOperator(ENV), {
    label: "iii",
    repositories: ["Ada/jobs"],
    socket: "/run/x/c.sock",
    vm: ["sudo", "-n", "/opt/vm", "run"],
  });
  for (const [name, value] of [
    ["GITHUB_RUNNER_REPOSITORIES", "{"],
    ["GITHUB_RUNNER_REPOSITORIES", '{"jobs": 1}'],
    ["GITHUB_RUNNER_REPOSITORIES", '{"Ada/jobs": "4711"}'],
    ["GITHUB_RUNNER_VM", "sudo rm"],
    ["GITHUB_RUNNER_VM", "[]"],
    ["GITHUB_RUNNER_LABEL", "a b"],
  ] as const) {
    assert.throws(() => readOperator({ ...ENV, [name]: value }), {
      message: `${name} does not read`,
    });
  }
  assert.throws(
    () => readOperator({ ...ENV, GITHUB_RUNNER_SOCKET: undefined }),
    { message: "GITHUB_RUNNER_SOCKET is not set" }
  );
});
