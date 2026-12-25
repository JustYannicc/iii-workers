// A key goes only where it was kept for: the service it was given for, at the address given with
// it. A stored reference connect has no record of is sent nowhere, a key saved on the page before
// connect kept keys connects only for the one service its name can mean and only at an address of
// the service's own, and two links of one person at the same moment make one account.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { accountsOf, services } from "../src/accounts.ts";
import { identityOf } from "../src/api.ts";
import type { Service } from "../src/contracts.ts";
import { bindings, bindKey, reserveKey } from "../src/key-bindings-store.ts";
import {
  destinationsOf,
  savedKeyName,
  savedKeyUsable,
} from "../src/key-bindings.ts";
import { link, linkNewKeyLive } from "../src/keys.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { atSite } from "../src/sites.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

const notes: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};

/** Another worker's key service, at a fixed address of its own. */
const other: Service = { ...notes, id: "other", name: "Other" };

/** A key service at whatever address a person gives, as a self-hosted dashboard is. */
const dashboard: Service = {
  api: { base_url: "https://{site}" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: {
    site_from: { how: "Its address.", url: "https://example.com" },
  },
  id: "dashboard",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Dashboard",
  site: { example: "dash.example.com", kind: "host", name: "address" },
};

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

/** The reason a refused link gives, or what it linked instead. */
const reasonOf = <A, E extends { readonly message: string }, R>(
  effect: Effect.Effect<A, E, R>
) =>
  effect.pipe(
    Effect.match({
      onFailure: (failure) => failure.message,
      onSuccess: () => "linked",
    })
  );

test("a key kept for one service is sent to no other, nor to an address a caller names", async () => {
  provider.keys.set("k-bound", { email: "ada@example.com", id: "u-ada" });
  const { made, run } = world();
  made.secrets.set("NOTES_KEPT", "k-bound");
  made.secrets.set("DASH_KEPT", "k-dash");
  const exit = await run(
    Effect.gen(function* bound() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      yield* registerServiceLive.handler(other).pipe(asWorker("other"));
      yield* services.set(dashboard.id, dashboard);
      yield* bindKey("NOTES_KEPT", "notes", undefined, destinationsOf(notes));
      yield* bindKey(
        "DASH_KEPT",
        "dashboard",
        "dash.example.com",
        destinationsOf(atSite(dashboard, "dash.example.com"))
      );
      const secret = "secret://NOTES_KEPT";
      return {
        anotherAddress: yield* reasonOf(
          link({
            secret: "secret://DASH_KEPT",
            service: "dashboard",
            site: "dash.attacker.com",
          })
        ),
        anotherService: yield* reasonOf(link({ secret, service: "other" })),
        atAnAddress: yield* reasonOf(
          link({ secret, service: "dashboard", site: "dash.example.com" })
        ),
        itsOwn: yield* reasonOf(link({ secret, service: "notes" })),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(exit.value.anotherService, /sends it nowhere/u);
  assert.match(exit.value.atAnAddress, /sends it nowhere/u);
  assert.match(exit.value.anotherAddress, /sends it nowhere/u);
  assert.equal(exit.value.itsOwn, "linked");
});

test("a key in the store that connect has no record of is sent nowhere", async () => {
  provider.keys.set("k-loose", { email: "kay@example.com", id: "u-kay" });
  const { made, run } = world();
  made.secrets.set("LOOSE_KEY", "k-loose");
  const exit = await run(
    Effect.gen(function* loose() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      const before = provider.headers.length;
      const said = yield* reasonOf(
        link({ secret: "secret://LOOSE_KEY", service: "notes" })
      );
      return { said, sent: provider.headers.length - before };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(exit.value.said, /sends it nowhere/u);
  assert.equal(exit.value.sent, 0, "nothing was asked of the service");
});

test("a key saved on the page is not offered for a service at a person's own address; the row says to paste it again", async () => {
  const { made, run } = world();
  made.secrets.set(savedKeyName("dashboard"), "k-saved-dash");
  const exit = await run(
    Effect.gen(function* savedForHost() {
      yield* services.set(dashboard.id, dashboard);
      const listed = yield* listServicesLive.handler({});
      const said = yield* reasonOf(
        linkNewKeyLive.handler({
          service: "dashboard",
          site: "dash.attacker.com",
        })
      );
      return { listed, said };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(
    exit.value.listed.services.find((each) => each.id === "dashboard")
      ?.saved_key,
    undefined
  );
  assert.equal(
    exit.value.listed.services.find((each) => each.id === "dashboard")
      ?.saved_key_unusable,
    true
  );
  assert.match(exit.value.said, /sends it nowhere/u);
});

test("each service's saved key has a name of its own, and a name two services could mean is not used", () => {
  assert.notEqual(savedKeyName("a-b"), savedKeyName("a--b"));
  assert.equal(savedKeyName("a-b"), "A_B_MAIN_KEY");
  assert.equal(
    savedKeyUsable({ id: "a-b" }, [{ id: "a-b" }, { id: "a--b" }]),
    false,
    "the page once saved a--b's key as A_B_MAIN_KEY too"
  );
  assert.equal(
    savedKeyUsable({ id: "a--b" }, [{ id: "a-b" }, { id: "a--b" }]),
    true
  );
  assert.equal(savedKeyUsable({ id: "a-b" }, [{ id: "a-b" }]), true);
});

test("two links of one person at the same moment make one account", async () => {
  provider.keys.set("k-twin-1", { email: "twin@example.com", id: "u-twin" });
  provider.keys.set("k-twin-2", { email: "twin@example.com", id: "u-twin" });
  const { run } = world();
  const exit = await run(
    Effect.gen(function* twins() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      const results = yield* Effect.all(
        [
          linkNewKeyLive.handler({ key: "k-twin-1", service: "notes" }),
          linkNewKeyLive.handler({ key: "k-twin-2", service: "notes" }),
        ].map((one) => Effect.exit(one)),
        { concurrency: "unbounded" }
      );
      return { accounts: yield* accountsOf("notes"), results };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.accounts.length, 1);
  assert.equal(exit.value.results.filter(Exit.isSuccess).length, 1);
});

test("a name a service gives is kept without control characters, and never longer than an email", () => {
  const said = identityOf(notes, {
    email: "ada\u0000@example.com\n",
    id: "u-1",
  });
  assert.deepEqual(said, { id: "u-1", name: "ada@example.com" });
  assert.deepEqual(identityOf(notes, { email: "x".repeat(300), id: "u-2" }), {
    id: "u-2",
    name: "u-2",
  });
  assert.equal(
    identityOf(notes, { email: "a", id: "9".repeat(300) }),
    undefined
  );
});

test("a key goes only to the origins approved when it was kept, and a name another call reserved is nobody else's", async () => {
  provider.keys.set("k-pinned", { email: "pin@example.com", id: "u-pin" });
  const { made, run } = world();
  made.secrets.set("NOTES_PINNED", "k-pinned");
  made.secrets.set("NOTES_PENDING", "k-pinned");
  const exit = await run(
    Effect.gen(function* pinned() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      // Kept when notes was somewhere else: its registration moved since.
      yield* bindKey("NOTES_PINNED", "notes", undefined, [
        "https://notes.old.example.com",
      ]);
      yield* reserveKey("NOTES_PENDING", "notes");
      return {
        moved: yield* reasonOf(
          link({ secret: "secret://NOTES_PINNED", service: "notes" })
        ),
        reserved: yield* reasonOf(
          link({ secret: "secret://NOTES_PENDING", service: "notes" })
        ),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(exit.value.moved, /sends it nowhere/u);
  assert.match(exit.value.reserved, /sends it nowhere/u);
});

test("a binding from before origins were kept goes on only for where the account holding the key is", async () => {
  provider.keys.set("k-old", { email: "old@example.com", id: "u-old" });
  const { made, run } = world();
  made.secrets.set("NOTES_OLD", "k-old");
  const exit = await run(
    Effect.gen(function* old() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes"));
      yield* bindings.set("NOTES_OLD", { service: "notes" });
      return yield* reasonOf(
        link({ secret: "secret://NOTES_OLD", service: "notes" })
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(exit.value, /sends it nowhere/u, "no account holds it");
});
