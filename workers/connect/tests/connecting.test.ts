// What a service's description tells a person about connecting it: where each thing it asks for
// comes from, why it cannot be connected yet, and the row it is drawn on, checked at registration
// and listed for the Connections page.
import assert from "node:assert/strict";

import { Effect, Exit, Schema, Struct } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { Connecting, listServices } from "../src/contracts.ts";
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
      recognised: Effect.succeed("recognised" as const),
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
  assert.match(await refused({ adds: "refunds." }), /adds is words/u);
  assert.match(
    await refused({ adds: "refunds at https://keyed.example.com" }),
    /adds is words/u
  );
});

test("a key's page may be on the address each account gives, as its whole host and nowhere else", async () => {
  const run = world();
  const answers = async (
    url: string,
    kind: "host" | "label" = "host",
    part: "app_from" | "key_from" | "site_from" = "key_from"
  ) => {
    const exit = await run(
      registerServiceLive
        .handler({
          ...keyed,
          api: {
            base_url: `https://{site}${kind === "label" ? ".example.com" : ""}`,
          },
          connecting: { [part]: { url } },
          site: {
            example: kind === "label" ? "team" : "code.example.com",
            kind,
            name: "Address",
          },
        })
        .pipe(asWorker("keyed"), Effect.exit)
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return Exit.isSuccess(exit.value) ? "taken" : String(exit.value.cause);
  };
  assert.equal(await answers("https://{site}/keys?name=iii"), "taken");
  const wrong = [
    "http://{site}/keys",
    "https://{site}",
    "https://{site}.example.com/keys",
    "https://keys.{site}/",
    "https://me@{site}/keys",
    "https://keyed.example.com/{site}/keys",
    "https://{site}/{site}",
  ];
  const said = await Promise.all(wrong.map(async (url) => await answers(url)));
  for (const [index, why] of said.entries()) {
    assert.match(why, /https page/u, wrong[index]);
  }
  assert.match(await answers("https://{site}/keys", "label"), /https page/u);
  assert.match(
    await answers("https://{site}/keys", "host", "site_from"),
    /https page/u
  );
});

/** A service signed in to through an OAuth app whoever runs the engine registers. */
const operated: Service = {
  api: { base_url: "https://api.team.example.com" },
  auth: {
    client: { type: "operator" },
    issuer: "https://team.example.com",
    scopes: ["read"],
    type: "oauth2",
  },
  connecting: {
    app_from: { url: "https://team.example.com/apps" },
    app_per_account: true,
  },
  id: "team",
  identity: { id: "id", name: "email", path: "/me" },
  name: "Team",
};

test("a service whose app works for one account says so in the list, and one that does not says nothing", async () => {
  const run = world();
  const exit = await run(
    Effect.gen(function* listed() {
      yield* registerServiceLive.handler(operated).pipe(asWorker("team"));
      yield* registerServiceLive.handler(keyed).pipe(asWorker("keyed"));
      return yield* listServicesLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // As the page reads it, once it has crossed the bus.
  const read = Schema.decodeUnknownSync(listServices.output)(
    Schema.encodeSync(listServices.output)(exit.value)
  );
  const byId = new Map(read.services.map((each) => [each.id, each]));
  assert.deepEqual(byId.get("team")?.connecting, operated.connecting);
  assert.equal(byId.get("keyed")?.connecting?.app_per_account, undefined);
});

test("an app for each account is refused where whoever runs the engine registers none, and as anything but true", async () => {
  const run = world();
  const { auth } = operated;
  assert.ok(auth.type === "oauth2");
  const elsewhere: readonly Service[] = [
    { ...keyed, connecting: { app_per_account: true } },
    { ...operated, auth: { ...auth, client: { type: "dynamic" } } },
  ];
  const exit = await run(
    Effect.gen(function* refusals() {
      for (const service of elsewhere) {
        const refused = yield* registerServiceLive
          .handler(service)
          .pipe(asWorker(service.id), Effect.flip);
        assert.match(refused.message, /app_per_account is for an OAuth/u);
      }
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(!Schema.is(Connecting)({ app_per_account: false }));
});

test("the way to the redirect address is words that go on in the page's sentence", async () => {
  const run = world();
  const exit = await run(
    Effect.gen(function* refusals() {
      for (const way of [
        "https://team.example.com/apps",
        "Settings, then Callback URL.",
        "Settings, then Callback URL. ",
      ]) {
        const refused = yield* registerServiceLive
          .handler({
            ...operated,
            connecting: {
              app_from: {
                redirect_in: way,
                url: "https://team.example.com/apps",
              },
            },
          })
          .pipe(asWorker("team"), Effect.flip);
        assert.match(refused.message, /redirect_in is words/u);
      }
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a connect from before app_per_account reads the rest of the description", () => {
  const Older = Schema.Struct(
    Struct.omit(Connecting.fields, ["app_per_account"])
  );
  assert.deepEqual(Schema.decodeUnknownSync(Older)(operated.connecting), {
    app_from: { url: "https://team.example.com/apps" },
  });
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

const refusedSites = [
  [],
  ["developer.example.com"],
  ["dev.example.com"],
  ["setup.example.com"],
  ["example.com/setup"],
  ["example.com/developers"],
  ["example.com/settings/keys"],
  ["example.com/app?team=hidden"],
  ["api.example.com"],
  ["127.0.0.1"],
  ["8.8.8.8"],
  ["[::1]"],
  ["*.example.com"],
  ["app.example.com", "app.example.com"],
  ["example.com", "example.com/app"],
  ["app.example.com", "localhost"],
  Array.from({ length: 9 }, (_, i) => `app${i}.example.org`),
];
test.each(refusedSites.map((vendor_sites) => ({ vendor_sites })))(
  "refuses non-product sites $vendor_sites",
  async ({ vendor_sites }) => {
    const run = world();
    const exit = await run(
      registerServiceLive
        .handler({ ...keyed, vendor_sites })
        .pipe(asWorker("keyed"), Effect.exit)
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.ok(Exit.isFailure(exit.value), JSON.stringify(vendor_sites));
    assert.match(String(exit.value.cause), /product hosts/u);
  }
);

test("registration preserves product scopes and never broadens them to the icon host", async () => {
  const run = world();
  const vendor_sites = ["suite.example.org/documents", "editor.example.dev"];
  const exit = await run(
    Effect.gen(function* products() {
      yield* registerServiceLive
        .handler({
          ...keyed,
          vendor_site: "https://suite.example.org",
          vendor_sites,
          vendor_reads: ["keyed::search"],
        })
        .pipe(asWorker("keyed"));
      yield* registerServiceLive
        .handler({
          ...keyed,
          id: "single",
          vendor_sites: ["store.example.org"],
        })
        .pipe(asWorker("single"));
      yield* registerServiceLive
        .handler({
          ...keyed,
          id: "portal",
          vendor_site: "https://developers.example.org/apps",
        })
        .pipe(asWorker("portal"));
      return yield* listServicesLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const byId = new Map(exit.value.services.map((row) => [row.id, row]));
  assert.deepEqual(byId.get("keyed")?.vendor_sites, vendor_sites);
  assert.deepEqual(byId.get("keyed")?.vendor_reads, ["keyed::search"]);
  assert.equal(byId.get("keyed")?.vendor_host, undefined);
  assert.equal(byId.get("single")?.vendor_host, "store.example.org");
  assert.equal(byId.get("portal")?.vendor_host, undefined);
});
