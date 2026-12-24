// What becomes of a key when its account is removed (src/kept-keys.ts): one connect kept from a
// paste is deleted, now or at a later check, and never one a person keeps or an account holds.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit } from "effect";
import { call, CurrentInvocation } from "iii-effect";
import { stateList, stateSet, stateSwap, stateTake } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { accountsOf } from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import {
  checkAccountsLive,
  checkDueLive,
  removeAccountLive,
  renameAccountLive,
} from "../src/functions.ts";
import { markLeaving, sweepLeaving } from "../src/kept-keys.ts";
import { bindings, bindKey } from "../src/key-bindings-store.ts";
import { destinationsOf } from "../src/key-bindings.ts";
import { linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import { asAccount, makeWorld, open } from "./harness.ts";
import type { Intercept } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
provider.keys.set("k-ada", { email: "ada@example.com", id: "u-ada" });
provider.keys.set("k-ada-two", { email: "ada@example.com", id: "u-ada" });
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

const world = async (intercept?: Intercept) => {
  const made = makeWorld({}, intercept);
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
  // The later check is the schedule's: its target takes a tick as the engine delivers it, whole.
  await run(
    checkDueLive.run(
      {
        activation_id: "a-1",
        duration_ms: 1,
        function_id: "cron::on-tick",
        input: {
          actual_time: "2026-12-24T09:00:00Z",
          expression: "0 */10 * * * *",
          scheduled_time: "2026-12-24T09:00:00Z",
        },
        invocation_id: "i-1",
        namespace: "default",
        observer_id: "o-1",
        started_at_ms: 1,
        status: "success",
      },
      () => Effect.undefined
    )
  );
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

/** Whether a call to the state worker is about this scope. */
const about = (asked: Parameters<Intercept>[0], scope: string) =>
  JSON.stringify(asked).includes(`"${scope}"`);

/** Whether a call writes a record, rather than reading or taking it. */
const writesAccount = (asked: Parameters<Intercept>[0]) =>
  asked.functionId === stateSwap.id || asked.functionId === stateSet.id;

const replace = (account: string, key: string) =>
  linkNewKeyLive.handler({ account, key, service: "notes" });

test("a connect that stops right after the account went deletes its key at the next check", async () => {
  let stops = false;
  const { made, paste, run } = await world((asked, proceed) =>
    stops &&
    asked.functionId === stateTake.id &&
    about(asked, "connect.accounts")
      ? proceed.pipe(Effect.andThen(Effect.die(new Error("stopped"))))
      : proceed
  );
  const { account, name } = await paste("k-ada");
  stops = true;
  const stopped = await run(
    Effect.exit(removeAccountLive.handler({ account, service: "notes" }))
  );
  assert.ok(Exit.isFailure(stopped));
  assert.deepEqual(made.records("connect.accounts"), []);
  assert.equal(made.secrets.get(name), "k-ada");
  stops = false;
  await run(checkAccountsLive.handler({}));
  assert.equal(made.secrets.has(name), false);
});

test("Replace key holds even when the old key's end fails, and a later check ends it", async () => {
  let away = false;
  const { made, paste, records, run } = await world((asked, proceed) =>
    away && asked.functionId === stateSwap.id && about(asked, "leaving")
      ? Effect.die(new Error("state away"))
      : proceed
  );
  const { account, name } = await paste("k-ada");
  made.refuseRemoves.add(name);
  await run(replace(account, "k-ada-two"));
  assert.equal(made.secrets.get(name), "k-ada");
  made.refuseRemoves.clear();
  await run(checkAccountsLive.handler({}));
  assert.deepEqual([...made.secrets.values()], ["k-ada-two"]);
  // With no mark to be had the account still gets its key; the old one stays, and the log says so.
  away = true;
  await run(replace(account, "k-ada"));
  assert.deepEqual([...made.secrets.values()].toSorted(), [
    "k-ada",
    "k-ada-two",
  ]);
  const held = await records();
  assert.equal(held.length, 2);
});

test("a key that replaces nothing leaves the one before, unmarked", async () => {
  const { made, paste, records, run } = await world();
  const { account, name } = await paste("k-ada");
  const refused = await run(Effect.exit(replace(account, "k-grace")));
  assert.ok(Exit.isFailure(refused), "it is another person's");
  assert.deepEqual([...made.secrets.keys()], [name]);
  const [record] = await records();
  assert.equal(record?.leaving, undefined);
});

test("a key another worker may read stays", async () => {
  const { made, paste, records, remove, run } = await world();
  const { account, name } = await paste("k-ada");
  made.readersOf.set(name, ["reports"]);
  assert.equal(await remove(account), "kept");
  await run(checkAccountsLive.handler({}));
  assert.equal(made.secrets.get(name), "k-ada");
  const [record] = await records();
  assert.equal(record?.leaving, undefined);
});

test("no key is deleted while an account's record does not read: it could hold it", async () => {
  const { made, paste, remove, run } = await world();
  const { account, name } = await paste("k-ada");
  const at = { key: "notes|newer", scope: "connect.accounts" };
  await run(call(stateSet, { ...at, value: { written_by: "a newer one" } }));
  assert.equal(await remove(account), "later");
  await run(checkAccountsLive.handler({}));
  assert.equal(made.secrets.get(name), "k-ada");
  // One being taken is none, even if its taker stopped before it was gone.
  await run(call(stateSet, { ...at, value: { taken: true } }));
  await run(checkAccountsLive.handler({}));
  assert.equal(made.secrets.has(name), false);
});

test("Remove and Replace key at once leave no key behind, whichever comes first", async () => {
  for (const first of ["remove", "replace"]) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { made, paste, run } = await world();
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { account } = await paste("k-ada");
    // Whoever waits comes second: the other has the suite's lock by then.
    const second = Effect.delay("20 millis");
    const pasted = Effect.exit(replace(account, "k-ada-two"));
    const removed = Effect.exit(
      removeAccountLive.handler({ account, service: "notes" })
    );
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const [replacement, removal] = await run(
      Effect.all(
        first === "remove"
          ? [second(pasted), removed]
          : [pasted, second(removed)],
        { concurrency: "unbounded" }
      )
    );
    assert.ok(Exit.isSuccess(removal), first);
    // Only a replacement that came first can have worked.
    assert.equal(Exit.isSuccess(replacement), first === "replace");
    assert.deepEqual([...made.secrets.keys()], [], first);
  }
});

test("an account renamed while its key is replaced holds a key that is there", async () => {
  // The rename starts while the new key's account is being written, which waits long enough for it.
  const writing = Deferred.makeUnsafe<null>();
  let slow = false;
  const { made, paste, run } = await world((asked, proceed) =>
    slow && about(asked, "connect.accounts") && writesAccount(asked)
      ? Deferred.succeed(writing, null).pipe(
          Effect.andThen(Effect.sleep("150 millis")),
          Effect.andThen(proceed)
        )
      : proceed
  );
  const { account } = await paste("k-ada");
  slow = true;
  await run(
    Effect.all(
      [
        replace(account, "k-ada-two"),
        Deferred.await(writing).pipe(
          Effect.andThen(
            renameAccountLive.handler({ account, service: "notes", to: "work" })
          )
        ),
      ],
      { concurrency: "unbounded" }
    )
  );
  const [record, ...others] = await run(accountsOf("notes"));
  assert.equal(record?.account, "work");
  assert.deepEqual(others, []);
  assert.deepEqual(
    [...made.secrets.keys()].map((name) => `secret://${name}`),
    [record?.secret]
  );
});

test("a check in the middle of a removal waits, so a key that is to go keeps its mark", async () => {
  const removing = Deferred.makeUnsafe<null>();
  let slow = false;
  const { made, paste, run } = await world((asked, proceed) =>
    slow &&
    about(asked, "connect.accounts") &&
    asked.functionId === stateTake.id
      ? Deferred.succeed(removing, null).pipe(
          Effect.andThen(Effect.sleep("150 millis")),
          Effect.andThen(proceed)
        )
      : proceed
  );
  const { account, name } = await paste("k-ada");
  made.refuseRemoves.add(name);
  slow = true;
  const [gone] = await run(
    Effect.all(
      [
        removeAccountLive.handler({ account, service: "notes" }),
        Deferred.await(removing).pipe(Effect.andThen(sweepLeaving)),
      ],
      { concurrency: "unbounded" }
    )
  );
  assert.equal(gone.key, "later");
  made.refuseRemoves.clear();
  await run(sweepLeaving);
  assert.equal(made.secrets.has(name), false);
});

test("a key of the person's that is not in the store any more is not said to stay", async () => {
  const { made, remove, run } = await world();
  made.secrets.set("MINE", "k-ada");
  await run(bindKey("MINE", "notes", undefined, destinationsOf(notes)));
  await run(
    linkKeyLive.handler({
      account: "ada",
      secret: "secret://MINE",
      service: "notes",
    })
  );
  made.secrets.delete("MINE");
  assert.equal(await remove("ada"), "deleted");
});

test("an app's client secret and a name still being stored are never marked", async () => {
  const { run } = await world();
  const others = [
    { kept: true, purpose: "client", service: "notes" },
    { kept: true, pending: true, service: "notes" },
  ] as const;
  for (const [at, binding] of others.entries()) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await run(bindings.set(`OTHER_${at}`, binding));
    // eslint-disable-next-line no-await-in-loop -- one after the other
    assert.equal(await run(markLeaving(`secret://OTHER_${at}`)), false);
  }
});

test("keys that cannot be looked for never stop the check of the accounts", async () => {
  let away = false;
  const { paste, run } = await world((asked, proceed) =>
    away &&
    asked.functionId === stateList.id &&
    about(asked, "connect.key-bindings")
      ? Effect.die(new Error("state away"))
      : proceed
  );
  await paste("k-ada");
  away = true;
  await run(checkAccountsLive.handler({}));
});
