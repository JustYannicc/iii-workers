// Whether an account is signed in is read on the site's own pages only: a page another origin
// shows (an identity provider still showing after a redirect) can match the same selector and
// says nothing about this account.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import { Browser } from "../src/browser.ts";
import type { Site } from "../src/contracts.ts";
import { paceWith } from "../src/pace.ts";
import { isSignedIn } from "../src/signing.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { describeStandIn } from "./stand-in/site.ts";

const SHOP = "https://shop.example.com";
const site = describeStandIn(SHOP);

const page = (html: string) =>
  new Response(html, { headers: { "content-type": "text/html" } });

/** A browser whose every page shows a signed-in marker; the shop's sends it elsewhere when `to` is set. */
const browserWhere = (to: string | undefined) =>
  fakeBrowser({
    send: async (url) => {
      await Promise.resolve();
      if (url.origin === SHOP && to !== undefined) {
        return new Response(null, { headers: { location: to }, status: 302 });
      }
      return page('<main><p data-user="someone">Signed in</p></main>');
    },
  });

const check = async (
  through: ReturnType<typeof fakeBrowser>,
  description: Site = site
) =>
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* probe() {
        const browser = yield* Browser;
        const tab = yield* browser.open({ ttlMs: 10_000, visible: false });
        return yield* isSignedIn(tab, description, "personal", {
          gapMs: 0,
          mostWaitMs: 1000,
        });
      })
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          through.layer,
          paceWith(0).pipe(Layer.provide(testLayer({ name: "web-sessions" })))
        )
      )
    )
  );

test("the signed-in marker on the site's own page means signed in", async () => {
  assert.equal(await check(browserWhere(undefined)), true);
});

test("the same marker on another origin after a redirect is not this account signed in", async () => {
  assert.equal(
    await check(browserWhere("https://id.example.org/account")),
    false
  );
});

const redirected = (origin: string) =>
  fakeBrowser({
    send: async (url) => {
      await Promise.resolve();
      if (url.pathname === "/account" && !url.search) {
        const destination = new URL("/account", origin);
        destination.searchParams.set("from", "private");
        return Response.redirect(destination);
      }
      return page("<main>Account</main>");
    },
  });

test("a declared page without redirect lists can land on its own path with a query", async () => {
  assert.equal(
    await check(redirected(SHOP), {
      ...site,
      pages: ["/account"],
      signed_in: { endpoint: "/account" },
    }),
    true
  );
});

test("a JSON endpoint without redirect lists still refuses redirects", async () => {
  assert.equal(
    await check(redirected(SHOP), {
      ...site,
      pages: [],
      signed_in: { endpoint: "/account" },
    }),
    false
  );
});

// The Fetch API's Response refuses a status above 599, and LinkedIn answers 999: the same answer
// with only its status replaced stands in for one.
const answerWith = (status: number): Response =>
  status <= 599
    ? new Response("{}", { status })
    : Object.defineProperty(new Response("{}", { status: 599 }), "status", {
        value: status,
      });

const answering = (status: number) =>
  fakeBrowser({
    send: async (url) => {
      await Promise.resolve();
      return url.pathname === "/api/me"
        ? answerWith(status)
        : page("<main>Shop</main>");
    },
  });

const api: Site = { ...site, pages: [], signed_in: { endpoint: "/api/me" } };

for (const status of [429, 500, 502, 503, 999]) {
  test(`an API check the site refuses with ${status} is told as refused, not signed out`, async () => {
    await assert.rejects(check(answering(status), api), {
      why: "check_refused",
      check_status: status,
    });
  });
}

for (const status of [401, 403, 404]) {
  test(`an API check answered ${status} means signed out`, async () => {
    assert.equal(await check(answering(status), api), false);
  });
}

for (const origin of ["https://id.example.org", "https://other.example.com"]) {
  test(`an identical path on ${origin} cannot confirm the account`, async () => {
    await assert.rejects(
      check(redirected(origin), {
        ...site,
        origins: [SHOP, "https://other.example.com"],
        signed_in: {
          endpoint: "/account",
          redirects: { login: [], consent: [], challenge: [] },
        },
      }),
      (error: Error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /unexpected_redirect/u);
        assert.doesNotMatch(
          error.message,
          /private|example\.org|other\.example/u
        );
        return true;
      }
    );
  });
}

test("an unknown document status lets the exact page decide sign-in", async () => {
  const through = fakeBrowser({
    hideNavigationStatus: true,
    send: async () => await Promise.resolve(page("<main>Account</main>")),
  });
  assert.equal(
    await check(through, {
      ...site,
      pages: ["/account"],
      signed_in: { endpoint: "/account" },
    }),
    true
  );
});

/** The page that shows who is signed in, or the page the site sent the tab to, with `status`. */
const showing = (html: string, status: number, at = SHOP) =>
  fakeBrowser({
    send: async (url) => {
      await Promise.resolve();
      return url.origin === at
        ? new Response(html, {
            headers: { "content-type": "text/html" },
            status,
          })
        : Response.redirect(new URL("/account", at));
    },
  });

