// Whether an account is signed in is read on the site's own pages only: a page another origin
// shows (an identity provider still showing after a redirect) can match the same selector and
// says nothing about this account.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import { Browser } from "../src/browser.ts";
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

const signedIn = async (to: string | undefined) =>
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* probe() {
        const browser = yield* Browser;
        const tab = yield* browser.open({ ttlMs: 10_000, visible: false });
        return yield* isSignedIn(tab, site, "personal", {
          gapMs: 0,
          mostWaitMs: 1000,
        });
      })
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          browserWhere(to).layer,
          paceWith(0).pipe(Layer.provide(testLayer({ name: "web-sessions" })))
        )
      )
    )
  );

test("the signed-in marker on the site's own page means signed in", async () => {
  assert.equal(await signedIn(undefined), true);
});

test("the same marker on another origin after a redirect is not this account signed in", async () => {
  assert.equal(await signedIn("https://id.example.org/account"), false);
});
