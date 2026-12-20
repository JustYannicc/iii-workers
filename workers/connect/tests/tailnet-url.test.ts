// tailnet_url tells connect its tailnet whatever public_url is: a device of that tailnet with a
// port stays a site when public_url moves to a name off the tailnet, and connect's own host on
// either address is never one. Empty, or not a tailnet origin, it changes nothing.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Redacted, Schema } from "effect";
import { createLogger } from "evlog";
import { EvlogLogger, testLayer } from "iii-effect";
import { onTestFinished, test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import {
  PublicUrl,
  publicAccount,
  publicAccounts,
  saveAccount,
  services,
} from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { ownPlace } from "../src/place.ts";
import { settings } from "../src/settings.ts";
import { atSite, isSite, placeOf, siteOf, tailnetOf } from "../src/sites.ts";
import { makeWorld, open } from "./harness.ts";

const server: Service = {
  api: { base_url: "https://{site}" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "home",
  name: "Home server",
  site: { example: "home.example.com", kind: "host", name: "Server address" },
};

// check-public: allow-next-line made-up tailnet names the test needs
const HUB = "https://hub.tail1234.ts.net:3111";
// check-public: allow-next-line a made-up tailnet name the test needs
const DEVICE = "homeassistant.tail1234.ts.net:8123";
const FRONT = "https://auth.example.com";

test("unset, connect's place is public_url's alone, as before", () => {
  // What placeOf gave for public_url alone before tailnet_url existed.
  const before = [
    // check-public: allow-next-line made-up tailnet names the test needs
    [HUB, { host: "hub.tail1234.ts.net", tailnet: "tail1234.ts.net" }],
    ["https://engine.example.com:3111", { host: "engine.example.com" }],
    ["http://127.0.0.1:3111", { origin: "http://127.0.0.1:3111" }],
    ["not an address", {}],
  ] as const;
  for (const [publicUrl, place] of before) {
    assert.deepEqual(placeOf(publicUrl, ""), place, publicUrl);
    assert.deepEqual(placeOf(publicUrl, "   "), place, publicUrl);
  }
  assert.equal(isSite(server, DEVICE, placeOf(HUB, "")), true);
  assert.equal(isSite(server, DEVICE, placeOf(FRONT, "")), false);
});

test("set, the tailnet comes from tailnet_url, and a device of it takes a port whatever public_url is", async () => {
  const place = placeOf(FRONT, HUB);
  assert.deepEqual(place, {
    host: "auth.example.com",
    // check-public: allow-next-line a made-up tailnet name the test needs
    tailnet: "tail1234.ts.net",
    // check-public: allow-next-line a made-up tailnet name the test needs
    tailnetHost: "hub.tail1234.ts.net",
  });
  assert.equal(isSite(server, DEVICE, place), true);
  const kept = await Effect.runPromise(
    siteOf(server, "main", undefined, DEVICE, place)
  );
  assert.equal(kept, DEVICE);
  // Never from public_url once tailnet_url is set: a tailnet public_url names is not connect's.
  // check-public: allow-next-line made-up tailnet names the test needs
  const moved = placeOf("https://hub.tail9999.ts.net", HUB);
  assert.equal(isSite(server, DEVICE, moved), true);
  // check-public: allow-next-line a made-up tailnet name the test needs
  assert.equal(isSite(server, "media.tail9999.ts.net:8443", moved), false);
});

test("connect's own host at either address is never a site, on any port", () => {
  const place = placeOf(FRONT, HUB);
  for (const own of [
    "auth.example.com",
    // check-public: allow-next-line made-up tailnet names the test needs
    "hub.tail1234.ts.net",
    // check-public: allow-next-line made-up tailnet names the test needs
    "hub.tail1234.ts.net:8443",
    // check-public: allow-next-line made-up tailnet names the test needs
    "hub.tail1234.ts.net:3111",
  ]) {
    assert.equal(isSite(server, own, place), false, own);
  }
  // check-public: allow-next-line made-up tailnet names the test needs
  const moved = placeOf("https://hub.tail9999.ts.net", HUB);
  // check-public: allow-next-line a made-up tailnet name the test needs
  assert.equal(isSite(server, "hub.tail9999.ts.net", moved), false);
  // On this machine, connect's own origin stays refused beside its tailnet host.
  const local = placeOf("http://127.0.0.1:3111", HUB);
  assert.equal(local.origin, "http://127.0.0.1:3111");
  // check-public: allow-next-line made-up tailnet names the test needs
  assert.equal(isSite(server, "hub.tail1234.ts.net:8443", local), false);
  assert.equal(isSite(server, DEVICE, local), true);
});

test("a tailnet_url that is not a tailnet origin counts as unset", () => {
  const malformed = [
    // check-public: allow-next-line made-up tailnet names the test needs
    ["http://hub.tail1234.ts.net:3111", "not_https"],
    ["https://hub.example.com", "not_on_a_tailnet"],
    // check-public: allow-next-line made-up tailnet names the test needs
    ["https://hub.tail1234.ts.net.example.com", "not_on_a_tailnet"],
    // check-public: allow-next-line made-up tailnet names the test needs
    ["https://tail1234.ts.net", "not_on_a_tailnet"],
    // check-public: allow-next-line made-up tailnet names the test needs
    ["https://hub.tail1234.ts.net/connect", "not_an_origin"],
    // check-public: allow-next-line made-up tailnet names the test needs
    ["https://hub.tail1234.ts.net?x=1", "not_an_origin"],
    // check-public: allow-next-line made-up tailnet names the test needs
    ["https://hub.tail1234.ts.net#top", "not_an_origin"],
    // check-public: allow-next-line made-up tailnet names the test needs
    ["https://me@hub.tail1234.ts.net", "not_an_origin"],
    ["not an address", "not_an_address"],
  ] as const;
  for (const [given, why] of malformed) {
    assert.deepEqual(tailnetOf(given), { kind: "ignored", why }, given);
    for (const publicUrl of [FRONT, HUB]) {
      assert.deepEqual(
        placeOf(publicUrl, given),
        placeOf(publicUrl, ""),
        given
      );
    }
  }
  // A trailing slash is still only the origin.
  assert.equal(tailnetOf(`${HUB}/`).kind, "set");
});

test("the wide event says a tailnet_url was ignored and why, never what it held", async () => {
  const logger = createLogger();
  const place = await Effect.runPromise(
    ownPlace.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(PublicUrl, {
            get: Effect.succeed(FRONT),
            tailnet: Effect.succeed("https://hub.example.com"),
          }),
          Layer.succeed(EvlogLogger, logger)
        )
      )
    )
  );
  assert.deepEqual(place, placeOf(FRONT, ""));
  const context = logger.getContext();
  assert.deepEqual(context.connect, {
    tailnet_url_ignored: "not_on_a_tailnet",
  });
  assert.doesNotMatch(JSON.stringify(context), /hub\.example\.com/u);
});

