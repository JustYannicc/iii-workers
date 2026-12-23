// What becomes of a key when its account is removed (src/kept-keys.ts): one connect kept from a
// paste is deleted, now or at a later check, and never one a person keeps or an account holds.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { Service } from "../src/contracts.ts";
import { checkAccountsLive, removeAccountLive } from "../src/functions.ts";
import { markLeaving } from "../src/kept-keys.ts";
import { bindings, bindKey } from "../src/key-bindings-store.ts";
import { destinationsOf } from "../src/key-bindings.ts";
import { linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import { asAccount, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
provider.keys.set("k-ada", { email: "ada@example.com", id: "u-ada" });
provider.keys.set("k-grace", { email: "grace@example.com", id: "u-grace" });

const notes: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};

const register = registerServiceLive.handler(notes).pipe(
  Effect.provideService(CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker: "notes" },
    functionId: "connect::services::register",
    invocationId: "test",
    within: undefined,
  })
);

type Env =
  Parameters<ReturnType<typeof open>["run"]>[0] extends Effect.Effect<
    unknown,
    unknown,
    infer R
  >
    ? R
    : never;

const world = async () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  const run = async <A, E>(effect: Effect.Effect<A, E, Env>) => {
    const exit = await opened.run(effect);
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  await run(register);
  const paste = async (key: string) => {
    const { account } = await run(
      linkNewKeyLive
        .handler({ key, service: "notes" })
        .pipe(Effect.flatMap(asAccount))
    );
    const name = nameOf(key);
    assert.ok(name !== undefined, "the key is in the store");
    return { account, name };
  };
  const nameOf = (key: string) =>
    [...made.secrets].find(([, value]) => value === key)?.[0];
  /** Removes the account: what became of its key. */
  const remove = async (account: string) => {
    const { key } = await run(
      removeAccountLive.handler({ account, service: "notes" })
    );
    return key;
  };
  const records = async () => await run(bindings.list);
  return { made, paste, records, remove, run };
};

test("removing an account deletes the key connect kept from its paste, and no other account's", async () => {
  const { made, paste, records, remove } = await world();
  const ada = await paste("k-ada");
  const grace = await paste("k-grace");
  assert.equal(await remove(ada.account), "deleted");
  assert.equal(made.secrets.has(ada.name), false);
  assert.equal(made.secrets.get(grace.name), "k-grace");
  const left = await records();
  assert.equal(left.length, 1);
});

test("a key the person keeps in the store stays there, and the answer says so", async () => {
  const { made, remove, run } = await world();
  made.secrets.set("NOTES_KEY_ABCDEF12", "k-ada");
  await run(
    bindKey("NOTES_KEY_ABCDEF12", "notes", undefined, destinationsOf(notes))
  );
  await run(
    linkKeyLive.handler({
      account: "ada",
      secret: "secret://NOTES_KEY_ABCDEF12",
      service: "notes",
    })
  );
  assert.equal(await remove("ada"), "kept");
  await run(checkAccountsLive.handler({}));
  assert.equal(made.secrets.get("NOTES_KEY_ABCDEF12"), "k-ada");
});

test("a key the store would not delete goes at a later check, and is connected nowhere until then", async () => {
  const { made, paste, records, remove, run } = await world();
  const { account, name } = await paste("k-ada");
  made.refuseRemoves.add(name);
  assert.equal(await remove(account), "later");
  assert.deepEqual(made.records("connect.accounts"), []);
  await run(checkAccountsLive.handler({}));
  assert.equal(made.secrets.get(name), "k-ada");
  const again = await run(
    Effect.exit(
      linkKeyLive.handler({
        account: "ada",
        secret: `secret://${name}`,
        service: "notes",
      })
    )
  );
  assert.ok(Exit.isFailure(again), "a key that is to go is linked by nobody");
  made.refuseRemoves.clear();
  await run(checkAccountsLive.handler({}));
  assert.equal(made.secrets.has(name), false);
  assert.deepEqual(await records(), []);
});

test("a key marked to go whose account is still there stays, and works on", async () => {
  const { made, paste, records, remove, run } = await world();
  const { account, name } = await paste("k-ada");
  // As when connect stopped, or the state worker did, before the account was removed.
  await run(markLeaving(`secret://${name}`));
  await run(checkAccountsLive.handler({}));
  assert.equal(made.secrets.get(name), "k-ada");
  const [record] = await records();
  assert.equal(record?.leaving, undefined);
  assert.equal(record?.kept, true);
  assert.equal(await remove(account), "deleted");
});

test("a key that is gone from the store already counts as deleted", async () => {
  const { made, paste, records, remove } = await world();
  const { account, name } = await paste("k-ada");
  made.secrets.delete(name);
  made.refuseRemoves.add(name);
  assert.equal(await remove(account), "deleted");
  assert.deepEqual(await records(), []);
});
