// A call that is cut off keeps what the site replaced by then: the old cookie is spent.
import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { json, register } from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import type { Saved } from "../src/store.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";

const origin = "https://shop.example.com";
const who = { account: "personal", site: "stand-in" };
const key = "stand-in/personal";
const member = '<main data-user="1">Member</main>';
const visitor = '<form><input type="password"></form>';
const cookie = {
  domain: "shop.example.com",
  expires: 2_000_000_000,
  http_only: true,
  name: "session",
  path: "/",
  same_site: "Lax",
  secure: true,
  value: "first",
};
const before: Saved = {
  cookies: [cookie],
  hosts: [origin],
  saved_at: "",
  storage: {},
};
const replaced = (value: string) => ({
  "set-cookie": `session=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Expires=${new Date(cookie.expires * 1000).toUTCString()}`,
});

const itsPage = { headers: replaced("second"), html: member };

/** A shop whose page replaces the cookie as it loads, and whose endpoint answers as `cart` says. */
const shop = (
  cart: () => Promise<Response>,
  page: {
    readonly headers: Readonly<Record<string, string>>;
    readonly html: string;
  } = itsPage
) => {
  const asked = Deferred.makeUnsafe<undefined>();
  const browser = fakeBrowser({
    send: async (url) => {
      if (new URL(url).pathname !== "/api/cart") {
        return new Response(page.html, { headers: page.headers });
      }
      Deferred.doneUnsafe(asked, Effect.succeed(undefined));
      return await cart();
    },
  });
  const h = harness({ browser, settings: { pace_ms: 0 } });
  const ready = Effect.gen(function* signedIn() {
    yield* call(register, {
      endpoints: [{ method: "GET", path: "/api/cart" }],
      id: who.site,
      name: "Shop",
      origins: [origin],
      pages: ["/"],
      signed_in: { css: "[data-user]", path: "/" },
      transport: "page",
    });
    yield* saveAccount({ ...who, state: "connected" });
    h.kept.set(key, before);
  });
  const read = call(json, { ...who, method: "GET", path: "/api/cart" });
  const kept = () =>
    h.kept.get(key)?.cookies.map(({ name, value }) => `${name}=${value}`);
  return { asked: Deferred.await(asked), h, kept, read, ready };
};
const never = async () => await Promise.race<Response>([]);

/** Reads the cart and is cut off once the site was asked for it. */
const cutOff = (s: ReturnType<typeof shop>) =>
  Effect.gen(function* cutting() {
    yield* s.ready;
    const reading = yield* Effect.forkChild(s.read);
    yield* s.asked;
    yield* Fiber.interrupt(reading);
  });

test("a call cut off while the site answers keeps the cookie the page replaced", async () => {
  const s = shop(never);
  await s.h.run(cutOff(s));
  assert.deepEqual(s.kept(), ["session=second"]);
});

test("a cookie replaced again by the answer is the one that stays", async () => {
  const s = shop(
    async () =>
      await Promise.resolve(Response.json({}, { headers: replaced("third") }))
  );
  await s.h.run(Effect.andThen(s.ready, s.read));
  assert.deepEqual(s.kept(), ["session=third"]);
});

test("a newer session saved meanwhile is not written over", async () => {
  const s = shop(
    async () =>
      await Promise.resolve(Response.json({}, { headers: replaced("third") }))
  );
  await s.h.run(
    Effect.gen(function* overlapping() {
      yield* s.ready;
      const reading = yield* Effect.forkChild(s.read);
      yield* s.asked;
      s.h.kept.set(key, {
        ...before,
        cookies: [{ ...cookie, value: "newer" }],
      });
      yield* Fiber.join(reading);
    })
  );
  assert.deepEqual(s.kept(), ["session=newer"]);
});

test("a page that asks to sign in saves nothing on the way", async () => {
  const s = shop(never, { headers: replaced("visitor"), html: visitor });
  await s.h.run(cutOff(s));
  assert.deepEqual(s.kept(), ["session=first"]);
});
