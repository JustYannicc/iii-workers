// A shop whose account page the test decides, so a person can be signed in while the site's own
// check cannot tell, and time only moves when the test says so.
import { Clock, Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";

import { BrowserFailed } from "../src/browser.ts";
import { listAccounts, register, signIn } from "../src/contracts.ts";
import type { Site } from "../src/contracts.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, sweepNow, until } from "./harness.ts";
import type { Intercepted } from "./harness.ts";

export const app = "https://shop.example.com";
export const provider = "https://login.example.com";
export const who = { account: "personal", site: "stand-in" };
export const key = "stand-in/personal";

export const shop = {
  apis: [
    {
      auth: [{ header: "authorization", origin: app, storage: "token" }],
      origin: app,
    },
  ],
  endpoints: [{ method: "GET" as const, path: "/api/cart" }],
  id: who.site,
  name: "Shop",
  origins: [app],
  pages: ["/", "/account"],
  sign_in: {
    password: "#pw",
    path: "/login",
    submit: "button",
    username: "#email",
  },
  signed_in: { css: "[data-user]", path: "/account", signed_out: ".visitor" },
  // Every request goes through the tab, so nothing here leaves the test.
  transport: "page" as const,
  trouble: { confirm_identity: ["#identity"] },
};

/** A site's description as web-sessions keeps it, beside its owner and accounts. */
const Entry = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));

/** What the account page shows, whoever is signed in. */
export const SHOWS = {
  captcha: '<div class="g-recaptcha"></div>',
  code: '<input autocomplete="one-time-code">',
  form: '<form><input id="email"><input id="pw" type="password"></form>',
  identity: '<div id="identity"></div>',
  member: "<main data-user>Ada</main>",
  unsure: "<main>Welcome</main>",
  visitor: '<a class="visitor">Join</a>',
};

const tick = TestClock.adjust(250);
/** Lets time pass until `done` holds for what `look` answers. */
export const wait = <A, E, R>(
  what: string,
  look: Effect.Effect<A, E, R>,
  done: (a: A) => boolean
) => until(what, tick.pipe(Effect.andThen(look)), done);
/** Runs a call to its end while time passes. */
export const passing = <A, E, R>(what: string, self: Effect.Effect<A, E, R>) =>
  Effect.gen(function* pass() {
    const fiber = yield* Effect.forkChild(self);
    yield* wait(
      what,
      Effect.sync(() => fiber.pollUnsafe()),
      (exit) => exit !== undefined
    );
    return yield* Fiber.join(fiber);
  });

interface Hooks {
  /** Whether the app leaves for another page as soon as its storage is read. */
  moves?: boolean;
  /** Calls whose worker does not answer. */
  down?: (request: Intercepted) => boolean;
  /** Whether the browser refuses to open another tab. */
  noTab?: boolean;
  onAccount?: () => Promise<void>;
  /** Told of every call web-sessions makes to another worker, before it is answered. */
  onCall?: (request: Intercepted) => void;
}

/** What the shop's own side does; a test changes it as time passes. */
interface ShopSide {
  /** What the shop's sign-in host answers, where a site has one. */
  provider?: () => Response;
  ready: boolean;
  /** Where the account page sends whoever asks for it, when it does. */
  sendsTo?: string;
  shows: string;
  sid: string;
  /** The status the account page comes with, 200 unless set. */
  status?: number;
}

