import assert from "node:assert/strict";

import { Cause, Effect, Exit, Option, Schema } from "effect";
import { call, CallFailed } from "iii-effect";
import { stateGet, stateSet, stateSwap } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { keyOf, services, setDefault, storedAccount } from "../src/accounts.ts";
import { getAccountLive } from "../src/functions.ts";
import {
  accountKey,
  stepAccounts,
  stepServices,
} from "../src/steps-records.ts";
import { makeWorld, open, PUBLIC_URL } from "./harness.ts";
import type { Intercept } from "./harness.ts";
import { NAME, SERVICE, WORKER } from "./steps-stand-in.ts";

const member = "chat-mail";
const slot = { key: keyOf(SERVICE, "old"), scope: "connect.accounts" };
const atOld = Schema.is(
  Schema.Struct({
    key: Schema.Literal(slot.key),
    scope: Schema.Literal(slot.scope),
  })
);
const old = {
  account: "old",
  connected_at: "2026-01-01T00:00:00.000Z",
  identity: { id: "ordinary", name: "Ordinary" },
  scopes: [],
  service: SERVICE,
  status: "connected",
};

const mixed = async (intercept: Intercept) => {
  const world = makeWorld({}, intercept);
  const { run, close } = open(world);
  onTestFinished(close);
  const seeded = await run(
    Effect.gen(function* seed() {
      yield* stepServices.set(SERVICE, {
        id: SERVICE,
        kept: "on_machine",
        name: NAME,
        worker: WORKER,
      });
      yield* services.set(member, {
        api: { base_url: "https://api.example.com" },
        auth: { in: "header", name: "x-api-key", type: "api_key" },
        id: member,
        name: "Mail",
        suite: { id: SERVICE, name: NAME },
      });
      yield* stepAccounts.set(accountKey(SERVICE, "main"), {
        account: "main",
        connected_at: old.connected_at,
        identity: { id: "worker", name: "Worker" },
        service: SERVICE,
        status: "connected",
      });
      // A record saved before account ids existed gets one on its first read.
      yield* call(stateSet, { ...slot, value: old });
      yield* setDefault(SERVICE, "old");
    })
  );
  assert.ok(Exit.isSuccess(seeded), String(seeded));
  return { run, world };
};

test.each([stateSwap.id, stateGet.id])(
  "a failed %s on an ordinary account in a mixed suite remains a storage failure",
  async (functionId) => {
    const timeout = new CallFailed({
      code: "TIMEOUT",
      functionId,
      message: "state did not answer",
    });
    let down = true;
    const { run, world } = await mixed((asked, proceed) =>
      down && asked.functionId === functionId && atOld(asked.payload)
        ? Effect.fail(timeout)
        : proceed
    );
    const failures = await Promise.all([
      run(getAccountLive.handler({ service: SERVICE, account: "old" })),
      run(getAccountLive.handler({ service: member })),
    ]);
    for (const failed of failures) {
      assert.ok(Exit.isFailure(failed), String(failed));
      assert.ok(Cause.hasDies(failed.cause));
      assert.equal(Cause.squash(failed.cause), timeout);
    }
    assert.deepEqual(world.records("connect.accounts"), [old]);
    down = false;
    const recovered = await run(getAccountLive.handler({ service: member }));
    assert.ok(Exit.isSuccess(recovered), String(recovered));
    assert.equal(recovered.value.account, "old");
    assert.ok(recovered.value.account_id !== undefined);
    const written = await run(
      storedAccount({ account: "old", service: SERVICE })
    );
    assert.ok(Exit.isSuccess(written), String(written));
    const statusId = Option.getOrUndefined(written.value)?.status_id;
    assert.ok(statusId !== undefined);
    assert.deepEqual(world.records("connect.accounts"), [
      {
        ...old,
        account_id: recovered.value.account_id,
        status_id: statusId,
      },
    ]);
  }
);

test.each([SERVICE, member])(
  "an ordinary account removed during get keeps the mixed suite's missing-account response via %s",
  async (service) => {
    let isThere = true;
    const { run, world } = await mixed((asked, proceed) => {
      if (isThere && asked.functionId === stateGet.id && atOld(asked.payload)) {
        isThere = false;
        world.changeAccount(SERVICE, "old", (): undefined => undefined);
      }
      return proceed;
    });
    const missing = await run(
      Effect.flip(getAccountLive.handler({ account: "old", service }))
    );
    assert.ok(Exit.isSuccess(missing), String(missing));
    const failure = missing.value;
    assert.equal(failure._tag, "AccountNotFound");
    assert.equal(failure.account, "old");
    assert.equal(failure.service, SERVICE);
    assert.deepEqual(failure.available, ["main", "old"]);
    assert.deepEqual(world.records("connect.accounts"), []);
    if (service === member) {
      assert.ok("sign_in_url" in failure);
      assert.equal(
        failure.sign_in_url,
        `${PUBLIC_URL}/connect/start?service=${member}&account=old`
      );
    } else {
      assert.ok(!("sign_in_url" in failure));
      assert.match(failure.message, /the Connections page in iii's console/u);
    }
  }
);
