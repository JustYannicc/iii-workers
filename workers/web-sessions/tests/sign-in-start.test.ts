// Where the tab of a person's sign-in starts, and what a tab does that comes right after another.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { start, stop } from "../src/browser-contracts.ts";
import { stockBrowser } from "../src/browser-stock.ts";
import { Browser } from "../src/browser.ts";
import { continueSignIn, register, signIn } from "../src/contracts.ts";
import type { Site } from "../src/contracts.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";
import { app, shop, SHOWS, who, world } from "./unconfirmed-world.ts";

const { sign_in: _form, ...formless } = shop;

/** Where the tab is as the person is first asked, for a shop described with `start`. */
const startsAt = async (site: Site) => {
  const visited: string[] = [];
  const browser = fakeBrowser({
    send: async (url) => {
      await Promise.resolve();
      visited.push(url.pathname);
      return new Response(
        url.pathname === "/shop"
          ? '<a class="visitor" href="/form/for-this-visit">Sign in</a>'
          : "Welcome"
      );
    },
  });
  const asked = Promise.withResolvers<string>();
  browser.person = async (tab) => {
    const { path } = await Effect.runPromise(tab.probe({}));
    asked.resolve(path);
    return false;
  };
  const h = harness({ browser, settings: { pace_ms: 0 } });
  const at = await h.run(
    Effect.gen(function* opens() {
      yield* call(register, site);
      yield* call(signIn, who);
      return yield* Effect.promise(async () => await asked.promise);
    })
  );
  assert.ok(at._tag === "Success", JSON.stringify(at));
  return { at: at.success, visited };
};

test("a sign-in opens the page the site names, its form's, or its home", async () => {
  const named = await startsAt({
    ...formless,
    sign_in_start: { path: "/signin" },
  });
  assert.equal(named.at, "/signin");
  assert.equal(named.visited[0], "/signin");
  const form = await startsAt(shop);
  assert.equal(form.at, "/login");
  const neither = await startsAt(formless);
  assert.equal(neither.at, "/");
});

test("a form without an address of its own is reached by the site's button", async () => {
  const { at, visited } = await startsAt({
    ...formless,
    sign_in_start: { click: ".visitor", path: "/shop" },
  });
  assert.equal(at, "/form/for-this-visit");
  assert.deepEqual(visited.slice(0, 2), ["/shop", "/form/for-this-visit"]);
});

test("a button that is gone leaves the person on the page it was on", async () => {
  const w = world();
  w.site.shows = SHOWS.unsure;
  const result = await w.h.run(
    Effect.gen(function* changed() {
      yield* call(register, {
        ...formless,
        sign_in_start: { click: ".visitor", path: "/shop" },
      });
      yield* w.passing("the tab", call(signIn, who));
      yield* w.askedTimes(1);
      const at = w.sent.at(-1)?.path;
      yield* w.press(1, false);
      yield* w.settled;
      return at;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success, "/shop");
});

test("a start page that leaves the site is refused with the description", async () => {
  const result = await world().h.run(
    Effect.flip(
      call(register, {
        ...formless,
        sign_in_start: { path: "//elsewhere.example.com" },
      })
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success._tag, "NotAllowed");
});

test("a new try opens its tab only once the one it replaces is closed", async () => {
  const open: number[] = [];
  const browser = fakeBrowser({
    beforeOpen: () =>
      Effect.sync(() => {
        open.push(browser.opened.open);
      }),
    send: async () => await Promise.resolve(new Response(SHOWS.unsure)),
  });
  const waits = Promise.withResolvers<true>();
  browser.person = async () => {
    waits.resolve(true);
    return await Promise.withResolvers<boolean>().promise;
  };
  const h = harness({ browser, settings: { pace_ms: 0 } });
  const result = await h.run(
    Effect.gen(function* twice() {
      yield* call(register, shop);
      yield* call(signIn, who);
      yield* Effect.promise(async () => await waits.promise);
      yield* call(signIn, who);
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(open, [0, 0]);
});

test("Continue counts when the browser never answers that it was pressed", async () => {
  const w = world();
  // The page keeps the browser from showing its banner: it takes the press, and its wait goes on.
  w.h.browser.neverAnswers = true;
  const result = await w.h.run(
    Effect.gen(function* stuck() {
      yield* w.registered;
      yield* w.passing("the tab", call(signIn, who));
      yield* w.askedTimes(1);
      const [tab] = [...w.h.browser.tabs.values()];
      assert.ok(tab !== undefined);
      // Back on the shop, on a page that does not say who they are.
      w.site.shows = SHOWS.unsure;
      yield* tab.go(`${app}/`);
      w.site.shows = SHOWS.member;
      const pressed = yield* call(continueSignIn, who);
      assert.equal(pressed.continued, true);
      return yield* w.settled;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success?.state, "connected");
});

/** Opens a tab in a browser that refuses with each of `refusals` before it opens one. */
const openAfter = async (...refusals: string[]) => {
  let starts = 0;
  const worker = serve(
    implement(start, () => {
      const message = refusals[starts];
      starts += 1;
      return message === undefined
        ? Effect.succeed({ session_id: "stand-in" })
        : Effect.die(new Error(message));
    }),
    implement(stop, () => Effect.succeed({ ok: true }))
  ).pipe(Layer.provideMerge(testLayer({ name: "web-sessions" })));
  const opened = await Effect.runPromise(
    Effect.gen(function* opens() {
      return yield* (yield* Browser).open({ ttlMs: 10_000, visible: true });
    }).pipe(
      Effect.scoped,
      Effect.result,
      Effect.provide(stockBrowser.pipe(Layer.provide(worker)))
    )
  );
  return { opened: opened._tag, starts };
};
// As iii's browser worker 0.3.11 said it when its last tab had just been stopped.
const CLOSING =
  "handler error: failed to open page: send failed because receiver is gone";

test("a browser that is just shutting down is asked once more, and for nothing else", async () => {
  assert.deepEqual(await openAfter(CLOSING), { opened: "Success", starts: 2 });
  assert.deepEqual(await openAfter(CLOSING, CLOSING), {
    opened: "Failure",
    starts: 2,
  });
  assert.deepEqual(await openAfter("tab limit reached (4)"), {
    opened: "Failure",
    starts: 1,
  });
});
