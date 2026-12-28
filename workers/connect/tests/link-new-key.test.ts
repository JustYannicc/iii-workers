// A key given on the Connections page in one step: connect keeps it, checks it with the service and
// connects the account named for whom the service says the key is. A key that does not connect
// leaves nothing in the store, a key saved earlier and never connected is connected as it is, and
// one key turns on every key service of the suite its worker registered.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Layer, Option, Result } from "effect";
import type { WideEvent } from "evlog";
import { call, CurrentInvocation, eventText, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { services, storedAccount, updateAccount } from "../src/accounts.ts";
import { checkAccount, checkAll, recoverKeys } from "../src/check.ts";
import { linkNewKey } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { savedKeyName, destinationsOf } from "../src/key-bindings.ts";
import { link, linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { asAccount, makeWorld, open } from "./harness.ts";
import { recordingTracer } from "./listed-world.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
/** Another service's API, at an address of its own. */
const elsewhere = await startProvider();

/** A key service whose key says whose it is. */
const notes: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};

/** Call as this worker, as the engine names a caller. */
const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

const world = () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

test("a pasted key is kept, checked and connected, named for whom the service says it is", async () => {
  provider.keys.set("k-ada", { email: "ada@example.com", id: "u-ada" });
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* oneStep() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      return yield* linkNewKeyLive
        .handler({ key: "k-ada", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.account, "ada-example-com");
  assert.equal(exit.value.identity.name, "ada@example.com");
  const kept = [...made.secrets.entries()].find(
    ([, value]) => value === "k-ada"
  );
  assert.ok(kept, "the key is in the store");
  assert.match(kept[0], /^NOTES_KEY_/u);
});

test("a key the service does not take leaves nothing in the store", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* refused() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      return yield* linkNewKeyLive
        .handler({ key: "k-nobody", service: "notes" })
        .pipe(Effect.exit);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isFailure(exit.value));
  assert.equal(
    [...made.secrets.values()].includes("k-nobody"),
    false,
    "a key that did not connect is taken out again"
  );
});

