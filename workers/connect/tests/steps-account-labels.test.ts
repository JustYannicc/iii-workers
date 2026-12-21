import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { saveAccount, services, setDefault } from "../src/accounts.ts";
import { getAccount, isServiceAccount } from "../src/contracts.ts";
import { accountKey, stepAccounts } from "../src/steps-records.ts";
import { PUBLIC_URL } from "./harness.ts";
import { IDENTITY, NAME, SERVICE } from "./steps-stand-in.ts";
import { stepsWorld } from "./steps-world.ts";

const member = "chat-mail";
const workerAccount = (account: string) =>
  stepAccounts.set(accountKey(SERVICE, account), {
    account,
    connected_at: "2025-01-01T00:00:00.000Z",
    identity: IDENTITY,
    service: SERVICE,
    status: "connected",
  });

const success = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const withOlderLabel = async () => {
  const steps = stepsWorld();
  onTestFinished(steps.close);
  success(
    await steps.run(
      services.set(member, {
        api: { base_url: "https://api.example.com" },
        auth: { in: "header", name: "x-api-key", type: "api_key" },
        id: member,
        name: "Mail",
        suite: { id: SERVICE, name: NAME },
      })
    )
  );
  success(await steps.run(workerAccount("Main")));
  const missing = async (input: typeof getAccount.input.Type) => {
    const failure = success(
      await steps.run(Effect.flip(call(getAccount, input)))
    );
    assert.equal(failure._tag, "AccountNotFound", failure.message);
    assert.ok(getAccount.error);
    const encoded = Schema.encodeSync(getAccount.error)(failure);
    assert.doesNotMatch(JSON.stringify([encoded, failure.message]), /Main/u);
    return failure;
  };
  const read = async (input: typeof getAccount.input.Type) => {
    const row = success(await steps.run(call(getAccount, input)));
    assert.deepEqual(Schema.encodeSync(getAccount.output)(row), row);
    return row;
  };
  return { missing, read, steps };
};

test("a sole older label keeps the worker and member missing-account guidance", async () => {
  const { missing, steps } = await withOlderLabel();
  const before = structuredClone(steps.world.records("connect.step-accounts"));
  const direct = await missing({ service: SERVICE });
  assert.deepEqual(direct.available, []);
  assert.ok(!("sign_in_url" in direct));
  assert.match(direct.message, /the Connections page in iii's console/u);
  const via = await missing({ service: member });
  assert.deepEqual(via.available, []);
  assert.ok("sign_in_url" in via);
  assert.equal(
    via.sign_in_url,
    `${PUBLIC_URL}/connect/start?service=${member}&account=main`
  );
  assert.deepEqual(steps.world.records("connect.step-accounts"), before);
});

test.each([SERVICE, member])(
  "an older label never promotes the only usable account or appears in choices for %s",
  async (service) => {
    const { missing, read, steps } = await withOlderLabel();
    success(await steps.run(workerAccount("main")));
    const ambiguous = await missing({ service });
    assert.deepEqual(ambiguous.available, ["main"]);
    const worker = await read({ service, account: "main" });
    assert.deepEqual(worker, {
      account: "main",
      display_name: "main",
      service: SERVICE,
      status: "connected",
    });

    success(
      await steps.run(
        saveAccount({
          account: "alpha",
          connected_at: "2026-01-01T00:00:00.000Z",
          identity: { id: "ordinary", name: "Ordinary" },
          scopes: [],
          service: SERVICE,
          status: "connected",
        })
      )
    );
    const absent = await missing({ service, account: "other" });
    assert.deepEqual(absent.available, ["alpha", "main"]);
    assert.equal(absent.account, "other");
    const ordinary = await read({ service, account: "alpha" });
    assert.ok(isServiceAccount(ordinary));
    assert.equal(ordinary.identity.id, "ordinary");
    assert.equal(ordinary.default, false);
    const stored = () => [
      steps.world.records("connect.step-accounts"),
      steps.world.records("connect.accounts"),
      steps.world.records("connect.defaults"),
    ];
    const choose = async (expected: typeof getAccount.output.Type) => {
      success(await steps.run(setDefault(SERVICE, expected.account)));
      const before = structuredClone(stored());
      assert.deepEqual(await read({ service }), expected);
      assert.deepEqual(stored(), before);
    };
    await choose({ ...ordinary, default: true });
    await choose(worker);
  }
);
