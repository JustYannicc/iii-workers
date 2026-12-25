import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type {
  Service,
  ServiceDescription,
  StepsDescription,
} from "../src/contracts.ts";
import { recordedOwnerOf } from "../src/service-owners.ts";
import { registerServiceLive } from "../src/services.ts";
import { makeWorld, open } from "./harness.ts";

const mail: Service = {
  api: { base_url: "http://127.0.0.1" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "office-mail",
  name: "Mail",
  suite: { id: "office", name: "Office" },
};
const calendar: Service = { ...mail, id: "office-calendar", name: "Calendar" };
const steps: StepsDescription = {
  auth: { kept: "on_machine", type: "worker_steps" },
  id: "office",
  name: "Office Chat",
};

const register = (description: ServiceDescription) =>
  registerServiceLive.handler(description).pipe(
    Effect.provideService(CurrentInvocation, {
      caller: {
        function: undefined,
        invocation: undefined,
        worker: description.id,
      },
      functionId: "connect::services::register",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    })
  );

const registry = () => {
  const world = makeWorld();
  const { close, run } = open(world);
  onTestFinished(close);
  return { run, world };
};

test("a new steps service cannot claim a suite id held only by a member", async () => {
  const { run, world } = registry();
  const first = await run(register(mail));
  assert.ok(Exit.isSuccess(first), String(first));
  const before = world.records("connect.services");

  const refused = await run(register(steps));
  assert.ok(Exit.isFailure(refused), String(refused));
  assert.match(
    String(refused.cause),
    /already registered with a sign-in connect keeps/u
  );
  assert.deepEqual(world.records("connect.services"), before);
  assert.deepEqual(world.records("connect.step-services"), []);
  const owner = await run(recordedOwnerOf("office"));
  assert.ok(Exit.isSuccess(owner) && Option.isNone(owner.value));

  const joined = await run(register(calendar));
  assert.ok(Exit.isSuccess(joined), String(joined));
});

test("a steps service can share a suite's display name under a different id", async () => {
  const { run } = registry();
  const first = await run(register(mail));
  assert.ok(Exit.isSuccess(first), String(first));
  const other = await run(
    register({ ...steps, id: "office-chat", name: "Office" })
  );
  assert.ok(Exit.isSuccess(other), String(other));
});

test("a suite can form after a steps registration and the steps service can register again", async () => {
  const { run } = registry();
  const result = await run(
    Effect.forEach([steps, mail, calendar, steps], register)
  );
  assert.ok(Exit.isSuccess(result), String(result));
});