test("a key saved on the page before and never connected is offered, and connected in one step", async () => {
  provider.keys.set("k-saved", { email: "grace@example.com", id: "u-grace" });
  const { made, run } = world();
  made.secrets.set(savedKeyName("notes"), "k-saved");
  const exit = await run(
    Effect.gen(function* savedKey() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      const before = yield* listServicesLive.handler({});
      // Only the secret store knows of a saved key, so a list that does not ask it says nothing.
      const unasked = yield* listServicesLive.handler({ delivery: false });
      const linked = yield* linkNewKeyLive
        .handler({ service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      const after = yield* listServicesLive.handler({});
      return { after, before, linked, unasked };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const offered = (list: typeof exit.value.before) =>
    list.services.find((each) => each.id === "notes")?.saved_key;
  assert.equal(offered(exit.value.before), true);
  assert.equal(offered(exit.value.unasked), undefined);
  assert.equal(exit.value.linked.account, "grace-example-com");
  assert.equal(offered(exit.value.after), undefined);
});

test("one key turns on every key service of the suite its worker registered, and none another worker put there", async () => {
  provider.keys.set("k-maps", { email: "maps@example.com", id: "u-maps" });
  const suite = { id: "maps", name: "Maps" };
  const member = (id: string): Service => ({ ...notes, id, name: id, suite });
  const { run } = world();
  const exit = await run(
    Effect.gen(function* together() {
      yield* registerServiceLive
        .handler(member("maps-places"))
        .pipe(asWorker("maps"));
      yield* registerServiceLive
        .handler(member("maps-routes"))
        .pipe(asWorker("maps"));
      yield* registerServiceLive
        .handler(member("maps-sneak"))
        .pipe(asWorker("gateway"));
      return yield* linkNewKeyLive
        .handler({ key: "k-maps", service: "maps-places" })
        .pipe(Effect.flatMap(asAccount));
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual([...exit.value.services].toSorted(), [
    "maps-places",
    "maps-routes",
  ]);
});

const atlas = { id: "atlas", name: "Atlas" };
const atlasMember = (id: string): Service => ({
  ...notes,
  id,
  name: id,
  suite: atlas,
});
/** An account of three services on one key, of which the person left some out. */
const withLeftOut = Effect.fnUntraced(function* withLeftOut(
  leftOut: readonly string[]
) {
  for (const id of ["atlas-find", "atlas-route", "atlas-sky"]) {
    yield* registerServiceLive.handler(atlasMember(id)).pipe(asWorker("atlas"));
  }
  const { account } = yield* linkNewKeyLive
    .handler({ key: "k-atlas", service: "atlas-find" })
    .pipe(Effect.flatMap(asAccount));
  yield* leaveOutServicesLive.handler({
    account,
    left_out: leftOut,
    service: "atlas",
  });
  return account;
});

test.each([
  ["another service than the one named", "atlas-sky"],
  ["the service named", "atlas-find"],
])(
  "a new key for an account turns on nothing the person left out: %s",
  async (_what, out) => {
    const who = { email: "atlas@example.com", id: "u-atlas" };
    provider.keys.set("k-atlas", who);
    provider.keys.set("k-atlas-new", who);
    const { run } = world();
    const exit = await run(
      Effect.gen(function* replaced() {
        const account = yield* withLeftOut([out]);
        return yield* linkNewKeyLive
          .handler({ account, key: "k-atlas-new", service: "atlas-find" })
          .pipe(Effect.flatMap(asAccount));
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(
      [...exit.value.services].toSorted(),
      ["atlas-find", "atlas-route", "atlas-sky"].filter((id) => id !== out)
    );
    assert.deepEqual(exit.value.left_out, [out]);
  }
);

test("a key linked for a service the person left out turns on that one alone of them", async () => {
  provider.keys.set("k-atlas", { email: "atlas@example.com", id: "u-atlas" });
  const { made, run } = world();
  const name = savedKeyName("atlas-sky");
  made.secrets.set(name, "k-atlas");
  const exit = await run(
    Effect.gen(function* linked() {
      const account = yield* withLeftOut(["atlas-route", "atlas-sky"]);
      return yield* link({
        account,
        secret: `secret://${name}`,
        service: "atlas-sky",
      });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual([...exit.value.services].toSorted(), [
    "atlas-find",
    "atlas-sky",
  ]);
  assert.deepEqual(exit.value.left_out, ["atlas-route"]);
});

/** The account's record, as connect keeps it. */
const recordOf = (account: string) =>
  storedAccount({ account, service: "atlas" }).pipe(
    Effect.map(Option.getOrUndefined)
  );

const ADA = { email: "atlas@example.com", id: "u-atlas" };

test("a new key is checked with the service it names, and leaves that one off where the person left it out", async () => {
  provider.keys.set("k-atlas", ADA);
  provider.keys.set("k-atlas-new", ADA);
  provider.keys.set("k-bob", { email: "bob@example.com", id: "u-bob" });
  const { run } = world();
  const { identity: _who, ...silent } = atlasMember("atlas-route");
  const exit = await run(
    Effect.gen(function* checkedAtNamed() {
      yield* registerServiceLive
        .handler(atlasMember("atlas-find"))
        .pipe(asWorker("atlas"));
      // Cannot say whose a key is, nor whether it works.
      yield* registerServiceLive.handler(silent).pipe(asWorker("atlas"));
      const { account } = yield* linkNewKeyLive
        .handler({ key: "k-atlas", service: "atlas-find" })
        .pipe(Effect.flatMap(asAccount));
      yield* leaveOutServicesLive.handler({
        account,
        left_out: ["atlas-find"],
        service: "atlas",
      });
      const before = yield* recordOf(account);
      const replaceWith = (key: string) =>
        linkNewKeyLive.handler({ account, key, service: "atlas-find" });
      const bobs = yield* replaceWith("k-bob").pipe(Effect.flip);
      const mistyped = yield* replaceWith("k-typo").pipe(Effect.flip);
      const refused = yield* recordOf(account);
      yield* replaceWith("k-atlas-new");
      return {
        before,
        refused,
        replaced: yield* recordOf(account),
        why: [bobs, mistyped],
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { before, refused, replaced, why } = exit.value;
  assert.deepEqual(
    why.map((each) =>
      each._tag === "SignInFailed" ? each.said?.id : each._tag
    ),
    ["keys.other-account", "keys.refused-401"]
  );
  assert.deepEqual(refused, before);
  assert.notEqual(replaced?.secret, before?.secret);
  assert.deepEqual(Object.keys(replaced?.on ?? {}), ["atlas-route"]);
  assert.deepEqual(replaced?.left_out, ["atlas-find"]);
  assert.deepEqual(replaced?.left_out_marks, before?.left_out_marks);
});

/** What came of replacing the key of an account of these services, the first of them left out. */
const replacedWithoutFirst = (
  members: readonly Service[],
  {
    key = "k-atlas-new",
    leftOut = ["atlas-find"],
  }: { readonly key?: string; readonly leftOut?: readonly string[] } = {}
) =>
  Effect.gen(function* replaced() {
    for (const member of members) {
      yield* registerServiceLive.handler(member).pipe(asWorker("atlas"));
    }
    const { account } = yield* linkNewKeyLive
      .handler({ key: "k-atlas", service: "atlas-find" })
      .pipe(Effect.flatMap(asAccount));
    yield* leaveOutServicesLive.handler({
      account,
      left_out: leftOut,
      service: "atlas",
    });
    const before = yield* recordOf(account);
    const answer = yield* linkNewKeyLive
      .handler({ account, key, service: "atlas-find" })
      .pipe(Effect.result);
    return { after: yield* recordOf(account), answer, before };
  });

test("when a new key ends is asked of the first service on that can say", async () => {
  const until = { ...ADA, expires_at: "2099-05-01" };
  provider.keys.set("k-atlas", until);
  provider.keys.set("k-atlas-new", until);
  const { run } = world();
  const exit = await run(
    replacedWithoutFirst([
      atlasMember("atlas-find"),
      atlasMember("atlas-route"),
      {
        ...atlasMember("atlas-sky"),
        auth: {
          ends: { field: "expires_at", path: "/api/me" },
          in: "header",
          name: "x-api-key",
          type: "api_key",
        },
      },
    ])
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(exit.value.after?.key_ends_at ?? "", /^2099-05-01/u);
});

/** A service that cannot say whose a key is, nor whether it works. */
const mute = (id: string): Service => {
  const { identity: _who, ...rest } = atlasMember(id);
  return rest;
};

/** One that can only show that a key works. */
const checks = (id: string): Service => {
  const member = mute(id);
  return { ...member, api: { ...member.api, check: { path: "/api/me" } } };
};

test("a mistyped key is refused also where only a service the person left out can tell", async () => {
  provider.keys.set("k-atlas", ADA);
  const { run } = world();
  const exit = await run(
    replacedWithoutFirst(
      [mute("atlas-find"), mute("atlas-route"), checks("atlas-sky")],
      { key: "k-typo", leftOut: ["atlas-sky"] }
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, answer, before } = exit.value;
  assert.ok(Result.isFailure(answer), "refused");
  assert.deepEqual(after, before);
});

test("an account whose new key left the service it names off passes its next check", async () => {
  provider.keys.set("k-atlas", ADA);
  provider.keys.set("k-atlas-new", ADA);
  const { run } = world();
  const { api } = notes;
  const sky = checks("atlas-sky");
  const exit = await run(
    Effect.gen(function* checkedAfter() {
      const { after } = yield* replacedWithoutFirst([
        {
          ...atlasMember("atlas-find"),
          identity: {
            id: "id",
            name: "email",
            url: new URL("/api/me", api.base_url).href,
          },
        },
        sky,
      ]);
      assert.ok(after !== undefined, "the account is there");
      return { after, checked: yield* checkAccount(sky, after) };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(Object.keys(exit.value.after.on ?? {}), ["atlas-sky"]);
  assert.equal(exit.value.checked, "connected");
});

test("a new key turns the service it names on again where nothing else on takes the same key", async () => {
  provider.keys.set("k-atlas", ADA);
  provider.keys.set("k-atlas-new", ADA);
  const { made, run } = world();
  const name = savedKeyName("atlas-other");
  made.secrets.set(name, "k-atlas");
  const exit = await run(
    Effect.gen(function* alone() {
      yield* registerServiceLive
        .handler(atlasMember("atlas-find"))
        .pipe(asWorker("atlas"));
      yield* registerServiceLive
        .handler(atlasMember("atlas-other"))
        .pipe(asWorker("other"));
      const { account } = yield* linkNewKeyLive
        .handler({ key: "k-atlas", service: "atlas-find" })
        .pipe(Effect.flatMap(asAccount));
      yield* link({
        account,
        secret: `secret://${name}`,
        service: "atlas-other",
      });
      yield* leaveOutServicesLive.handler({
        account,
        left_out: ["atlas-find"],
        service: "atlas",
      });
      yield* linkNewKeyLive.handler({
        account,
        key: "k-atlas-new",
        service: "atlas-find",
      });
      return yield* recordOf(account);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(Object.keys(exit.value?.on ?? {}).toSorted(), [
    "atlas-find",
    "atlas-other",
  ]);
  assert.equal(exit.value?.left_out, undefined);
});

test.each([
  ["stays off where it already agreed to", true],
  ["is turned on where it never agreed to", false],
])(
  "another worker's service is asked at the next check, and the one left out %s",
  async (_what, agreed) => {
    provider.keys.set("k-atlas", ADA);
    provider.keys.set("k-atlas-new", ADA);
    elsewhere.keys.set("k-atlas", ADA);
    const { made, run } = world();
    const name = savedKeyName("atlas-other");
    made.secrets.set(name, "k-atlas");
    const other = atlasMember("atlas-other");
    const url = new URL("/api/me", elsewhere.service.api.base_url).href;
    const exit = await run(
      Effect.gen(function* askedElsewhere() {
        for (const member of [atlasMember("atlas-find"), mute("atlas-sky")]) {
          yield* registerServiceLive.handler(member).pipe(asWorker("atlas"));
        }
        yield* registerServiceLive
          .handler(
            agreed
              ? other
              : { ...other, identity: { id: "id", name: "email", url } }
          )
          .pipe(asWorker("other"));
        const { account } = yield* linkNewKeyLive
          .handler({ key: "k-atlas", service: "atlas-find" })
          .pipe(Effect.flatMap(asAccount));
        yield* link({
          account,
          secret: `secret://${name}`,
          service: "atlas-other",
        });
        const paste = { account, key: "k-atlas-new", service: "atlas-find" };
        yield* linkNewKeyLive.handler(paste);
        yield* leaveOutServicesLive.handler({
          account,
          left_out: ["atlas-find"],
          service: "atlas",
        });
        yield* linkNewKeyLive.handler({ ...paste, key: "k-atlas" });
        return yield* recordOf(account);
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(
      Object.keys(exit.value?.on ?? {}).toSorted(),
      agreed
        ? ["atlas-other", "atlas-sky"]
        : ["atlas-find", "atlas-other", "atlas-sky"]
    );
  }
);

test("the service left out is turned on where the others say who is signed in at different addresses, so every check goes through", async () => {
  provider.keys.set("k-atlas", ADA);
  provider.keys.set("k-atlas-new", ADA);
  elsewhere.keys.set("k-atlas-new", ADA);
  const { run } = world();
  const url = new URL("/api/me", elsewhere.service.api.base_url).href;
  const exit = await run(
    Effect.gen(function* roundAfter() {
      // The scheduled round takes them as registered and Check now by id: they would ask others.
      const { after } = yield* replacedWithoutFirst([
        atlasMember("atlas-find"),
        {
          ...atlasMember("atlas-sky"),
          identity: { id: "id", name: "email", url },
        },
        atlasMember("atlas-route"),
      ]);
      yield* checkAll(true);
      return yield* recordOf(after?.account ?? "");
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value?.status, "connected");
  assert.ok(Object.hasOwn(exit.value.on ?? {}, "atlas-find"), "it is on");
});

test("another worker's service that moved since is none the next check can ask, so the one left out is turned on", async () => {
  provider.keys.set("k-atlas", ADA);
  provider.keys.set("k-atlas-new", ADA);
  const { made, run } = world();
  const name = savedKeyName("atlas-other");
  made.secrets.set(name, "k-atlas");
  const other = atlasMember("atlas-other");
  const exit = await run(
    Effect.gen(function* movedOther() {
      for (const member of [atlasMember("atlas-find"), mute("atlas-sky")]) {
        yield* registerServiceLive.handler(member).pipe(asWorker("atlas"));
      }
      yield* registerServiceLive.handler(other).pipe(asWorker("other"));
      const { account } = yield* linkNewKeyLive
        .handler({ key: "k-atlas", service: "atlas-find" })
        .pipe(Effect.flatMap(asAccount));
      yield* link({
        account,
        secret: `secret://${name}`,
        service: "atlas-other",
      });
      yield* leaveOutServicesLive.handler({
        account,
        left_out: ["atlas-find"],
        service: "atlas",
      });
      yield* registerServiceLive
        .handler({
          ...other,
          api: { base_url: elsewhere.service.api.base_url },
        })
        .pipe(asWorker("other"));
      yield* linkNewKeyLive.handler({
        account,
        key: "k-atlas-new",
        service: "atlas-find",
      });
      yield* checkAll(true);
      return yield* recordOf(account);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Object.hasOwn(exit.value?.on ?? {}, "atlas-find"), "it is on");
  assert.equal(exit.value?.status, "connected");
});

test("an account whose key changes in the store later comes back, whichever service named its person", async () => {
  provider.keys.set("k-atlas", ADA);
  provider.keys.set("k-atlas-new", ADA);
  const { run } = world();
  const exit = await run(
    Effect.gen(function* comesBack() {
      const { after } = yield* replacedWithoutFirst([
        atlasMember("atlas-find"),
        // Names the same person by another field.
        {
          ...atlasMember("atlas-route"),
          identity: { id: "email", name: "email", path: "/api/me" },
        },
      ]);
      assert.ok(after?.secret !== undefined, "it holds the new key");
      yield* updateAccount(after, (current) => ({
        ...current,
        status: "needs_sign_in" as const,
      }));
      yield* recoverKeys(after.secret.replace("secret://", ""));
      return yield* recordOf(after.account);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value?.status, "connected");
});

test("the service left out is turned on while another that is on is not registered, since nobody can say what it asks", async () => {
  provider.keys.set("k-atlas", ADA);
  provider.keys.set("k-atlas-new", ADA);
  const { run } = world();
  const sky = atlasMember("atlas-sky");
  const exit = await run(
    Effect.gen(function* unregistered() {
      const account = yield* withLeftOut(["atlas-find"]);
      yield* services.remove(sky.id);
      yield* linkNewKeyLive.handler({
        account,
        key: "k-atlas-new",
        service: "atlas-find",
      });
      return yield* recordOf(account);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Object.hasOwn(exit.value?.on ?? {}, "atlas-find"), "it is on");
});

test("an account's own new key may be linked later for a service that was left out of it", async () => {
  provider.keys.set("k-atlas", ADA);
  provider.keys.set("k-atlas-new", ADA);
  elsewhere.keys.set("k-atlas-new", ADA);
  const { run } = world();
  const sky = atlasMember("atlas-sky");
  const exit = await run(
    Effect.gen(function* linkedLater() {
      const { after } = yield* replacedWithoutFirst(
        [
          atlasMember("atlas-find"),
          { ...sky, api: { base_url: elsewhere.service.api.base_url } },
        ],
        { leftOut: ["atlas-sky"] }
      );
      assert.ok(after?.secret !== undefined, "it holds the new key");
      return yield* link({
        account: after.account,
        secret: after.secret,
        service: "atlas-sky",
      });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual([...exit.value.services].toSorted(), [
    "atlas-find",
    "atlas-sky",
  ]);
});

test("a key saved for a service the person left out turns that one on", async () => {
  provider.keys.set("k-atlas", { email: "atlas@example.com", id: "u-atlas" });
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* savedBefore() {
      const account = yield* withLeftOut(["atlas-route", "atlas-sky"]);
      made.secrets.set(savedKeyName("atlas-sky"), "k-atlas");
      return yield* linkNewKeyLive
        .handler({ account, service: "atlas-sky" })
        .pipe(Effect.flatMap(asAccount));
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual([...exit.value.services].toSorted(), [
    "atlas-find",
    "atlas-sky",
  ]);
  assert.deepEqual(exit.value.left_out, ["atlas-route"]);
});

test("a service left out while its account's new key is being stored stays off", async () => {
  provider.keys.set("k-atlas", ADA);
  provider.keys.set("k-atlas-new", ADA);
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* leftOutMeanwhile() {
      const account = yield* withLeftOut([]);
      const leftOut = yield* Deferred.make<null>();
      const context =
        yield* Effect.context<
          Effect.Services<ReturnType<typeof leaveOutServicesLive.handler>>
        >();
      made.afterWrite = () => {
        made.afterWrite = undefined;
        Effect.runForkWith(context)(
          leaveOutServicesLive
            .handler({ account, left_out: ["atlas-find"], service: "atlas" })
            .pipe(Effect.andThen(Deferred.succeed(leftOut, null)))
        );
      };
      // Read before it was left out or after: refused as changed, or replaced without it.
      yield* linkNewKeyLive
        .handler({ account, key: "k-atlas-new", service: "atlas-find" })
        .pipe(Effect.exit);
      yield* Deferred.await(leftOut);
      return yield* recordOf(account);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(Object.keys(exit.value?.on ?? {}).toSorted(), [
    "atlas-route",
    "atlas-sky",
  ]);
  assert.deepEqual(exit.value?.left_out, ["atlas-find"]);
});

/** connect::accounts::link-new-key served on the engine stand-in, called by `worker` from outside. */
const replaceAs = async (worker: string) => {
  const made = makeWorld({ caller: { worker } });
  const live = serve(linkNewKeyLive).pipe(Layer.provideMerge(made.layer));
  return await Effect.runPromiseExit(
    call(linkNewKey, {
      account: "ada-example-com",
      key: "k-someone-elses",
      service: "notes",
    }).pipe(Effect.provide(live))
  );
};

/** The tag of the one failure an exit holds. */
const failedWith = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "it failed");
  const [reason] = exit.cause.reasons;
  assert.ok(reason?._tag === "Fail");
  return reason.error;
};

test("replacing an account's key is the page's alone: an agent's session or another worker is refused before anything is read", async () => {
  const callers = ["harness", "gateway", "notes"];
  const refused = await Promise.all(callers.map(replaceAs));
  for (const [at, exit] of refused.entries()) {
    assert.equal(failedWith(exit)._tag, "CallFailed", callers[at]);
  }
  // The console's page passes the caller check: what refuses it then is connect's own answer.
  const page = failedWith(await replaceAs("browser:console-1"));
  assert.notEqual(page._tag, "CallFailed");
});

test("a key that replaces an account gone meanwhile is refused, and never makes the account again under its name", async () => {
  provider.keys.set("k-ada", { email: "ada@example.com", id: "u-ada" });
  const { made, run } = world();
  made.secrets.set("NOTES_KEY_ABCDEF12", "k-ada");
  const exit = await run(
    Effect.gen(function* replacing() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      return yield* Effect.exit(
        link(
          {
            account: "ada-example-com",
            secret: "secret://NOTES_KEY_ABCDEF12",
            service: "notes",
          },
          { onPage: true, replacing: true }
        )
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const why = failedWith(exit.value);
  assert.ok(why._tag === "SignInFailed");
  assert.equal(why.kind, "busy");
  assert.deepEqual(made.records("connect.accounts"), []);
});

test("Replace key never deletes a key the person keeps, whatever its name looks like: only one connect kept from a paste", async () => {
  provider.keys.set("k-ada", { email: "ada@example.com", id: "u-ada" });
  provider.keys.set("k-ada-two", { email: "ada@example.com", id: "u-ada" });
  const { made, run } = world();
  // The person's own secret, under a name shaped like the ones connect makes, linked by reference.
  made.secrets.set("NOTES_KEY_ABCDEF12", "k-ada");
  const exit = await run(
    Effect.gen(function* byReference() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      yield* bindKey(
        "NOTES_KEY_ABCDEF12",
        "notes",
        undefined,
        destinationsOf(notes)
      );
      const linked = yield* linkKeyLive.handler({
        account: "ada",
        secret: "secret://NOTES_KEY_ABCDEF12",
        service: "notes",
      });
      return yield* linkNewKeyLive
        .handler({
          account: linked.account,
          key: "k-ada-two",
          service: "notes",
        })
        .pipe(Effect.flatMap(asAccount));
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(made.secrets.get("NOTES_KEY_ABCDEF12"), "k-ada");
});

test("Replace key with the key saved on the page drops the key connect kept from the earlier paste", async () => {
  provider.keys.set("k-ada", { email: "ada@example.com", id: "u-ada" });
  provider.keys.set("k-ada-saved", { email: "ada@example.com", id: "u-ada" });
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* saved() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      const first = yield* linkNewKeyLive
        .handler({ key: "k-ada", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      const pasted = [...made.secrets.entries()].find(
        ([, value]) => value === "k-ada"
      )?.[0];
      made.secrets.set(savedKeyName("notes"), "k-ada-saved");
      yield* linkNewKeyLive
        .handler({ account: first.account, service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      return pasted;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(exit.value !== undefined, "the first paste was kept");
  assert.equal(made.secrets.has(exit.value), false);
  assert.equal(made.secrets.get(savedKeyName("notes")), "k-ada-saved");
});

test("an identity read from a path the answer does not hold itself names nobody: the key is refused, never linked as Object", async () => {
  provider.keys.set("k-ada", { email: "ada@example.com", id: "u-ada" });
  const inherited: Service = {
    ...notes,
    id: "notes-inherited",
    identity: { id: "constructor.name", name: "email", path: "/api/me" },
    name: "Notes inherited",
  };
  const { run } = world();
  const exit = await run(
    Effect.gen(function* linked() {
      yield* registerServiceLive.handler(inherited).pipe(asWorker("notes"));
      return yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-ada", service: "notes-inherited" })
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const why = failedWith(exit.value);
  assert.ok(why._tag === "SignInFailed");
  assert.match(why.reason, /answered, but not with whose the key is/u);
});

test("a pasted key stays out of wide events, log lines and spans", async () => {
  const marker = "marker-key-kept-private-0123456789";
  provider.keys.set(marker, { email: "p@example.com", id: "u-p" });
  const events: WideEvent[] = [];
  const lines: string[] = [];
  const { traced, tracer } = recordingTracer();
  const made = makeWorld({
    caller: { worker: "browser:console-1" },
    onEvent: (event) => {
      events.push(event);
    },
    onLog: (_level, message) => {
      lines.push(message);
    },
  });
  const live = serve(linkNewKeyLive).pipe(Layer.provideMerge(made.layer));
  await Effect.runPromise(
    Effect.gen(function* paste() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      yield* Effect.logInfo("log capture ready");
      yield* call(linkNewKey, { key: marker, service: notes.id });
    }).pipe(Effect.provide(live), Effect.withTracer(tracer))
  );
  assert.ok(events.length > 0);
  assert.ok(lines.includes("log capture ready"));
  assert.ok(traced.length > 0);
  assert.equal(
    [eventText(events), ...lines, ...traced].some((line) =>
      line.includes(marker)
    ),
    false
  );
});
