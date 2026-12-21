// A missing load event does not make a page unusable, but its URL cannot prove sign-in.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { execute, navigate, start, stop } from "../src/browser-contracts.ts";
import { stockBrowser } from "../src/browser-stock.ts";
import { Browser } from "../src/browser.ts";
import { paceWith } from "../src/pace.ts";
import { isSignedIn } from "../src/signing.ts";
import { describeStandIn } from "./stand-in/site.ts";

const origin = "https://shop.example.com";
const endpoint = "/account";

test("a usable navigation timeout permits ordinary reads but cannot prove sign-in", async () => {
  let path = "/";
  const worker = serve(
    implement(start, () => Effect.succeed({ session_id: "stand-in" })),
    implement(stop, () => Effect.succeed({ ok: true })),
    implement(navigate, ({ url }) => {
      path = new URL(url).pathname;
      return Effect.succeed({ ok: true, timed_out: path === endpoint, url });
    }),
    implement(execute, () =>
      Effect.succeed({
        ok: true,
        result: { matched: [], origin, path, status: 200 },
      })
    )
  ).pipe(Layer.provideMerge(testLayer({ name: "web-sessions" })));
  const result = await Effect.runPromise(
    Effect.gen(function* check() {
      const tab = yield* (yield* Browser).open({
        ttlMs: 10_000,
        visible: false,
      });
      assert.equal(yield* tab.go(origin + endpoint), origin + endpoint);
      assert.equal((yield* tab.probe({})).path, endpoint);
      const site = {
        ...describeStandIn(origin),
        pages: [endpoint],
        signed_in: { endpoint },
      };
      return yield* isSignedIn(tab, site, "personal", {
        gapMs: 0,
        mostWaitMs: 1000,
      }).pipe(Effect.result);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(stockBrowser, paceWith(0)).pipe(Layer.provide(worker))
      )
    )
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "BrowserFailed");
  assert.equal(path, endpoint);
});
