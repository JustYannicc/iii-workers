// The other pages of a check: opened in the order the description lists them, until one does not
// load, and listed on the event when they are left out.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { check, CONTRACT, register } from "../src/contracts.ts";
import type { Site } from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";

const APP = "https://shop.example.com";
const IDP = "https://idp.example.com";
const LOGIN = "https://login.example.com";
const who = { account: "personal", site: "stand-in" };
const key = "stand-in/personal";

const site: Site & { contract: number } = {
  apis: [
    { cookie_path: "/status", origin: LOGIN },
    { cookie_path: "/robots.txt", origin: IDP },
  ],
  contract: CONTRACT,
  endpoints: [],
  id: who.site,
  name: "Shop",
  origins: [APP],
  pages: ["/"],
  signed_in: { css: "main", path: "/" },
};

const cookie = (name: string, domain: string) => ({
  domain,
  name,
  path: "/",
  value: "saved",
});

/** One check of the account, kept with a cookie of each login host. */
const checked = async (
  described: typeof site,
  through: Parameters<typeof fakeBrowser>[0]
) => {
  const h = harness({ browser: fakeBrowser(through) });
  const saved = {
    cookies: [
      cookie("idp", "idp.example.com"),
      cookie("login", "login.example.com"),
    ],
    hosts: [APP, LOGIN, IDP],
    saved_at: "2026-01-01T00:00:00.000Z",
    storage: { [APP]: { token: "key" } },
  };
  const result = await h.run(
    Effect.gen(function* one() {
      yield* call(register, described);
      yield* saveAccount({ ...who, state: "connected" });
      h.kept.set(key, saved);
      return yield* call(check, who);
    })
  );
  return {
    event: h.events.find((e) => e.action === check.id),
    kept: h.kept.get(key),
    result,
    saved,
  };
};

test("a cookie page listed before one that does not load is read and saved", async () => {
  const visits: string[] = [];
  const { event, kept, result } = await checked(site, {
    send: async (url) => {
      visits.push(url.href);
      await Promise.resolve();
      if (url.origin === IDP) {
        throw new Error("no answer");
      }
      return url.origin === LOGIN
        ? new Response("{}", { headers: { "set-cookie": "login=new; Path=/" } })
        : new Response("<main>Ada</main>");
    },
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(visits.slice(-2), [`${LOGIN}/status`, `${IDP}/robots.txt`]);
  assert.deepEqual(
    Object.fromEntries(kept?.cookies.map((c) => [c.name, c.value]) ?? []),
    { idp: "saved", login: "new" }
  );
  assert.partialDeepStrictEqual(event, { web: { unread_origins: [IDP] } });
});

test("a check that cannot read an app that renews its key lists every page it left out", async () => {
  const visits: string[] = [];
  const { event, kept, result, saved } = await checked(
    {
      ...site,
      apis: [
        ...(site.apis ?? []),
        {
          auth: [{ header: "authorization", origin: APP, storage: "token" }],
          origin: APP,
        },
      ],
      endpoints: [{ method: "GET", path: "/me" }],
      signed_in: { endpoint: "/me", signed_out: "button.login" },
    },
    {
      // The app moves each time its storage is read.
      beforeStorage: () => `${LOGIN}/moved`,
      send: async (url) => {
        visits.push(url.href);
        return await Promise.resolve(new Response("{}"));
      },
    }
  );
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.equal(result.failure._tag, "SiteUnavailable");
  assert.ok(visits.includes(`${LOGIN}/moved`));
  assert.equal(kept, saved);
  assert.partialDeepStrictEqual(event, {
    web: {
      cookie_counts: [
        { count: 0, host: "login.example.com" },
        { count: 0, host: "idp.example.com" },
      ],
      unread_origins: [APP, LOGIN, IDP],
    },
  });
});
