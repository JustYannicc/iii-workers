// What a service's description tells a person about connecting it: where each thing it asks for
// comes from, why it cannot be connected yet, and the row it is drawn on, checked at registration
// and listed for the Connections page.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { Service } from "../src/contracts.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { makeWorld, open } from "./harness.ts";

/** Call as this worker, as the engine names a caller. */
const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "test",
      within: undefined,
    });

/** A key service, its key made on the service's own page. */
const keyed: Service = {
  api: { base_url: "https://api.keyed.example.com" },
  auth: {
    fields: [{ label: "Team", name: "team" }],
    in: "header",
    name: "x-api-key",
    type: "api_key",
  },
  connecting: {
    fields_from: { team: { how: "Settings, then Team, then its name." } },
    key_from: {
      how: "Settings, then API keys, then Create key.",
      url: "https://keyed.example.com/settings/keys",
    },
  },
  id: "keyed",
  name: "Keyed",
};

/** The key's page with a user written into its address. */
const withUser = new URL("https://keyed.example.com/");
withUser.username = "me";

const world = () => {
  const opened = open(makeWorld());
  onTestFinished(opened.close);
  return opened.run;
};

test("a service says where its key and fields come from, and the list hands it to the page", async () => {
  const run = world();
  const exit = await run(
    Effect.gen(function* listed() {
      yield* registerServiceLive.handler(keyed).pipe(asWorker("keyed"));
      return yield* listServicesLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [shown] = exit.value.services;
  assert.deepEqual(shown?.connecting, keyed.connecting);
  assert.ok(shown && !("vendor_host" in shown));
});

test("a source that is no https page, words holding an address, a field not asked for or itself as its row is refused", async () => {
  const run = world();
  const refused = async (connecting: NonNullable<Service["connecting"]>) => {
    const exit = await run(
      registerServiceLive
        .handler({ ...keyed, connecting })
        .pipe(asWorker("keyed"), Effect.exit)
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.ok(Exit.isFailure(exit.value), JSON.stringify(connecting));
    return String(exit.value.cause);
  };
  assert.match(
    await refused({ key_from: { url: "http://keyed.example.com/keys" } }),
    /https page/u
  );
  assert.match(
    await refused({ key_from: { url: withUser.href } }),
    /no user or password/u
  );
  assert.match(
    await refused({ key_from: { how: "Open https://keyed.example.com" } }),
    /an address goes in url/u
  );
  assert.match(await refused({ key_from: {} }), /url, how or both/u);
  assert.match(
    await refused({ fields_from: { region: { how: "Settings" } } }),
    /does not ask for/u
  );
  assert.match(
    await refused({ not_yet: "Waits for www.keyed.example.com" }),
    /no address/u
  );
  assert.match(await refused({ part_of: "keyed" }), /another service/u);
});

test("a service is drawn on another's row only when both are one worker's", async () => {
  const run = world();
  const web: Service = {
    ...keyed,
    connecting: {
      not_yet: "It waits for the service to offer keys.",
      part_of: "keyed",
    },
    id: "keyed-web",
    name: "Keyed website",
  };
  const exit = await run(
    Effect.gen(function* rows() {
      yield* registerServiceLive.handler(keyed).pipe(asWorker("keyed"));
      yield* registerServiceLive.handler(web).pipe(asWorker("keyed"));
      yield* registerServiceLive
        .handler({ ...web, id: "keyed-sneak", name: "Sneak" })
        .pipe(asWorker("gateway"));
      return yield* listServicesLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const byId = new Map(exit.value.services.map((each) => [each.id, each]));
  assert.equal(byId.get("keyed-web")?.connecting?.part_of, "keyed");
  assert.equal(byId.get("keyed-sneak")?.connecting?.part_of, undefined);
  assert.equal(
    byId.get("keyed-sneak")?.connecting?.not_yet,
    "It waits for the service to offer keys."
  );
});

test("the service list publishes only an explicit fixed vendor hostname", async () => {
  const run = world();
  const page = new URL(
    "https://store.example.org/products/start?view=home#plans"
  );
  page.hostname = "Store.example.org.";
  const vendor_site = page.href;
  const exit = await run(
    Effect.gen(function* listedVendor() {
      yield* registerServiceLive
        .handler({ ...keyed, vendor_site })
        .pipe(asWorker("keyed"));
      yield* registerServiceLive
        .handler({
          ...keyed,
          id: "tenant",
          name: "Tenant",
          vendor_site,
          api: { base_url: "https://{site}.example.org" },
          site: { kind: "label", example: "team", name: "Team" },
        })
        .pipe(asWorker("tenant"));
      yield* registerServiceLive
        .handler({
          api: { base_url: "https://store.example.org" },
          auth: { type: "web_session", site: "website" },
          id: "website",
          name: "Website",
          vendor_site,
        })
        .pipe(asWorker("website"));
      return yield* listServicesLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [fixed, tenant, website] = exit.value.services;
  assert.equal(fixed?.vendor_host, "store.example.org");
  assert.ok(tenant && !("vendor_host" in tenant));
  assert.ok(website && !("vendor_host" in website));
  assert.ok(!JSON.stringify(exit.value).includes("/products/start"));
});
