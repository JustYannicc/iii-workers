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

/** A shop whose login host is one of its own origins too, and has a cookie page. */
const shared = {
  ...site,
  apis: [{ cookie_path: "/robots.txt", origin: LOGIN }],
  origins: [APP, LOGIN, IDP],
};

test("a check keeps the login's cookies though another of the site's pages asks to sign in", async () => {
  const visits: string[] = [];
  const { event, kept, result } = await checked(shared, {
    send: async (url) => {
      visits.push(url.href);
      await Promise.resolve();
      if (url.href === `${LOGIN}/robots.txt`) {
        return new Response("User-agent: *", {
          headers: { "set-cookie": "login=new; Path=/" },
        });
      }
      return url.origin === IDP
        ? new Response('<form><input type="password"></form>', {
            headers: { "set-cookie": "idp=visitor; Path=/" },
          })
        : new Response("<main>Ada</main>");
    },
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.state, "connected");
  // Never the login host's own home, which could change what was just read.
  assert.deepEqual(visits.slice(-2), [`${LOGIN}/robots.txt`, `${IDP}/`]);
  assert.ok(!visits.includes(`${LOGIN}/`));
  assert.deepEqual(
    Object.fromEntries(kept?.cookies.map((c) => [c.name, c.value]) ?? []),
    { idp: "saved", login: "new" },
    "the login's cookie is read, and nothing of the form's page is kept"
  );
  assert.partialDeepStrictEqual(event, {
    web: {
      cookie_counts: [{ count: 1, host: "login.example.com" }],
      login_cookies: [{ name: "login", renewed: true }],
      unread_origins: [IDP, LOGIN],
    },
  });
  assert.doesNotMatch(JSON.stringify(event), /:"(?:new|saved)"/u);
});

test("a check reads the login's cookies again after the site's other pages, which can change them", async () => {
  const visits: string[] = [];
  const { event, kept, result } = await checked(shared, {
    send: async (url) => {
      visits.push(url.href);
      await Promise.resolve();
      return url.href === `${LOGIN}/robots.txt`
        ? new Response("User-agent: *", {
            headers: { "set-cookie": `login=${visits.length}; Path=/` },
          })
        : new Response("<main>Ada</main>");
    },
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(visits.slice(-3), [
    `${LOGIN}/robots.txt`,
    `${IDP}/`,
    `${LOGIN}/robots.txt`,
  ]);
  assert.equal(
    kept?.cookies.find((c) => c.name === "login")?.value,
    String(visits.length)
  );
  assert.partialDeepStrictEqual(event, {
    web: { cookie_counts: [{ count: 1, host: "login.example.com" }] },
  });
  assert.doesNotMatch(JSON.stringify(event), /unread_origins/u);
});

test("a login cookie that is still the same is not called renewed", async () => {
  const { event, result } = await checked(shared, {
    send: async (url) =>
      await Promise.resolve(
        new Response(url.origin === APP ? "<main>Ada</main>" : "Hello")
      ),
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.partialDeepStrictEqual(event, {
    web: { login_cookies: [{ name: "login", renewed: false }] },
  });
});

test("a login cookie that was not saved before is neither called renewed nor the same", async () => {
  const added = await checked(shared, {
    send: async (url) =>
      await Promise.resolve(
        new Response(url.origin === APP ? "<main>Ada</main>" : "Hello", {
          headers:
            url.origin === LOGIN ? { "set-cookie": "session=1; Path=/" } : {},
        })
      ),
  });
  assert.ok(added.result._tag === "Success", JSON.stringify(added.result));
  const web = JSON.stringify(added.event?.web);
  assert.match(web, /"name":"session"[^}]*\}/u);
  assert.doesNotMatch(web, /"name":"session"[^}]*renewed/u);
});

test("a login's page whose first read is cut off and whose second works is not said to be unread", async () => {
  let reads = 0;
  const { event, kept, result } = await checked(shared, {
    beforeCookies: () => {
      reads += 1;
      // The app's own page is read first, then the login's.
      if (reads === 2) {
        throw new Error("cut off");
      }
    },
    send: async (url) =>
      await Promise.resolve(
        url.origin === LOGIN
          ? new Response("Hello", {
              headers: { "set-cookie": "login=new; Path=/" },
            })
          : new Response("<main>Ada</main>")
      ),
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(kept?.cookies.find((c) => c.name === "login")?.value, "new");
  const web = JSON.stringify(event?.web);
  assert.doesNotMatch(web, /unread_origins/u);
  assert.match(web, /"renewed":true/u);
});