for (const status of [429, 500, 503]) {
  for (const at of [SHOP, "https://id.example.org"]) {
    test(`an error page with ${status} at ${at} is no sign-out: the check could not finish`, async () => {
      await assert.rejects(check(showing("<main>Later</main>", status, at)), {
        _tag: "SiteUnavailable",
        reason: `the site answered ${status} to the sign-in check; nothing was changed`,
      });
    });
  }
}

for (const [what, html, status, yes] of [
  ["shows the account", "<main data-user>Me</main>", 503, true],
  ["asks to sign in", '<input id="pw">', 503, false],
  ["is not found", "<main>Nothing here</main>", 404, false],
  ["is refused", "<main>Not for you</main>", 403, false],
  ["is fine and shows nobody", "<main>Shop</main>", 200, false],
] as const) {
  test(`a page with ${status} that ${what} means ${yes ? "signed in" : "signed out"}`, async () => {
    assert.equal(await check(showing(html, status)), yes);
  });
}

const { sign_in: _form, ...withoutForm } = site;
const PROVIDER = "https://id.example.org";
for (const [what, html, at] of [
  ["the login button it names", '<a class="visitor">Log in</a>', SHOP],
  ["any sign-in form", '<input autocomplete="username">', SHOP],
  ["a sign-in form at its provider", '<input type="password">', PROVIDER],
  ["a captcha at its provider", '<div class="g-recaptcha"></div>', PROVIDER],
] as const) {
  test(`an error page with ${what} is a sign-out on a site whose form is not described`, async () => {
    const described: Site = {
      ...withoutForm,
      signed_in: {
        css: "[data-user]",
        path: "/account",
        signed_out: ".visitor",
      },
    };
    assert.equal(await check(showing(html, 503, at), described), false);
  });
}

const accountPage: Site = {
  ...site,
  pages: ["/account"],
  signed_in: { endpoint: "/account" },
  trouble: { confirm_identity: ["#identity"] },
};

for (const [html, reason] of [
  ['<input id="pw">', "signed_out"],
  ['<div class="g-recaptcha"><p>Check the box</p></div>', "captcha"],
  ['<input id="otp">', "second_factor"],
  ['<div id="identity"><p>Confirm it is you</p></div>', "confirm_identity"],
] as const) {
  test(`unknown status still respects ${reason} on the check page`, async () => {
    const through = fakeBrowser({
      hideNavigationStatus: true,
      send: async (url) =>
        await Promise.resolve(
          page(url.pathname === "/account" ? html : "Home")
        ),
    });
    const result = check(through, accountPage);
    if (reason === "signed_out") {
      assert.equal(await result, false);
    } else {
      await assert.rejects(result, { why: reason });
    }
  });
}

for (const status of [429, 503]) {
  test(`HTTP ${status} on the check page retains the refusal status`, async () => {
    const through = fakeBrowser({
      send: async (url) =>
        await Promise.resolve(
          url.pathname === "/account"
            ? new Response("Refused", { status })
            : page("Home")
        ),
    });
    await assert.rejects(check(through, accountPage), {
      why: "check_refused",
      check_status: status,
    });
  });
}

const redirecting: Site = {
  ...site,
  signed_in: {
    endpoint: "/account",
    redirects: { login: ["/login"], consent: [], challenge: ["/checkpoint"] },
  },
};

for (const [path, html, why] of [
  ["/login", '<div class="g-recaptcha"><p>Check the box</p></div>', "captcha"],
  ["/checkpoint/verify", '<input id="otp">', "second_factor"],
] as const) {
  test(`a redirect to ${path} that asks for a ${why} says so`, async () => {
    const through = fakeBrowser({
      send: async (url) => {
        await Promise.resolve();
        if (url.pathname === "/account") {
          return Response.redirect(new URL(path, SHOP));
        }
        return page(url.pathname === path ? html : "Home");
      },
    });
    await assert.rejects(check(through, redirecting), { why });
  });
}

test("a refused page that shows a captcha asks for the captcha", async () => {
  const through = fakeBrowser({
    send: async (url) => {
      await Promise.resolve();
      if (url.pathname === "/account") {
        return Response.redirect(new URL("/login", SHOP));
      }
      return url.pathname === "/login"
        ? new Response('<div class="g-recaptcha"><p>Check the box</p></div>', {
            headers: { "content-type": "text/html" },
            status: 403,
          })
        : page("Home");
    },
  });
  await assert.rejects(check(through, redirecting), { why: "captcha" });
});

test("an API check that never got an answer is this server's, not a sign-out", async () => {
  const through = fakeBrowser({
    send: async (url) => {
      if (url.pathname === "/api/me") {
        throw new Error("connection reset");
      }
      return await Promise.resolve(page("<main>Shop</main>"));
    },
  });
  await assert.rejects(check(through, api), { why: "sign_in_unavailable" });
});
