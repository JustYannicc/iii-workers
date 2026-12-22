import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { check, register } from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { rebased } from "../src/saved.ts";
import type { Saved } from "../src/store.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";

const origin = "https://shop.example.com";
const who = { account: "personal", site: "stand-in" };
const cookie = {
  domain: "shop.example.com",
  expires: 2_000_000_000,
  http_only: true,
  name: "session",
  path: "/",
  same_site: "Strict",
  secure: true,
  value: "member",
};
const before = {
  hosts: [origin],
  cookies: [cookie],
  storage: {},
  saved_at: "",
};
const extended = { ...cookie, expires: cookie.expires + 3600 };

test("a session check saves a longer expiry even when the login cookie's value stays the same", async () => {
  const expiry = new Date(extended.expires * 1000).toUTCString();
  const browser = fakeBrowser({
    send: async () =>
      await Promise.resolve(
        new Response("<main>Member</main>", {
          headers: {
            "set-cookie": `session=member; Path=/; HttpOnly; Secure; SameSite=Strict; Expires=${expiry}`,
          },
        })
      ),
  });
  const h = harness({ browser, settings: { pace_ms: 0 } });
  const result = await h.run(
    Effect.gen(function* renew() {
      yield* call(register, {
        id: who.site,
        name: "Shop",
        origins: [origin],
        pages: ["/"],
        endpoints: [],
        signed_in: { path: "/", css: "main" },
      });
      yield* saveAccount({ ...who, state: "connected" });
      h.kept.set("stand-in/personal", before);
      return yield* call(check, who);
    })
  );
  assert.ok(
    result._tag === "Success" && result.success.state === "connected",
    JSON.stringify(result)
  );
  assert.deepEqual(h.kept.get("stand-in/personal")?.cookies, [extended]);
});

const holding = (...cookies: Saved["cookies"]) => ({ ...before, cookies });

for (const [field, change] of [
  ["expiry", extended],
  ["secure flag", { ...cookie, secure: false }],
  ["HTTP-only flag", { ...cookie, http_only: false }],
  ["SameSite policy", { ...cookie, same_site: "Lax" }],
] as const) {
  test(`a cookie's changed ${field} is saved, and does not cost an overlapping call its new value`, () => {
    const rotated = { ...cookie, value: "rotated" };
    const merged = (stored: Saved, after: Saved) =>
      rebased(stored, before, after).cookies;
    assert.deepEqual(merged(before, holding(change)), [change]);
    assert.deepEqual(merged(holding(change), holding(rotated)), [rotated]);
    assert.deepEqual(merged(holding(rotated), holding(change)), [rotated]);
    assert.deepEqual(merged(holding(change), holding()), []);
    assert.deepEqual(merged(holding(rotated), holding()), [rotated]);
  });
}
