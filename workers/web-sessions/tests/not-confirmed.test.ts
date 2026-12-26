// A person pressed Continue and the site's check gave no yes: what is kept, what is a real no, and
// when the person is asked to press again.
import assert from "node:assert/strict";

import { Effect, Predicate, Tracer } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { BrowserFailed } from "../src/browser.ts";
import type { Tab } from "../src/browser.ts";
import {
  check,
  continueSignIn,
  CONTRACT,
  json,
  listAccounts,
  register,
  run,
  signIn,
} from "../src/contracts.ts";
import type { Site } from "../src/contracts.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, until } from "./harness.ts";
import { app, key, shop, SHOWS, who, world } from "./unconfirmed-world.ts";

test("a check that finds neither sign keeps the whole sign-in and connects nothing", async () => {
  const w = world();
  const result = await w.h.run(
    Effect.gen(function* keep() {
      yield* w.registered;
      return yield* w.signedInOnce();
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { account, started } = result.success;
  assert.equal(account?.state, "needs_person");
  assert.equal(account.why, "not_confirmed");
  assert.deepEqual(account.sign_ins, [
    { id: started.sign_in_id, state: "needs_person", why: "not_confirmed" },
  ]);
  assert.equal(w.h.kept.size, 0);
  const kept = w.h.unconfirmed.get(key);
  assert.equal(kept?.session.cookies[0]?.value, "first");
  assert.equal(kept.session.storage[app]?.token, "token-first");
  assert.deepEqual(kept.session.hosts, [app, app]);
});

for (const [shows, why, asks] of [
  [
    "form",
    "sign_in_incomplete",
    /^It looks like you're still signing in to Shop\./u,
  ],
  [
    "visitor",
    "sign_in_incomplete",
    /^It looks like you're still signing in to Shop\./u,
  ],
  ["captcha", "captcha", /^It looks like you're still signing in to Shop\./u],
  [
    "code",
    "second_factor",
    /^It looks like you're still signing in to Shop\./u,
  ],
  [
    "identity",
    "confirm_identity",
    /^It looks like you're still signing in to Shop\./u,
  ],
] as const) {
  test(`Continue on a page showing ${shows} ends nothing, and the tab connects once they are signed in`, async () => {
    const w = world();
    w.site.shows = SHOWS[shows];
    const result = await w.h.run(
      Effect.gen(function* early() {
        yield* w.registered;
        yield* w.passing("the tab", call(signIn, who));
        yield* w.press(1);
        yield* w.askedTimes(2);
        const during = yield* w.row;
        w.site.shows = SHOWS.member;
        yield* w.press(2);
        return { during, after: yield* w.settled };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.during?.state, "signing_in");
    assert.match(w.asked[1] ?? "", asks);
    assert.equal(result.success.after?.state, "connected");
    assert.equal(w.h.browser.opened.count, 1);
    assert.equal(w.h.unconfirmed.size, 0);
  });

  test(`a tab still showing ${shows} when its time is up is a real no and nothing is kept`, async () => {
    const w = world();
    w.site.shows = SHOWS[shows];
    const result = await w.h.run(
      Effect.gen(function* refuse() {
        yield* w.registered;
        yield* w.passing("the tab", call(signIn, who));
        yield* w.press(1);
        yield* w.press(2, false);
        return yield* w.settled;
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success?.why, why);
    assert.equal(w.h.unconfirmed.size, 0);
  });
}

test("Continue in the middle of signing in leaves the page as it is, and the second one asks the site", async () => {
  const w = world();
  w.site.shows = SHOWS.form;
  const visits = () => w.sent.filter(({ path }) => path === "/account").length;
  const result = await w.h.run(
    Effect.gen(function* twice() {
      yield* w.registered;
      yield* w.passing("the tab", call(signIn, who));
      const loaded = w.sent.length;
      yield* w.press(1);
      yield* w.askedTimes(2);
      assert.equal(w.sent.length, loaded);
      yield* w.press(2);
      yield* w.askedTimes(3);
      assert.equal(visits(), 1);
      // Asked, and nobody is signed in: the tab is back on the page to sign in on.
      assert.equal(w.sent.at(-1)?.path, "/login");
      yield* w.press(3, false);
      yield* w.settled;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

for (const [what, answer] of [
  ["refuses the check", () => new Response("No", { status: 403 })],
  [
    "answers the check with nothing useful",
    () => new Response("", { status: 304 }),
  ],
  ["sends the check somewhere else", () => Response.redirect(`${app}/hello`)],
] as const) {
  test(`a site that ${what} leaves the sign-in kept`, async () => {
    const browser = fakeBrowser({
      send: async (url) =>
        await Promise.resolve(
          url.pathname === "/member" ? answer() : new Response("Welcome")
        ),
    });
    browser.person = async () => await Promise.resolve(true);
    const h = harness({ browser });
    const result = await h.run(
      Effect.gen(function* unsure() {
        yield* call(register, {
          ...shop,
          apis: [],
          pages: ["/member"],
          signed_in: { endpoint: "/member" },
        });
        yield* call(signIn, who);
        return yield* until(
          "the check",
          call(listAccounts, {}),
          (out) => out.accounts[0]?.state === "needs_person"
        );
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.accounts[0]?.why, "not_confirmed");
    assert.equal(h.unconfirmed.size, 1);
  });
}

for (const [what, after, lost] of [
  ["", "Welcome", false],
  [", though the page then shows a visitor", SHOWS.visitor, false],
  [", though the tab's answer to that was lost", SHOWS.visitor, true],
] as const) {
  test(`the token the check took out of the tab is still in what is kept${what}`, async () => {
    const w = world();
    let home = "Welcome";
    // The app writes its token once, as the person signs in, and never again.
    const browser = fakeBrowser({
      send: async (url) => {
        await Promise.resolve();
        if (url.pathname === "/member") {
          home = after;
          return Response.json({}, { status: 401 });
        }
        return new Response(
          url.pathname === "/login"
            ? '<script>localStorage.setItem("token", "the-persons")</script>'
            : home
        );
      },
    });
    browser.person = async (tab) => {
      const { removeCheckStorage } = tab;
      if (lost) {
        Object.assign(tab, {
          removeCheckStorage: (
            ...given: Parameters<Tab["removeCheckStorage"]>
          ) =>
            removeCheckStorage(...given).pipe(
              // The app draws itself again without its key.
              Effect.andThen(tab.go(`${app}/`)),
              Effect.andThen(
                Effect.fail(new BrowserFailed({ reason: "no answer" }))
              )
            ),
        });
      }
      return await Promise.resolve(true);
    };
    const h = harness({ browser, settings: { pace_ms: 0 }, testClock: true });
    const result = await h.run(
      Effect.gen(function* takenAway() {
        yield* call(register, {
          ...shop,
          contract: CONTRACT,
          pages: [],
          signed_in: { endpoint: "/member", signed_out: ".visitor" },
        });
        yield* call(signIn, who);
        return yield* w.wait(
          "the check",
          call(listAccounts, {}),
          (out) => out.accounts[0]?.state === "needs_person"
        );
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.accounts[0]?.why, "not_confirmed");
    assert.equal(
      h.unconfirmed.get(key)?.session.storage[app]?.token,
      "the-persons"
    );
  });
}

/** A member app whose check wants the login choice on two visits, as asvz's does. */
const twoVisits = {
  ...shop,
  contract: CONTRACT,
  pages: [],
  signed_in: { endpoint: "/member", signed_out: ".visitor" },
};

/** The app as `homes` decides it, visit by visit; the person signed in and stands on it. */
const appShowing = (
  homes: (visit: number) => Promise<string>,
  answers: () => number = () => 200
) => {
  let pressed = false;
  let visits = 0;
  const browser = fakeBrowser({
    send: async (url) => {
      if (url.pathname === "/member") {
        return Response.json({}, { status: answers() });
      }
      if (!pressed || url.pathname !== "/") {
        return new Response(
          'Welcome<script>localStorage.setItem("token", "the-persons")</script>'
        );
      }
      visits += 1;
      return new Response(await homes(visits));
    },
  });
  browser.person = async () => {
    pressed = true;
    return await Promise.resolve(true);
  };
  return harness({ browser, settings: { pace_ms: 0 }, testClock: true });
};

for (const [what, second, why, kept] of [
  [
    "seen once, as time runs out, is no sign-out",
    async () => await Promise.withResolvers<string>().promise,
    "not_confirmed",
    1,
  ],
  [
    "seen on both visits is one",
    async () => await Promise.resolve(SHOWS.visitor),
    "sign_in_incomplete",
    0,
  ],
] as const) {
  test(`a login choice ${what}`, async () => {
    const w = world();
    const h = appShowing(async (visit) =>
      visit === 1 ? SHOWS.visitor : await second()
    );
    const result = await h.run(
      Effect.gen(function* slowLine() {
        yield* call(register, twoVisits);
        yield* call(signIn, who);
        return yield* w.wait(
          "the check",
          call(listAccounts, {}),
          (out) => out.accounts[0]?.state === "needs_person"
        );
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.accounts[0]?.why, why);
    assert.equal(h.unconfirmed.size, kept);
  });
}

test("a kept sign-in outlasts a check whose time runs out on the login choice", async () => {
  const w = world();
  // The site is down for the first check. The next one meets the login choice on its first visit,
  // and no answer to its second.
  let down = true;
  let shown = 0;
  const h = appShowing(
    async () => {
      if (down) {
        return "Welcome";
      }
      shown += 1;
      return shown === 1
        ? SHOWS.visitor
        : await Promise.withResolvers<string>().promise;
    },
    () => (down ? 500 : 200)
  );
  const result = await h.run(
    Effect.gen(function* twice() {
      yield* call(register, twoVisits);
      yield* call(signIn, who);
      yield* w.wait(
        "the first check",
        call(listAccounts, {}),
        (out) => out.accounts[0]?.state === "needs_person"
      );
      assert.equal(h.unconfirmed.size, 1);
      down = false;
      const opened = h.browser.opened.count;
      yield* TestClock.adjust("1 minute");
      const checked = yield* w.passing("Check again", call(check, who));
      return { checked, opened: h.browser.opened.count - opened };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.opened, 1);
  assert.equal(result.success.checked.why, "not_confirmed");
  assert.equal(
    h.unconfirmed.get(key)?.session.storage[app]?.token,
    "the-persons"
  );
});

test("a key the site refused is never what is kept once the app has a new one", async () => {
  const w = world();
  let home = "Welcome";
  let accepted = false;
  let asked = 0;
  const browser = fakeBrowser({
    // The app leaves as it is read, until the person presses Continue again.
    beforeStorage: (area) =>
      accepted && asked === 1 && area === "session"
        ? "https://elsewhere.example.com/"
        : undefined,
    send: async (url, init) => {
      await Promise.resolve();
      if (url.pathname === "/member") {
        accepted = new Headers(init.headers).get("authorization") === "new";
        home = '<script>localStorage.setItem("token", "new")</script>';
        return Response.json({}, { status: accepted ? 200 : 401 });
      }
      return new Response(
        url.pathname === "/login"
          ? '<script>localStorage.setItem("token", "refused")</script>'
          : home
      );
    },
  });
  browser.person = async () => {
    asked += 1;
    return await Promise.resolve(true);
  };
  const h = harness({ browser, settings: { pace_ms: 0 }, testClock: true });
  const result = await h.run(
    Effect.gen(function* newKey() {
      yield* call(register, {
        ...shop,
        contract: CONTRACT,
        pages: [],
        signed_in: { endpoint: "/member", signed_out: ".visitor" },
      });
      yield* call(signIn, who);
      return yield* w.wait(
        "the sign-in to end",
        call(listAccounts, {}),
        (out) => out.accounts[0]?.state !== "signing_in"
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(h.unconfirmed.size, 0);
  assert.equal(result.success.accounts[0]?.state, "connected");
  assert.equal(h.kept.get(key)?.storage[app]?.token, "new");
  assert.equal(asked, 2);
});

test("a page that was not ready is asked about again, and the second Continue connects", async () => {
  const w = world();
  w.site.ready = false;
  const result = await w.h.run(
    Effect.gen(function* twice() {
      yield* w.registered;
      yield* w.passing("the tab", call(signIn, who));
      yield* w.press(1);
      yield* w.askedTimes(2);
      const between = yield* w.row;
      assert.equal(w.h.unconfirmed.size, 0);
      w.site.ready = true;
      w.site.shows = SHOWS.member;
      yield* w.press(2);
      return { after: yield* w.settled, between };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.between?.state, "signing_in");
  assert.equal(
    w.asked[1],
    "The page wasn't ready yet. Wait until it has loaded, then press the button."
  );
  assert.equal(result.success.after?.state, "connected");
  assert.equal(w.h.kept.get(key)?.storage[app]?.token, "token-first");
});

test("a page that never gets ready ends at the first time limit with nothing saved", async () => {
  const w = world(2);
  w.site.ready = false;
  const result = await w.h.run(
    Effect.gen(function* never() {
      yield* w.registered;
      yield* w.passing("the tab", call(signIn, who));
      yield* w.askedTimes(1);
      const start = yield* w.time;
      // Pressing again and again buys no more time.
      const pressing = yield* Effect.forkChild(
        Effect.gen(function* insist() {
          for (let n = 1; ; n += 1) {
            yield* w.wait(
              "half a minute",
              w.time,
              (now) => now >= start + n * 30_000
            );
            yield* w.press(n);
          }
        })
      );
      const account = yield* w.settled;
      const elapsed = (yield* w.time) - start;
      pressing.interruptUnsafe();
      return { account, elapsed };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { account, elapsed } = result.success;
  assert.equal(account?.why, "sign_in_incomplete");
  assert.ok(elapsed > 118_000 && elapsed < 135_000, String(elapsed));
  assert.ok(w.asked.length > 2);
  assert.equal(w.h.kept.size + w.h.unconfirmed.size, 0);
});

test("a sign-in that only reached the site's login host is asked about again, never kept", async () => {
  const w = world();
  const loginHost = "https://login.example.com";
  const words: string[] = [];
  const browser = fakeBrowser({
    send: async (url) =>
      await Promise.resolve(
        url.origin === app
          ? Response.redirect(`${loginHost}/wait`)
          : new Response("One moment")
      ),
  });
  browser.person = async (_tab, asked) => {
    words.push(asked);
    return await Promise.resolve(words.length === 1);
  };
  const h = harness({ browser, settings: { pace_ms: 0 }, testClock: true });
  const result = await h.run(
    Effect.gen(function* halfway() {
      yield* call(register, { ...shop, apis: [], origins: [app, loginHost] });
      yield* w.passing("the tab", call(signIn, who));
      return yield* w.settled;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success?.why, "sign_in_incomplete");
  assert.equal(words.length, 2);
  assert.equal(h.unconfirmed.size, 0);
});

test("a newer sign-in replaces one waiting for its second Continue, and the row keeps signing in", async () => {
  const w = world();
  w.site.ready = false;
  const result = await w.h.run(
    Effect.gen(function* replace() {
      yield* w.registered;
      const first = yield* w.passing("the first tab", call(signIn, who));
      yield* w.press(1);
      yield* w.askedTimes(2);
      const second = yield* w.passing("the second tab", call(signIn, who));
      yield* w.askedTimes(3);
      yield* w.wait(
        "the first tab to close",
        Effect.sync(() => w.h.browser.opened.open),
        (open) => open === 1
      );
      const during = yield* w.row;
      w.site.ready = true;
      yield* w.press(3);
      return { after: yield* w.settled, during, first, second };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { after, during, first, second } = result.success;
  assert.equal(during?.state, "signing_in");
  assert.equal(during.active_sign_in, second.sign_in_id);
  assert.deepEqual(after?.sign_ins, [
    {
      id: first.sign_in_id,
      state: "needs_person",
      why: "sign_in_incomplete",
    },
    { id: second.sign_in_id, state: "needs_person", why: "not_confirmed" },
  ]);
});

test("a sign-in replaced while its check runs keeps nothing", async () => {
  const w = world();
  const checking = Promise.withResolvers<true>();
  const answer = Promise.withResolvers<true>();
  w.hooks.onAccount = async () => {
    checking.resolve(true);
    await answer.promise;
  };
  const result = await w.h.run(
    Effect.gen(function* replace() {
      yield* w.registered;
      yield* w.passing("the first tab", call(signIn, who));
      yield* w.press(1);
      yield* w.wait(
        "the first check",
        Effect.sync(() => w.sent.some(({ path }) => path === "/account")),
        Boolean
      );
      yield* Effect.promise(async () => await checking.promise);
      yield* w.passing("the second tab", call(signIn, who));
      yield* w.askedTimes(2);
      answer.resolve(true);
      yield* w.wait(
        "the first tab to close",
        Effect.sync(() => w.h.browser.opened.open),
        (open) => open === 1
      );
      return yield* w.row;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success?.state, "signing_in");
  assert.equal(w.h.unconfirmed.size, 0);
});

test("a Reconnect that is not confirmed leaves the account on its old session", async () => {
  const w = world();
  w.site.shows = SHOWS.member;
  const result = await w.h.run(
    Effect.gen(function* reconnect() {
      yield* w.registered;
      yield* w.signedInOnce();
      const old = structuredClone(w.h.kept.get(key));
      w.site.sid = "second";
      w.site.shows = SHOWS.unsure;
      const { account, started } = yield* w.signedInOnce(true);
      assert.deepEqual(w.h.kept.get(key), old);
      assert.equal(
        w.h.unconfirmed.get(key)?.session.cookies[0]?.value,
        "second"
      );
      w.site.shows = SHOWS.member;
      w.sent.length = 0;
      yield* w.passing(
        "a json call",
        call(json, { ...who, method: "GET", path: "/api/cart" })
      );
      yield* w.passing(
        "a run",
        call(run, {
          ...who,
          intent: "read",
          steps: [{ do: "go", path: "/account" }],
        })
      );
      const checked = yield* w.passing("a check", call(check, who));
      return { account, checked, started };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { account, checked, started } = result.success;
  assert.equal(account?.state, "connected");
  assert.deepEqual(account.sign_ins?.at(-1), {
    id: started.sign_in_id,
    state: "needs_person",
    why: "not_confirmed",
  });
  assert.equal(checked.state, "connected");
  assert.ok(w.sent.length > 2);
  assert.ok(w.sent.every(({ cookie }) => !cookie.includes("second")));
  // The kept one is still there for later.
  assert.equal(w.h.unconfirmed.size, 1);
});

test("no call of a service worker opens a sign-in that is not confirmed", async () => {
  const w = world();
  const result = await w.h.run(
    Effect.gen(function* refuse() {
      yield* w.registered;
      yield* w.signedInOnce();
      w.site.shows = SHOWS.member;
      w.sent.length = 0;
      const tabs = w.h.browser.opened.count;
      const failures = [
        yield* w.passing(
          "a json call",
          Effect.flip(call(json, { ...who, method: "GET", path: "/api/cart" }))
        ),
        yield* w.passing(
          "a run",
          Effect.flip(
            call(run, {
              ...who,
              intent: "read",
              steps: [{ do: "go", path: "/account" }],
            })
          )
        ),
      ];
      return { failures, opened: w.h.browser.opened.count - tabs };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  for (const failure of result.success.failures) {
    assert.ok(failure._tag === "NeedsPerson");
    assert.equal(failure.why, "not_confirmed");
  }
  assert.equal(result.success.opened, 0);
  assert.deepEqual(w.sent, []);
});

test("Continue pressed again during the check says it is checking, and after it that nothing waits", async () => {
  const checking = Promise.withResolvers<true>();
  const answer = Promise.withResolvers<true>();
  const browser = fakeBrowser({
    send: async (url) => {
      if (url.pathname === "/account") {
        checking.resolve(true);
        await answer.promise;
      }
      return new Response(SHOWS.member);
    },
  });
  browser.person = async () => await Promise.resolve(true);
  const h = harness({ browser });
  const result = await h.run(
    Effect.gen(function* twice() {
      yield* call(register, { ...shop, apis: [] });
      yield* call(signIn, who);
      yield* Effect.promise(async () => await checking.promise);
      const during = yield* call(continueSignIn, who);
      answer.resolve(true);
      yield* until(
        "the sign-in to end",
        call(listAccounts, { include_active: true }),
        (out) => out.accounts[0]?.active_sign_in === null
      );
      return { after: yield* call(continueSignIn, who), during };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.during, { checking: true, continued: false });
  assert.deepEqual(result.success.after, { continued: false });
});

test("the check's event says yes or no to what our code looks for, and no span carries it", async () => {
  const spans: string[] = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      span.attribute = (name, value) => {
        spans.push(`${name}=${JSON.stringify(value)}`);
      };
      span.event = (name, _at, attributes) => {
        spans.push(`${name} ${JSON.stringify(attributes)}`);
      };
      spans.push(options.name);
      return span;
    },
  });
  const w = world();
  const result = await w.h.run(
    Effect.gen(function* record() {
      yield* w.registered;
      yield* w.signedInOnce();
      yield* w.wait(
        "the sign-in's event",
        Effect.sync(() =>
          w.h.events.find((e) => e.action === `${signIn.id}#person`)
        ),
        (event) => event !== undefined
      );
    }).pipe(Effect.withTracer(tracer))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const event = w.h.events.find((e) => e.action === `${signIn.id}#person`);
  assert.ok(Predicate.hasProperty(event?.web, "check"));
  assert.deepEqual(event.web.check, {
    on_expected_path: true,
    on_site: true,
    sign_in_form: false,
    signed_in_element: false,
    signed_out_element: false,
  });
  const events = JSON.stringify(w.h.events);
  assert.doesNotMatch(events, /token-first|Welcome|"first"|\/account/u);
  assert.ok(spans.length > 0);
  assert.doesNotMatch(
    spans.join("\n"),
    /signed_in_element|signed_out_element|sign_in_form|on_expected_path|on_site/u
  );
});

/** A page of a site's own check, or of its sign-in's host, that names nothing every site has. */
for (const [what, site, html] of [
  [
    "a code page only this site knows",
    { ...shop, trouble: { second_factor: ["#pin"] } },
    '<input id="pin" type="text">',
  ],
  ["a visitor's page", shop, SHOWS.visitor],
] as const) {
  test(`Continue on ${what} leaves the page as it is`, async () => {
    const w = world();
    w.site.shows = html;
    const result = await w.h.run(
      Effect.gen(function* early() {
        yield* call(register, site);
        yield* w.passing("the tab", call(signIn, who));
        const loaded = w.sent.length;
        yield* w.press(1);
        yield* w.askedTimes(2);
        assert.equal(w.sent.length, loaded);
        yield* w.press(2, false);
        yield* w.settled;
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
  });
}

test("a press on another page of the sign-in, or much later, is a first one again", async () => {
  const w = world();
  w.site.shows = SHOWS.form;
  const result = await w.h.run(
    Effect.gen(function* apart() {
      yield* w.registered;
      yield* w.passing("the tab", call(signIn, who));
      const [tab] = [...w.h.browser.tabs.values()];
      assert.ok(tab !== undefined);
      yield* w.press(1);
      yield* w.askedTimes(2);
      yield* tab.go(`${app}/password`);
      yield* w.press(2);
      yield* w.askedTimes(3);
      yield* TestClock.adjust("1 minute");
      yield* w.press(3);
      yield* w.askedTimes(4);
      assert.ok(!w.sent.some(({ path }) => path === "/account"));
      yield* w.press(4, false);
      yield* w.settled;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("a sign-in iii noticed and could not confirm is kept when nobody presses until its time is up", async () => {
  const w = world();
  w.site.shows = SHOWS.form;
  const seen = {
    ...shop,
    signed_in: { css: ".in, [data-user]", path: "/account" },
  };
  const result = await w.h.run(
    Effect.gen(function* unsure() {
      yield* call(register, seen);
      yield* w.passing("the tab", call(signIn, who));
      const [tab] = [...w.h.browser.tabs.values()];
      assert.ok(tab !== undefined);
      w.site.shows = '<p class="in">Hello</p>';
      yield* tab.go(`${app}/welcome`);
      w.site.shows = SHOWS.unsure;
      yield* w.askedTimes(2);
      assert.match(w.asked[1] ?? "", /^Are you signed in to Shop\?/u);
      yield* w.press(2, false);
      return yield* w.settled;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success?.why, "not_confirmed");
  assert.equal(w.h.unconfirmed.size, 1);
});

test("a sign-in noticed but not read whole asks again with only the new hand-off open", async () => {
  const w = world();
  w.site.shows = SHOWS.form;
  // The app never writes its token.
  w.site.ready = false;
  const result = await w.h.run(
    Effect.gen(function* moved() {
      yield* w.registered;
      yield* w.passing("the tab", call(signIn, who));
      const [tab] = [...w.h.browser.tabs.values()];
      assert.ok(tab !== undefined);
      // It says they are in, and once checked leaves for another page as it is read.
      w.site.shows = SHOWS.member;
      w.hooks.onAccount = async () => {
        w.hooks.moves = true;
        await Promise.resolve();
      };
      yield* tab.go(`${app}/welcome`);
      yield* w.askedTimes(2);
      const open = w.h.browser.openHandOffs(tab.id);
      yield* w.press(2, false);
      yield* w.settled;
      return open;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.match(w.asked[1] ?? "", /^The page wasn't ready yet\./u);
  assert.equal(result.success, 1);
});

/** Presses twice on `html` at `at`; how often iii asked, and what became of the account. */
const pressedTwiceOn = async (site: Site, at: string, html: string) => {
  const w = world();
  w.site.shows = html;
  const result = await w.h.run(
    Effect.gen(function* pressing() {
      yield* call(register, site);
      yield* w.passing("the tab", call(signIn, who));
      const [tab] = [...w.h.browser.tabs.values()];
      assert.ok(tab !== undefined);
      yield* tab.go(at);
      yield* w.press(1);
      yield* w.press(2);
      yield* w.askedTimes(3);
      const during = yield* w.row;
      yield* w.press(3, false);
      yield* w.settled;
      return during?.state;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { during: result.success, kept: w.h.unconfirmed.size };
};

for (const [what, at, html] of [
  [
    "a provider's page that waits for a phone",
    "https://login.example.com/approve",
    "Approve the notification",
  ],
  ["a captcha of the site's own", `${app}/x`, SHOWS.captcha],
] as const) {
  test(`a second press on ${what} keeps no visitor's session, and the tab stays open`, async () => {
    // Nothing on this site says that nobody is in, as on Audible.
    const { sign_in: _form, ...silent } = shop;
    const site: Site = {
      ...silent,
      apis: [],
      endpoints: [],
      origins: [app, "https://login.example.com"],
      signed_in: { css: "[data-user]", path: "/account" },
    };
    assert.deepEqual(await pressedTwiceOn(site, at, html), {
      during: "signing_in",
      kept: 0,
    });
  });
}

/** Presses once on `html` at `at`, and says whether the page was left. */
const pressedOn = async (site: Site, at: string, html: string) => {
  const w = world();
  w.site.shows = html;
  const result = await w.h.run(
    Effect.gen(function* pressing() {
      yield* call(register, site);
      yield* w.passing("the tab", call(signIn, who));
      const [tab] = [...w.h.browser.tabs.values()];
      assert.ok(tab !== undefined);
      yield* tab.go(at);
      const loaded = w.sent.length;
      yield* w.press(1);
      yield* w.askedTimes(2);
      const left = w.sent.length !== loaded;
      yield* w.press(2, false);
      yield* w.settled;
      return left;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

for (const [what, at, html, more] of [
  [
    "a provider's page that waits for a phone",
    "https://login.example.com/approve",
    "Approve the notification",
    { origins: [app, "https://login.example.com"] },
  ],
  [
    "a page of a host the site does not name",
    "https://id.example.org/wait",
    "One moment",
    {},
  ],
  [
    "the site's own sign-in page",
    `${app}/signin/code`,
    "Enter it",
    {
      sign_in_start: { path: "/signin" },
    },
  ],
  ["a page asking for a mail address", `${app}/x`, '<input type="email">', {}],
] satisfies [string, string, string, Partial<Site>][]) {
  test(`one press on ${what} never leaves it`, async () => {
    assert.equal(await pressedOn({ ...shop, ...more }, at, html), false);
  });
}

test("a page that waits for a phone stays on a second press too, which says so, and a third asks the site", async () => {
  const w = world();
  w.site.shows = "Approve the notification";
  const result = await w.h.run(
    Effect.gen(function* approving() {
      yield* call(register, {
        ...shop,
        origins: [app, "https://login.example.com"],
      });
      yield* w.passing("the tab", call(signIn, who));
      const [tab] = [...w.h.browser.tabs.values()];
      assert.ok(tab !== undefined);
      yield* tab.go("https://login.example.com/approve");
      const loaded = w.sent.length;
      yield* w.press(1);
      yield* w.askedTimes(2);
      // They look for their phone, approve, and give the page a moment, as they were told.
      yield* TestClock.adjust("90 seconds");
      yield* w.press(2);
      yield* w.askedTimes(3);
      const stayed = w.sent.length === loaded;
      yield* TestClock.adjust("90 seconds");
      yield* w.press(3);
      yield* w.askedTimes(4);
      const asked = w.sent
        .slice(loaded)
        .some(({ path }) => path === "/account");
      yield* w.press(4, false);
      yield* w.settled;
      return { asked, stayed };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { asked: true, stayed: true });
  assert.match(w.asked[2] ?? "", /^Shop may be waiting for you/u);
});

test("the next step of a sign-in at the same address is a page of its own", async () => {
  const w = world();
  w.site.shows = '<input type="email">';
  const result = await w.h.run(
    Effect.gen(function* steps() {
      yield* w.registered;
      yield* w.passing("the tab", call(signIn, who));
      const [tab] = [...w.h.browser.tabs.values()];
      assert.ok(tab !== undefined);
      yield* w.press(1);
      yield* w.askedTimes(2);
      w.site.shows = SHOWS.code;
      yield* tab.go(`${app}/login`);
      yield* w.press(2);
      yield* w.askedTimes(3);
      assert.ok(!w.sent.some(({ path }) => path === "/account"));
      yield* w.press(3, false);
      yield* w.settled;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("only a connected account's session is spared for a sign-in nobody could confirm", async () => {
  const w = world();
  const result = await w.h.run(
    Effect.gen(function* both() {
      yield* w.registered;
      yield* w.signedInOnce();
      const first = w.h.keptBeside.get(key);
      w.site.shows = SHOWS.member;
      yield* w.signedInOnce(true);
      assert.equal((yield* w.row)?.state, "connected");
      w.site.shows = SHOWS.unsure;
      yield* w.signedInOnce(true);
      return { first, reconnect: w.h.keptBeside.get(key) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { first: false, reconnect: true });
});
