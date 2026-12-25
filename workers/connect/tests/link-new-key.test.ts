// A key given on the Connections page in one step: connect keeps it, checks it with the service and
// connects the account named for whom the service says the key is. A key that does not connect
// leaves nothing in the store, a key saved earlier and never connected is connected as it is, and
// one key turns on every key service of the suite its worker registered.
import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, CurrentInvocation, eventText, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { linkNewKey } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { savedKeyName, destinationsOf } from "../src/key-bindings.ts";
import { link, linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { asAccount, makeWorld, open } from "./harness.ts";
import { recordingTracer } from "./listed-world.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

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
      const linked = yield* linkNewKeyLive
        .handler({ service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      const after = yield* listServicesLive.handler({});
      return { after, before, linked };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const offered = (list: typeof exit.value.before) =>
    list.services.find((each) => each.id === "notes")?.saved_key;
  assert.equal(offered(exit.value.before), true);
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