const linkedAt = async (tailnetUrl: string) => {
  const world = makeWorld({ public_address: FRONT, tailnet_url: tailnetUrl });
  world.secrets.set("HOME_MAIN_KEY", "k-home");
  const { close, run } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* linked() {
      yield* services.set(server.id, server);
      const record = {
        account: "main",
        connected_at: "2026-12-13T00:00:00.000Z",
        identity: { id: "x", name: "main" },
        on: { home: `https://${DEVICE}` },
        scopes: [],
        secret: "secret://HOME_MAIN_KEY",
        service: "home",
        site: DEVICE,
        status: "connected" as const,
      };
      yield* saveAccount(record);
      // The listing judges the site by the same place before the token is asked for.
      const listed = yield* publicAccount(record);
      const [inList] = yield* publicAccounts("home");
      const token = yield* (yield* Credentials)
        .token(atSite(server, DEVICE), record)
        .pipe(Effect.exit);
      return { inList, listed, token };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

test("an account linked at a device of the tailnet still resolves after public_url leaves it", async () => {
  const { inList, listed: shown, token: resolved } = await linkedAt(HUB);
  assert.ok(Exit.isSuccess(resolved), String(resolved));
  assert.equal(Redacted.value(resolved.value), "k-home");
  assert.equal("site_blocked" in shown, false);
  assert.deepEqual(inList, shown, "the list judges as the single read does");
  assert.equal(shown.status, "connected");
  // Without tailnet_url, connect no longer knows its tailnet, and the account is refused.
  const {
    inList: blockedInList,
    listed: blocked,
    token: refused,
  } = await linkedAt("");
  assert.deepEqual(blockedInList, blocked);
  assert.ok("site_blocked" in blocked && blocked.site_blocked);
  assert.equal(blocked.status, "needs_sign_in");
  assert.ok(Exit.isFailure(refused));
  const [reason] = refused.cause.reasons;
  assert.ok(reason?._tag === "Fail");
  assert.equal(reason.error._tag, "SignInRequired");
});

// What the console's form is built from: the entry connect registers, as far as this test reads it.
const AddressField = Schema.Struct({
  default: Schema.String,
  description: Schema.String,
  title: Schema.String,
});

const Ensured = Schema.Struct({
  schema: Schema.Struct({
    properties: Schema.Struct({
      next_public_url: AddressField,
      tailnet_url: AddressField,
    }),
  }),
});

test("connect's settings form shows the tailnet and planned public addresses", async () => {
  const ensured: (typeof Ensured.Type)[] = [];
  await Effect.runPromise(
    Effect.scoped(
      Layer.build(
        settings.layer.pipe(
          Layer.provide(
            testLayer({
              intercept: ({ functionId, payload }, proceed) => {
                if (functionId === "configuration::ensure") {
                  ensured.push(Schema.decodeUnknownSync(Ensured)(payload));
                  return Effect.succeed({ action: "kept" });
                }
                if (functionId === "configuration::get") {
                  return Effect.succeed({ id: manifest.name, value: {} });
                }
                return proceed;
              },
              name: manifest.name,
            })
          )
        )
      )
    )
  );
  const [entry] = ensured;
  assert.ok(entry !== undefined, "connect registered its settings");
  const field = entry.schema.properties.tailnet_url;
  assert.equal(field.title, "Tailnet address");
  assert.match(field.description, /tailnet/u);
  assert.equal(field.default, "");
  const next = entry.schema.properties.next_public_url;
  assert.equal(next.title, "Next public address");
  assert.match(next.description, /planned move/u);
  assert.equal(next.default, "");
});
