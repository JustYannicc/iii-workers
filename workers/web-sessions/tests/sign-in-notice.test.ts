// The person signs in and does nothing else: iii notices, saves the sign-in and closes the tab.
import assert from "node:assert/strict";

import { Effect, Predicate } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call } from "iii-effect";
import { test } from "vitest";

import { endSignIn, register, signIn } from "../src/contracts.ts";
import type { Site } from "../src/contracts.ts";
import { firstWords } from "../src/sign-in-banner.ts";
import { endedAs } from "../src/sign-in-notice.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";
import {
  app,
  key,
  provider,
  shop,
  SHOWS,
  who,
  world,
} from "./unconfirmed-world.ts";

/** A site that keeps no token in its pages, so only where the person is can say it. */
const plain: Site = { ...shop, apis: [], endpoints: [] };
const FORM = '<form><input id="email" autocomplete="username"></form>';

/** A shop whose open page the test moves as the person would, who never presses anything. */
const shopAt = (answers: (path: string, host: string) => string) => {
  const browser = fakeBrowser({
    send: async (url) => {
      await Promise.resolve();
      return new Response(answers(url.pathname, url.host), {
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
      return tab.go(new URL(path, app).href);
    });
  return { browser, h, visit };
};

/** What the sign-in says of itself, apart from the call that opened it. */
const isOwnEvent = (event: WideEvent) => event.action === `${signIn.id}#person`;

/** Signs in to `site` by walking the open tab along `paths`, ten seconds on each. */
const walk = async (
  site: Site,
  answers: (path: string, host: string) => string,
  paths: readonly string[],
  /** What the person does at the end of the walk. */
  last: "cancels" | "closes" | "nothing" | "starts again" = "nothing",
  /** How often iii looks at a page before they go on. */
  looks = 5
) => {
  const w = world();
  const { browser, h, visit } = shopAt(answers);
  const states: string[] = [];
  const whys: (string | undefined)[] = [];
  const row = w.row.pipe(
    Effect.tap((found) =>
      Effect.sync(() => {
        states.push(found?.state ?? "none");
        whys.push(found?.why);
      })
    )
  );
  const result = await h.run(
    Effect.gen(function* walks() {
      yield* call(register, site);
      yield* w.passing("the tab", call(signIn, who));
      for (const path of paths) {
        yield* visit(path);
        for (let quarter = 0; quarter < looks * 8; quarter += 1) {
          yield* TestClock.adjust(250);
        }
        yield* row;
      }
      if (last === "closes") {
        browser.close();
        yield* w.wait(
          "the sign-in to end",
          w.row,
          (found) => found?.active_sign_in === null
        );
        yield* row;
      }
      if (last === "cancels") {
        const open = (yield* w.row)?.active_sign_in ?? undefined;
        assert.ok(open !== undefined, "the sign-in is open");
        const ended = yield* call(endSignIn, { ...who, sign_in: open });
        assert.deepEqual(ended, { ended: true });
      }
      if (last === "starts again") {
        yield* w.passing("the second tab", call(signIn, who));
      }
      if (last === "cancels" || last === "starts again") {
        yield* w.wait(
          "the sign-in's own event",
          Effect.sync(() => h.events.some(isOwnEvent)),
          (said) => said
        );
        yield* row;
      }
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { browser, h, states, whys };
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

/** ASVZ's shape: the app signs in on another host, which the site does not list. */
const away = "https://login.example.org";
const secondHost: Site = {
  ...shop,
  contract: 4,
  pages: ["/tn"],
  signed_in: { endpoint: "/member", signed_out: ".visitor" },
};
const { sign_in: _none, ...withoutForm } = secondHost;

test("a sign-in on another host connects once the app is back with its token", async () => {
  const token = '<script>localStorage.setItem("token", "t")</script>';
  let back = false;
  const { browser, states } = await walk(
    withoutForm,
    (path, host) => {
      if (host === new URL(away).host) {
        return path === "/choose" ? "<button>Go on</button>" : FORM;
      }
      if (path === "/member") {
        return "{}";
      }
      back ||= path === "/tn/memberships";
      return back ? `Welcome${token}` : SHOWS.visitor;
    },
    ["/", `${away}/login`, `${away}/choose`, "/tn/memberships"]
  );
  assert.deepEqual(states, [
    "signing_in",
    "signing_in",
    "signing_in",
    "connected",
  ]);
  assert.equal(browser.opened.open, 0);
});

test("a tab closed right after signing in is put to the site's check before anything fails", async () => {
  // The member's page shows itself only on /account, which they never opened.
  const pages = new Map([
    ["/account", SHOWS.member],
    ["/login", FORM],
  ]);
  const { h, states } = await walk(
    { ...plain, ends_by_hand: true },
    (path) => pages.get(path) ?? "Welcome",
    ["/login", "/"],
    "closes"
  );
  assert.deepEqual(states, ["signing_in", "signing_in", "connected"]);
  assert.equal(h.kept.get(key)?.cookies[0]?.value, "first");
});

test("a tab closed before they are in is only an unfinished sign-in", async () => {
  const { browser, h, states } = await walk(
    plain,
    () => FORM,
    ["/login"],
    "closes"
  );
  assert.deepEqual(states, ["signing_in", "needs_person"]);
  assert.equal(h.kept.size, 0);
  // Nothing was held of it, so no other tab asked the site.
  assert.equal(browser.opened.count, 1);
});

test("a page to reset the password on, or to wait for a mail, is never left by iii", async () => {
  const visited: string[] = [];
  const { states } = await walk(
    plain,
    (path) => {
      visited.push(path);
      return path === "/reset" ? '<input type="email">' : "Check your inbox";
    },
    ["/login", "/reset", "/magic-link"]
  );
  assert.deepEqual(states, ["signing_in", "signing_in", "signing_in"]);
  assert.ok(!visited.includes("/account"));
});

test("a page that waits for a mail is left alone too where the site lists every page by stars", async () => {
  const visited: string[] = [];
  const { states } = await walk(
    { ...plain, pages: [...plain.pages, "/*", "/*/", "/*/*", "/**"] },
    (path) => {
      visited.push(path);
      return path === "/login" ? FORM : "Check your inbox";
    },
    ["/login", "/magic-link", "/login/sent"]
  );
  assert.deepEqual(states, ["signing_in", "signing_in", "signing_in"]);
  assert.ok(!visited.includes("/account"));
});

test("a site whose person has more to do in the tab waits for their button", async () => {
  const { states } = await walk(
    { ...shop, ends_by_hand: true },
    (path) => (path === "/login" ? FORM : SHOWS.member),
    ["/login", "/welcome"]
  );
  assert.deepEqual(states, ["signing_in", "signing_in"]);
});

/** Whether the check ran after so many looks at a page that only follows the form. */
const checkedAfter = async (looks: number) => {
  const visited: string[] = [];
  await walk(
    plain,
    (path) => {
      visited.push(path);
      return path === "/login" ? FORM : "Welcome";
    },
    ["/login", "/"],
    "nothing",
    looks
  );
  return visited.includes("/account");
};

test("five looks after the form are needed, not four, where only the address says it", async () => {
  assert.equal(await checkedAfter(4), false);
  assert.equal(await checkedAfter(6), true);
});

test("somebody who signed out again before closing the tab stays signed out", async () => {
  let out = false;
  const { browser, h, states } = await walk(
    { ...plain, ends_by_hand: true },
    (path) => {
      out ||= path === "/bye";
      return path === "/login" || out ? SHOWS.visitor : SHOWS.member;
    },
    ["/login", "/", "/bye"],
    "closes"
  );
  assert.equal(states.at(-1), "needs_person");
  assert.equal(h.kept.size + h.unconfirmed.size, 0);
  assert.equal(browser.opened.count, 1);
});

test("a visitor who closes the tab on a page that says nothing keeps nothing", async () => {
  const { h, states } = await walk(
    plain,
    (path) => (path === "/login" ? FORM : "Help"),
    ["/login", "/help"],
    "closes"
  );
  assert.deepEqual(states, ["signing_in", "signing_in", "needs_person"]);
  assert.equal(h.kept.size + h.unconfirmed.size, 0);
});

test("what a closed tab held can be checked again when the site could not tell", async () => {
  const { h, states } = await walk(
    { ...plain, ends_by_hand: true },
    (path) => {
      if (path === "/login") {
        return FORM;
      }
      return path === "/" ? SHOWS.member : SHOWS.unsure;
    },
    ["/login", "/"],
    "closes"
  );
  assert.equal(states.at(-1), "needs_person");
  const kept = h.unconfirmed.get(key);
  assert.equal(kept?.session.cookies[0]?.value, "first");
  assert.ok((kept.session.hosts ?? []).includes(app));
});

test("a site that keeps part of a sign-in on another host asks no closed tab, and says to leave it open", async () => {
  const login = "https://login.example.com";
  const spread: Site = { ...plain, ends_by_hand: true, origins: [app, login] };
  const { browser, states } = await walk(
    spread,
    (path) => (path === "/login" ? FORM : SHOWS.member),
    ["/login", "/"],
    "closes"
  );
  assert.equal(states.at(-1), "needs_person");
  assert.equal(browser.opened.count, 1);
  const { ends_by_hand: _by, ...itself } = spread;
  assert.match(
    firstWords(itself, "home"),
    /Leave this tab open until Connections says Connected\.$/u
  );
  assert.doesNotMatch(firstWords(plain, "home"), /Leave this tab open/u);
});

for (const [where, bye] of [
  ["another host", "https://www.example.org/bye"],
  ["a sign-in page that asks for nothing", "/login/bye"],
] as const) {
  test(`signing out onto ${where} before closing the tab connects nothing`, async () => {
    const { h, states } = await walk(
      { ...plain, ends_by_hand: true },
      (path) => {
        if (path === "/login") {
          return FORM;
        }
        return path.endsWith("/bye") ? "Bye" : SHOWS.member;
      },
      ["/login", "/", bye],
      "closes"
    );
    assert.equal(states.at(-1), "needs_person");
    assert.equal(h.kept.size + h.unconfirmed.size, 0);
  });
}

test("a tab closed while iii reads its page still connects what the page held before", async () => {
  const w = world();
  let closing = false;
  let closed = 0;
  const browser = fakeBrowser({
    beforeStorage: () => {
      if (closing) {
        closing = false;
        closed += 1;
        browser.close();
      }
    },
    send: async (url) =>
      await Promise.resolve(
        new Response(url.pathname === "/login" ? FORM : SHOWS.member, {
          headers: { "set-cookie": "sid=first; Path=/" },
        })
      ),
  });
  browser.person = async () => await Promise.withResolvers<boolean>().promise;
  const h = harness({ browser, settings: { pace_ms: 0 }, testClock: true });
  const result = await h.run(
    Effect.gen(function* closes() {
      yield* call(register, { ...plain, ends_by_hand: true });
      yield* w.passing("the tab", call(signIn, who));
      const [tab] = [...browser.tabs.values()];
      assert.ok(tab !== undefined);
      yield* tab.go(`${app}/`);
      const pass = Effect.repeat(TestClock.adjust(250), { times: 23 });
      yield* pass;
      assert.equal(closed, 0);
      closing = true;
      yield* tab.go(`${app}/profiles`);
      yield* pass;
      assert.equal(closed, 1);
      return yield* w.wait(
        "the sign-in to end",
        w.row,
        (found) => found?.active_sign_in === null
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success?.state, "connected");
});

test("a page that showed them signed in as its tab closed is one to check again, though it was never read", async () => {
  const w = world();
  let closing = false;
  const shows = new Map([
    ["/account", SHOWS.unsure],
    ["/login", FORM],
    ["/profiles", SHOWS.member],
  ]);
  const browser = fakeBrowser({
    beforeStorage: () => {
      if (closing) {
        closing = false;
        browser.close();
      }
    },
    send: async (url) =>
      await Promise.resolve(
        new Response(shows.get(url.pathname) ?? "Help", {
          headers: { "set-cookie": "sid=first; Path=/" },
        })
      ),
  });
  browser.person = async () => await Promise.withResolvers<boolean>().promise;
  const h = harness({ browser, settings: { pace_ms: 0 }, testClock: true });
  const result = await h.run(
    Effect.gen(function* closes() {
      yield* call(register, { ...plain, ends_by_hand: true });
      yield* w.passing("the tab", call(signIn, who));
      const [tab] = [...browser.tabs.values()];
      assert.ok(tab !== undefined);
      yield* tab.go(`${app}/help`);
      const pass = Effect.repeat(TestClock.adjust(250), { times: 23 });
      yield* pass;
      closing = true;
      yield* tab.go(`${app}/profiles`);
      yield* pass;
      assert.equal(closing, false);
      return yield* w.wait(
        "the sign-in to end",
        w.row,
        (found) => found?.active_sign_in === null
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success?.why, "not_confirmed");
  assert.equal(h.unconfirmed.size, 1);
});

/** Cloudflare's page before a site's own, and the script it adds to a page that is the site's. */
const cloudflare = (script: string, body: string) =>
  `<html><head><script src="/cdn-cgi/challenge-platform/${script}"></script></head><body>${body}</body></html>`;
const WALL = cloudflare("h/g/orchestrate/chl_page/v1", "<p>Wait</p>");
const BESIDE = "scripts/jsd/main.js";

/** A checkbox of a captcha's, which can be all of a page or stand beside a form. */
const BOX = SHOWS.captcha;

/** What a page can say of the person: in its title, its text and its address. */
const PERSON = { mail: "ada.private@example.com", name: "Ada Lovelace" };
const NAMED = `<title>${PERSON.name} (${PERSON.mail})</title><p>${PERSON.name}</p>`;

/** A shop that shows this page everywhere but where its check looks: nobody is in there. */
const on = (page: string) => (path: string) =>
  path === "/account" ? SHOWS.visitor : page;

/** What the sign-in's own wide event says of the page it ended on. */
const lastPage = ({ events }: Awaited<ReturnType<typeof walk>>["h"]) => {
  const own = events.find(isOwnEvent);
  assert.ok(own !== undefined, "the sign-in has an event of its own");
  assert.doesNotMatch(
    JSON.stringify(own),
    /example\.com|authorize|lovelace|ada\.private/iu
  );
  // Nor does any other event of the run hold what the page says of the person.
  assert.doesNotMatch(JSON.stringify(events), /lovelace|ada\.private/iu);
  const { web } = own;
  assert.ok(Predicate.isObject(web));
  return Predicate.hasProperty(web, "last_page") ? web.last_page : undefined;
};

test.each([
  {
    page: "a security check of the provider's",
    path: `${provider}/authorize`,
    says: { at: "elsewhere", captcha: false, shows: "security_check" },
    shown: WALL,
  },
  {
    page: "a page with nothing but a captcha",
    path: `${provider}/authorize`,
    says: { at: "elsewhere", captcha: true, shows: "nothing_known" },
    shown: BOX,
  },
  {
    page: "a form with a captcha beside it",
    path: `${provider}/authorize`,
    says: { at: "elsewhere", captcha: true, shows: "form" },
    shown: `${SHOWS.form}${BOX}`,
  },
  {
    page: "a code's page",
    path: `${provider}/code`,
    says: { at: "elsewhere", captcha: false, shows: "second_factor" },
    shown: SHOWS.code,
  },
  {
    page: "a page to confirm who they are",
    path: "/identity",
    says: { at: "site", captcha: false, shows: "confirm_identity" },
    shown: SHOWS.identity,
  },
  {
    page: "the provider's form",
    path: `${provider}/authorize`,
    says: { at: "elsewhere", captcha: false, shows: "form" },
    shown: SHOWS.form,
  },
  {
    page: "a provider's page with a plain text field and a captcha",
    path: `${provider}/authorize`,
    says: { at: "elsewhere", captcha: true, shows: "form" },
    shown: `<input type="text">${BOX}`,
  },
  {
    page: "the site as a visitor sees it",
    path: "/",
    says: { at: "site", captcha: false, shows: "signed_out" },
    shown: cloudflare(BESIDE, `${SHOWS.visitor}<input type="email">`),
  },
  {
    page: "a page that shows both a member and a visitor",
    path: "/",
    says: { at: "site", captcha: false, shows: "signed_out" },
    shown: `${SHOWS.member}${SHOWS.visitor}`,
  },
  {
    page: "a provider's page that looks like the site's own for a member",
    path: `${provider}/authorize`,
    says: { at: "elsewhere", captcha: false, shows: "form" },
    shown: `${SHOWS.member}${SHOWS.form}`,
  },
  {
    page: "a page iii knows nothing of",
    path: `${provider}/authorize`,
    says: { at: "elsewhere", captcha: false, shows: "nothing_known" },
    shown: SHOWS.unsure,
  },
])(
  "a tab closed on $page is said as that, whatever it says of the person",
  async ({ path, says, shown }) => {
    const hint = `${path}?login_hint=${encodeURIComponent(PERSON.mail)}`;
    const bare = await walk(plain, on(shown), [path], "closes");
    const named = await walk(plain, on(`${NAMED}${shown}`), [hint], "closes");
    assert.equal(bare.states.at(-1), "needs_person");
    assert.deepEqual(lastPage(bare.h), says);
    assert.equal(named.states.at(-1), "needs_person");
    assert.deepEqual(lastPage(named.h), says);
  }
);

/** How the row of an unfinished sign-in reads, by the last page and what the person did there. */
const endsAs = async (
  shown: string,
  path = `${provider}/authorize`,
  last: "closes" | "nothing" = "closes"
) => {
  const { h, whys } = await walk(
    plain,
    on(shown),
    [path],
    last,
    last === "closes" ? 5 : 460
  );
  assert.equal(h.kept.size, 0);
  return whys.at(-1);
};

test("a sign-in that ends at a security check says so, and not that the tab was closed", async () => {
  assert.equal(await endsAs(WALL), "captcha");
  assert.equal(await endsAs(WALL, undefined, "nothing"), "captcha");
  assert.equal(await endsAs(BOX), "captcha");
  // The form was there: they could have gone on, also when the time ran out.
  for (const form of [SHOWS.form, `${SHOWS.form}${BOX}`]) {
    // oxlint-disable-next-line no-await-in-loop -- one browser and one clock at a time
    assert.equal(await endsAs(form), "sign_in_incomplete");
    // oxlint-disable-next-line no-await-in-loop -- one browser and one clock at a time
    const late = await endsAs(form, undefined, "nothing");
    assert.equal(late, "sign_in_incomplete");
  }
  assert.equal(await endsAs(`<input type="text">${BOX}`), "sign_in_incomplete");
  assert.equal(await endsAs(SHOWS.unsure), "sign_in_incomplete");
  // The site's own pages can have a captcha for something else.
  assert.equal(await endsAs(BOX, "/"), "sign_in_incomplete");
  assert.equal(
    await endsAs(cloudflare(BESIDE, SHOWS.visitor), "/"),
    "sign_in_incomplete"
  );
});

/** Why a sign-in ends whose time runs out on a page the site's own check meets too. */
const late = async (shown: string) => {
  const paths = [`${provider}/authorize`];
  const { whys } = await walk(plain, () => shown, paths, "nothing", 460);
  return whys.at(-1);
};

test("a captcha the site's own check meets too counts, unless it stands beside a form to sign in with", async () => {
  assert.equal(await late(`${SHOWS.form}${BOX}`), "sign_in_incomplete");
  // The field is where the captcha's answer goes.
  assert.equal(await late(`<input type="text">${BOX}`), "captcha");
});

/** A page of the provider's, as iii last saw it. */
const seen = (shows: string, asksWho = false) => ({
  asksWho,
  page: { at: "elsewhere", captcha: false, shows },
});

test("only a reason that says little gives way to the page they were on", () => {
  const wall = seen("security_check");
  for (const why of [
    "captcha",
    "check_refused",
    "sign_in_incomplete",
    "unexpected_redirect",
  ] as const) {
    assert.equal(endedAs(why, wall), "captcha");
    assert.equal(endedAs(why, seen("nothing_known")), why);
    assert.equal(endedAs(why, undefined), why);
  }
  for (const why of ["confirm_identity", "consent", "second_factor"] as const) {
    assert.equal(endedAs(why, wall), why);
  }
  assert.equal(endedAs("check_refused", seen("form", true)), "check_refused");
});

test("a sign-in whose time runs out says what page it waited on", async () => {
  const { h, states } = await walk(
    plain,
    () => WALL,
    [`${provider}/authorize`],
    "nothing",
    460
  );
  assert.equal(states.at(-1), "needs_person");
  assert.deepEqual(lastPage(h), {
    at: "elsewhere",
    captcha: false,
    shows: "security_check",
  });
});

test.each(["cancels", "starts again"] as const)(
  "a person who %s at a security check leaves its kind behind",
  async (last) => {
    const { h } = await walk(
      plain,
      () => WALL,
      [`${provider}/authorize`],
      last
    );
    assert.deepEqual(lastPage(h), {
      at: "elsewhere",
      captcha: false,
      shows: "security_check",
    });
  }
);

test("a tab closed on a sign-in that then connects says nothing of a last page", async () => {
  const { h, states } = await walk(
    { ...plain, ends_by_hand: true },
    (path) => {
      if (path === "/login") {
        return FORM;
      }
      return path === "/account" ? SHOWS.member : "Welcome";
    },
    ["/login", "/"],
    "closes"
  );
  assert.equal(states.at(-1), "connected");
  assert.equal(lastPage(h), undefined);
});

test("a sign-in that connects says nothing of a last page", async () => {
  const { h, states } = await walk(shop, () => SHOWS.member, ["/welcome"]);
  assert.equal(states.at(-1), "connected");
  assert.equal(lastPage(h), undefined);
});
