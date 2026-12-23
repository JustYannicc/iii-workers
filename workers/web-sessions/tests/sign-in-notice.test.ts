// The person signs in and does nothing else: iii notices, saves the sign-in and closes the tab.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { register, signIn } from "../src/contracts.ts";
import type { Site } from "../src/contracts.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";
import { app, key, shop, SHOWS, who, world } from "./unconfirmed-world.ts";

/** A site that keeps no token in its pages, so only where the person is can say it. */
const plain: Site = { ...shop, apis: [], endpoints: [] };
const FORM = '<form><input id="email" autocomplete="username"></form>';

/** A shop whose open page the test moves as the person would, who never presses anything. */
const shopAt = (answers: (path: string) => string) => {
  const browser = fakeBrowser({
    send: async (url) => {
      await Promise.resolve();
      return new Response(answers(url.pathname), {
        headers: { "set-cookie": "sid=first; Path=/" },
      });
    },
  });
  browser.person = async () => await Promise.withResolvers<boolean>().promise;
  const h = harness({
    browser,
    settings: { pace_ms: 0, sign_in_minutes: 15 },
    testClock: true,
  });
  const visit = (path: string) =>
    Effect.suspend(() => {
      const [tab] = [...browser.tabs.values()];
      assert.ok(tab !== undefined, "the tab is still open");
      return tab.go(`${app}${path}`);
    });
  return { browser, h, visit };
};

/** Signs in to `site` by walking the open tab along `paths`, ten seconds on each. */
const walk = async (
  site: Site,
  answers: (path: string) => string,
  paths: readonly string[]
) => {
  const w = world();
  const { browser, h, visit } = shopAt(answers);
  const states: string[] = [];
  const row = w.row.pipe(
    Effect.tap((found) =>
      Effect.sync(() => {
        states.push(found?.state ?? "none");
      })
    )
  );
  const result = await h.run(
    Effect.gen(function* walks() {
      yield* call(register, site);
      yield* w.passing("the tab", call(signIn, who));
      for (const path of paths) {
        yield* visit(path);
        for (let second = 0; second < 40; second += 1) {
          yield* TestClock.adjust(250);
        }
        yield* row;
      }
      return yield* w.wait(
        "the account to connect or the walk to end",
        w.row,
        (found) => found !== undefined
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { browser, h, states };
};

test("a page that shows the member connects the account and closes the tab, with nothing pressed", async () => {
  const { browser, h, states } = await walk(
    shop,
    (path) => (path === "/login" ? FORM : SHOWS.member),
    ["/login", "/welcome"]
  );
  assert.deepEqual(states, ["signing_in", "connected"]);
  assert.equal(browser.opened.open, 0);
  assert.equal(h.kept.get(key)?.cookies[0]?.value, "first");
});

test("leaving the form for the site itself is enough where only one page shows the member", async () => {
  const { states } = await walk(
    plain,
    (path) => {
      if (path === "/login") {
        return FORM;
      }
      return path === "/account" ? SHOWS.member : "Welcome";
    },
    ["/login", "/"]
  );
  assert.deepEqual(states, ["signing_in", "connected"]);
});

test("a member's own page, reached after the form, is noticed by its address", async () => {
  const { states } = await walk(
    {
      ...shop,
      apis: [],
      pages: ["/feed/"],
      signed_in: {
        endpoint: "/feed/",
        redirects: {
          challenge: ["/checkpoint"],
          consent: ["/consent"],
          login: ["/login"],
        },
      },
    },
    (path) => (path === "/login" ? FORM : "Welcome"),
    // The security check on the way asks for nothing we know: the tab is left on it.
    ["/login", "/checkpoint/verify", "/feed/"]
  );
  assert.deepEqual(states, ["signing_in", "signing_in", "connected"]);
});

test("every step of a sign-in is left alone, a password page and a code page too", async () => {
  const visited: string[] = [];
  const { browser, states } = await walk(
    shop,
    (path) => {
      visited.push(path);
      if (path === "/code") {
        return SHOWS.code;
      }
      return path === "/password" ? '<input type="password">' : FORM;
    },
    ["/login", "/password", "/code"]
  );
  assert.deepEqual(states, ["signing_in", "signing_in", "signing_in"]);
  assert.equal(browser.opened.open, 1);
  // Only what the walk itself opened, after the tab's first page.
  assert.deepEqual(visited, ["/login", "/login", "/password", "/code"]);
});

test("a page that only looks signed in is checked once, and the tab stays open", async () => {
  const visited: string[] = [];
  const { browser, states } = await walk(
    plain,
    (path) => {
      visited.push(path);
      return path === "/login" || path === "/account" ? FORM : "Welcome";
    },
    ["/login", "/"]
  );
  assert.deepEqual(states, ["signing_in", "signing_in"]);
  assert.equal(browser.opened.open, 1);
  assert.equal(visited.filter((path) => path === "/account").length, 1);
});

test("an app that keeps its token in the page is noticed once the token is there", async () => {
  const token = '<script>localStorage.setItem("token", "t")</script>';
  const pages = {
    "/account": SHOWS.member,
    "/login": FORM,
    "/ready": `Welcome${token}`,
  };
  const { states } = await walk(
    shop,
    (path) => new Map(Object.entries(pages)).get(path) ?? "Welcome",
    ["/login", "/loading", "/ready"]
  );
  assert.deepEqual(states, ["signing_in", "signing_in", "connected"]);
});
