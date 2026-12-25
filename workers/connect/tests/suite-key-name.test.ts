// A key nobody can name, given on the Connections page for a suite whose one key turns on several
// services (as Google Maps' five do): the account is named for the suite, never one member, and
// an account saved before, whose placeholder identity kept the link's provisional name, is named
// as the account when it is checked. Ids are never touched.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { findAccount, modifyAccount } from "../src/accounts.ts";
import { checkAccount } from "../src/check.ts";
import type { Service } from "../src/contracts.ts";
import { withNamedPlaceholder } from "../src/identity-repair.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import { asAccount, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

/** A key service with no request that says whose a key is, as Google Maps' are. */
const untested = (id: string, name: string, suite?: Service["suite"]) => {
  const service: Service = {
    api: { base_url: provider.service.api.base_url },
    auth: { in: "query", name: "key", type: "api_key" },
    id,
    name,
  };
  return suite === undefined ? service : { ...service, suite };
};

const maps = { id: "google-maps", name: "Google Maps" };
const members = [
  untested("google-maps-geocoding", "Google Maps Geocoding", maps),
  untested("google-maps-places", "Google Maps Places", maps),
  untested("google-maps-routes", "Google Maps Routes", maps),
];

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
  const opened = open(makeWorld());
  onTestFinished(opened.close);
  return opened.run;
};

const pasted = (services: readonly Service[], worker: string) =>
  Effect.gen(function* paste() {
    for (const service of services) {
      yield* registerServiceLive.handler(service).pipe(asWorker(worker));
    }
    return yield* linkNewKeyLive
      .handler({ key: "k-untested", service: services[0]?.id ?? "" })
      .pipe(Effect.flatMap(asAccount));
  });

test("a suite's key nobody can name is named for the suite, never one member", async () => {
  const exit = await world()(pasted(members, "google-maps"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.account, "google-maps");
  assert.equal(exit.value.identity.name, "google-maps");
  assert.match(exit.value.identity.id, /^key:[0-9a-f]{16}$/u);
  assert.equal(exit.value.identity_unknown, true);
});

test("a key that turns on one service keeps that service's name", async () => {
  const exit = await world()(
    pasted([untested("firecrawl", "Firecrawl")], "firecrawl")
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.account, "firecrawl");
});

test("an account saved with the link's provisional name for whom it is is named as the account when checked", async () => {
  const exit = await world()(
    Effect.gen(function* repair() {
      const linked = yield* pasted(members, "google-maps");
      // As the account was saved before: its placeholder identity named `new-` and 8 hex digits.
      yield* modifyAccount(
        { account: linked.account, service: "google-maps" },
        (stored) =>
          Option.some({
            ...stored,
            identity: { ...stored.identity, name: "new-0bd38400" },
          })
      );
      const before = yield* findAccount("google-maps", linked.account);
      const [member] = members;
      if (member === undefined) {
        return yield* Effect.die(new Error("no member"));
      }
      yield* checkAccount(member, before);
      const once = yield* findAccount("google-maps", linked.account);
      yield* checkAccount(member, once);
      const twice = yield* findAccount("google-maps", linked.account);
      return { before, once, twice };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { before, once, twice } = exit.value;
  assert.equal(before.identity.name, "new-0bd38400");
  assert.deepEqual(once.identity, {
    id: before.identity.id,
    name: before.account,
  });
  assert.deepEqual(twice.identity, once.identity);
});

test("only connect's own placeholder is renamed, never a name a service gave", () => {
  const record = {
    account: "google-maps",
    connected_at: "2026-12-01T00:00:00.000Z",
    identity: { id: "u-42", name: "new-0bd38400" },
    scopes: [],
    secret: "secret://GOOGLE_MAPS_KEY",
    service: "google-maps",
    status: "connected" as const,
  };
  assert.deepEqual(withNamedPlaceholder(record), record);
  const placeholder = {
    ...record,
    identity: { id: "key:0123456789abcdef", name: "new-0bd38400" },
  };
  assert.deepEqual(withNamedPlaceholder(placeholder).identity, {
    id: "key:0123456789abcdef",
    name: "google-maps",
  });
  // The older placeholder, from before unnamed ids: the key's reference itself.
  const referenced = {
    ...record,
    identity: { id: "secret://GOOGLE_MAPS_KEY", name: "new-0bd38400" },
  };
  assert.deepEqual(withNamedPlaceholder(referenced).identity, {
    id: "secret://GOOGLE_MAPS_KEY",
    name: "google-maps",
  });
  const named = {
    ...placeholder,
    identity: { id: "key:0123456789abcdef", name: "Maps key" },
  };
  assert.deepEqual(withNamedPlaceholder(named), named);
});