export const world = (
  minutes = 15,
  browserHooks: Pick<
    NonNullable<Parameters<typeof fakeBrowser>[0]>,
    "beforeClose" | "beforeHandoff" | "beforeProbe"
  > = {}
) => {
  const site: ShopSide = {
    /** The account page. */
    shows: SHOWS.unsure,
    /** Whether the app has written its token yet. */
    ready: true,
    /** The person the browser signs in; each sign-in gets a session of its own. */
    sid: "first",
  };
  /** Sessions the site has ended: it shows them its sign-in form. */
  const expired = new Set<string>();
  /** What happens as the account page is asked for. */
  const hooks: Hooks = {};
  /** The session cookie of each request to a page or an endpoint, by path. */
  const sent: { path: string; cookie: string }[] = [];
  /** While `failing` is set, every write of an account's session fails. */
  const writes = { failing: false };
  const presses: PromiseWithResolvers<boolean>[] = [];
  const asked: string[] = [];
  const page = async (url: URL, init: RequestInit) => {
    await Promise.resolve();
    const cookie = new Headers(init.headers).get("cookie") ?? "";
    const ended = expired.has(cookie.replace("sid=", ""));
    sent.push({ cookie, path: url.pathname });
    if (url.pathname === "/account") {
      await hooks.onAccount?.();
      if (site.sendsTo !== undefined) {
        const headers = { location: site.sendsTo };
        return new Response(null, { headers, status: 302 });
      }
    }
    if (url.origin === provider && site.provider !== undefined) {
      return site.provider();
    }
    if (url.pathname === "/robots.txt") {
      return new Response("User-agent: *");
    }
    if (url.pathname === "/api/cart") {
      return Response.json(
        {},
        { status: site.shows === SHOWS.member && !ended ? 200 : 401 }
      );
    }
    // Only the person's own tab is given a session: a restored one brings its own.
    const own = cookie === "" || cookie === `sid=${site.sid}`;
    const token =
      site.ready && own
        ? `<script>localStorage.setItem("token", "token-${site.sid}")</script>`
        : "";
    return new Response(`${ended ? SHOWS.form : site.shows}${token}`, {
      headers: cookie === "" ? { "set-cookie": `sid=${site.sid}; Path=/` } : {},
      status: url.pathname === "/account" ? (site.status ?? 200) : 200,
    });
  };
  const browser = fakeBrowser({
    ...browserHooks,
    beforeOpen: () =>
      hooks.noTab === true
        ? Effect.fail(new BrowserFailed({ reason: "no tab" }))
        : Effect.void,
    beforeStorage: (area) =>
      hooks.moves === true && area === "session"
        ? "https://elsewhere.example.com/"
        : undefined,
    send: page,
  });
  browser.person = async (tab, words) => {
    const pressed = Promise.withResolvers<boolean>();
    presses.push(pressed);
    asked.push(words);
    const yes = await pressed.promise;
    // Somebody who is in stands on the shop as they press, no longer on its sign-in page.
    const isIn = [SHOWS.member, SHOWS.unsure].includes(site.shows);
    if (yes && isIn) {
      const { path } = await Effect.runPromise(tab.probe({}));
      if (path === "/login") {
        await Effect.runPromise(tab.go(`${app}/`));
      }
    }
    return yes;
  };
  const h = harness({
    browser,
    down: (request) => hooks.down?.(request) === true,
    onCall: (request) => hooks.onCall?.(request),
    settings: { pace_ms: 0, sign_in_minutes: minutes },
    testClock: true,
    writes,
  });
  const row = call(listAccounts, { include_active: true }).pipe(
    Effect.map(({ accounts }) => accounts[0])
  );
  /** Waits for the tab to ask the person for the `n`th time. */
  const askedTimes = (n: number) =>
    wait(
      `the tab to ask ${n} times`,
      Effect.sync(() => presses.length),
      (count) => count >= n
    );
  /** Presses Continue in the tab the `n`th time it asks, or gives up. */
  const press = (n: number, yes = true) =>
    askedTimes(n).pipe(
      Effect.andThen(
        Effect.sync(() => {
          presses[n - 1]?.resolve(yes);
        })
      )
    );
  const settled = wait(
    "the sign-in to end",
    row,
    (found) => found?.active_sign_in === null
  );
  /** A sign-in from its start to the end of its check, Continue pressed once. */
  const signedInOnce = (again = false) =>
    Effect.gen(function* once() {
      const nth = presses.length + 1;
      const started = yield* passing(
        "the tab",
        call(signIn, again ? { ...who, again } : who)
      );
      yield* press(nth);
      return { account: yield* settled, started };
    });
  /** Puts another description in place, as its worker would by registering again. */
  const describe = (changed: Site) =>
    Effect.sync(() => {
      const name = `web-sessions-sites.${who.site}`;
      const entry = Schema.decodeUnknownSync(Entry)(h.vault.get(name));
      h.vault.set(name, JSON.stringify({ ...entry, site: changed }));
    });
  return {
    asked,
    describe,
    expired,
    askedTimes,
    h,
    hooks,
    passing,
    press,
    presses,
    registered: call(register, shop),
    row,
    sent,
    settled,
    signedInOnce,
    site,
    sweep: passing("the hourly job", call(sweepNow, {})),
    time: Clock.currentTimeMillis,
    wait,
    writes,
  };
};
