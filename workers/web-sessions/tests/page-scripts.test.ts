/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion -- linkedom has no types the checker follows, and a page script answers plain JSON */
// The scripts that run in a tab, run on a DOM: what a read gives back of a page, from the script
// itself rather than the test browser's copy of it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";

import { Schema } from "effect";
import { parseHTML } from "linkedom";
import { onTestFinished, test, vi } from "vitest";

import { fieldOf } from "../src/auth.ts";
import {
  fetchJson,
  hasCheckStorage,
  locate,
  removeCheckStorage,
  probe,
  read,
  storageRead,
  storageWrite,
  tradeCode,
} from "../src/page-scripts.ts";
import { WALL } from "../src/sign-in-notice.ts";

const page = `<!doctype html><html><head><title>Account</title><script>window.boot = {"token":"hd-1234abcd"}</script><style>.x{}</style></head><body>
<div data-user>Ada</div><script id="__NEXT_DATA__" type="application/json">{"token":"nd-1234abcd"}</script>
<div hidden><script>var t = "hidden-1234abcd";</script>Shown only to scripts</div>
<svg><script>var s = "svg-1234abcd";</script><text>Chart</text></svg>
<form><input type="hidden" name="csrf" value="csrf-1234abcd"><input type="password" value="pw-1234abcd"><input name="nick" value="ada"></form>
</body></html>`;

/** A storage area as a page script uses it. */
interface StorageArea {
  readonly removeItem: (key: string) => void;
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
}

/** The page globals besides `document` that a script may read. */
interface PageGlobals {
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  readonly document?: object;
  readonly getComputedStyle?: () => object;
  readonly location?: {
    readonly href?: string;
    readonly origin: string;
    readonly pathname?: string;
  };
  readonly performance?: {
    readonly now?: () => number;
    readonly getEntriesByType: (
      kind: string
    ) => readonly { name: string; responseStatus?: number }[];
  };
  readonly localStorage?: StorageArea;
  readonly sessionStorage?: StorageArea;
}

const PAGE_GLOBALS = [
  "fetch",
  "location",
  "localStorage",
  "sessionStorage",
  "performance",
  "getComputedStyle",
] as const;

/**
 * Runs a page script on `html` as the tab would, with the page's document and any other page
 * globals a script reads (`location`, the storage areas).
 */
const runOn = async (
  html: string,
  script: string,
  globals: PageGlobals = {}
): Promise<unknown> => {
  const { document } = parseHTML(html);
  // The script is the body of an async function the tab runs; here it gets the parsed page.
  // oxlint-disable-next-line typescript/no-implied-eval, no-new-func -- running the page script itself is the point of this test
  const run = new Function(
    "document",
    ...PAGE_GLOBALS,
    `return (async () => {${script}})();`
  ) as (d: unknown, ...rest: unknown[]) => Promise<unknown>;
  return await run(
    globals.document ?? document,
    ...PAGE_GLOBALS.map((name) => globals[name])
  );
};

/** A storage area as a page has it, kept in a map the test reads back. */
const storageArea = (kept: Map<string, string>): StorageArea => ({
  getItem: (key) => kept.get(key) ?? null,
  removeItem: (key) => {
    kept.delete(key);
  },
  setItem: (key: string, value: string) => {
    kept.set(key, value);
  },
});

test("a read of a whole head or body carries no script, style, hidden or password input", async () => {
  const value = await runOn(
    page,
    read(undefined, { body: { css: "body" }, head: { css: "head" } })
  );
  const text = JSON.stringify(value);
  for (const kept of [
    "hd-",
    "nd-",
    "hidden-",
    "svg-",
    "csrf-",
    "pw-",
    ".x{}",
  ]) {
    assert.ok(!text.includes(kept), `${kept} came back: ${text}`);
  }
  assert.deepEqual(
    (value as { head: string }).head,
    "Account",
    "the head reads as its title alone"
  );
  assert.match((value as { body: string }).body, /Ada/u);
});

test("a read aimed at a script, an SVG script included, gets it withheld", async () => {
  const value = await runOn(
    page,
    read(undefined, {
      data: { css: "script#__NEXT_DATA__" },
      svg: { css: "svg script" },
    })
  );
  assert.deepEqual(value, { data: "[withheld]", svg: "[withheld]" });
});

test("a storage read refuses a page that left the requested origin", async () => {
  const result = await runOn(
    page,
    storageRead("local", "https://shop.example.com"),
    {
      location: { origin: "https://other.example.com" },
      localStorage: storageArea(new Map()),
    }
  );
  assert.equal(result, null);
});

/** What a storage write meant for the shop does on a page at `pageOrigin`. */
const written = async (pageOrigin: string) => {
  const local = new Map<string, string>();
  const wrote = await runOn(
    "<html></html>",
    storageWrite("local", { token: "t-1234abcd" }, "https://shop.example.com"),
    {
      localStorage: storageArea(local),
      location: { origin: pageOrigin },
      sessionStorage: storageArea(new Map()),
    }
  );
  return { local: Object.fromEntries(local), wrote };
};

test("a storage write lands only while the page is still on the origin it was meant for", async () => {
  assert.deepEqual(await written("https://shop.example.com"), {
    local: { token: "t-1234abcd" },
    wrote: true,
  });
  // A page that moved on (a redirect after the check before it) gets nothing.
  assert.deepEqual(await written("https://elsewhere.example.org"), {
    local: {},
    wrote: false,
  });
});

const location = new URL("https://shop.example.com/account?from=private");

for (const [kind, entry, status] of [
  ["missing entry", [], 0],
  ["missing status", [{ name: location.href }], 0],
  ["zero", [{ name: location.href, responseStatus: 0 }], 0],
  [
    "stale",
    [
      {
        name: "https://shop.example.com/sign-in?from=private",
        responseStatus: 200,
      },
    ],
    0,
  ],
  ["known", [{ name: location.href, responseStatus: 429 }], 429],
  [
    "query rewritten by the page",
    [
      {
        name: "https://shop.example.com/account?from=old#top",
        responseStatus: 429,
      },
    ],
    429,
  ],
] as const) {
  test(`a probe reports only this document's status (${kind})`, async () => {
    const observed = await runOn(page, probe({}, "document"), {
      document: { readyState: "complete" },
      location,
      performance: {
        getEntriesByType: (type) => (type === "navigation" ? entry : []),
      },
    });
    assert.deepEqual(observed, {
      origin: location.origin,
      path: location.pathname,
      matched: [],
      status,
    });
  });
}

test("a probe waits for document completion before reading the navigation", async () => {
  const document = new EventTarget();
  let readyState = "interactive";
  Object.defineProperty(document, "readyState", { get: () => readyState });
  const reads: string[] = [];
  const observed = runOn(page, probe({}, "document"), {
    document,
    location,
    performance: {
      getEntriesByType: () => {
        reads.push(readyState);
        return [];
      },
    },
  });
  readyState = "complete";
  document.dispatchEvent(new Event("readystatechange"));
  await observed;
  assert.deepEqual(reads, ["complete"]);
});

test("a regular probe can see a page while it is still loading", async () => {
  const observed = await runOn(page, probe({}), {
    document: {
      readyState: "loading",
      addEventListener: () =>
        assert.fail("ordinary probes must not wait for load"),
    },
    location,
  });
  assert.deepEqual(observed, {
    origin: location.origin,
    path: location.pathname,
    matched: [],
    status: 0,
  });
});

interface FixtureBody {
  innerHTML: string;
  readonly querySelectorAll: (css: string) => Iterable<object>;
}

// Linkedom matches selectors but has no layout. Give each rendered element a box.
const accountPage = (css: string, readyState = "complete", status?: number) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { document } = parseHTML("<html><body></body></html>");
  const { body }: { body: FixtureBody } = document;
  Object.defineProperty(document, "readyState", { value: readyState });
  const render = (html: string, width = 20) => {
    body.innerHTML = html;
    for (const element of body.querySelectorAll("*")) {
      Object.defineProperty(element, "getBoundingClientRect", {
        value: () => ({ width, height: 20 }),
      });
    }
  };
  const checks = {
    signed_in: [css],
    sign_in_form: ["form"],
    captcha: [".captcha"],
  };
  const observe = async (waitForSignIn = true) =>
    await runOn(page, probe(checks, waitForSignIn ? "indicator" : undefined), {
      document,
      location,
      getComputedStyle: () => ({}),
      performance: {
        getEntriesByType: () =>
          status === undefined
            ? []
            : [{ name: location.href, responseStatus: status }],
        now: () => performance.now(),
      },
    });
  return { observe, render };
};

const snapshot = (...matched: string[]) => ({
  matched,
  origin: location.origin,
  path: location.pathname,
  status: 0,
});

for (const [css, html] of [
  [
    "sbb-header-button#user-menu-trigger",
    '<sbb-header-button id="user-menu-trigger"></sbb-header-button>',
  ],
  ["a[href='/settings'], a[href^='/user/']", '<a href="/user/me">Me</a>'],
  [
    "a[href*='signout'], a[href*='sign-out']",
    '<a href="/sign-out">Sign out</a>',
  ],
] as const) {
  test(`an account check sees a visible ${css} drawn after load`, async () => {
    const { observe, render } = accountPage(css);
    const observed = observe();
    await vi.advanceTimersByTimeAsync(500);
    render(html);
    await vi.advanceTimersByTimeAsync(250);
    assert.deepEqual(await observed, snapshot("signed_in"));
    assert.equal(vi.getTimerCount(), 0);
  });
}

test("a missing account menu stops waiting after five seconds", async () => {
  const { observe } = accountPage("#menu");
  const observed = observe();
  await vi.advanceTimersByTimeAsync(4999);
  assert.equal(vi.getTimerCount(), 1);
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(await observed, snapshot());
  assert.equal(vi.getTimerCount(), 0);
});

test("ordinary probes and a visible account menu need no wait", async () => {
  const { observe, render } = accountPage("#menu");
  const immediate = observe(false);
  assert.equal(vi.getTimerCount(), 0);
  assert.deepEqual(await immediate, snapshot());
  render('<button id="menu">Account</button>');
  const present = observe();
  assert.equal(vi.getTimerCount(), 0);
  assert.deepEqual(await present, snapshot("signed_in"));
});

test("a late sign-in form or challenge ends the wait with the full snapshot", async () => {
  const { observe, render } = accountPage("#menu");
  const observed = observe();
  render('<form class="captcha"></form>');
  await vi.advanceTimersByTimeAsync(250);
  assert.deepEqual(await observed, snapshot("sign_in_form", "captcha"));
  assert.equal(vi.getTimerCount(), 0);
});

test("a hidden account menu still needs to become visible", async () => {
  const { observe, render } = accountPage("#menu");
  render('<button id="menu">Account</button>', 0);
  const observed = observe();
  assert.equal(vi.getTimerCount(), 1);
  render('<button id="menu">Account</button>');
  await vi.advanceTimersByTimeAsync(250);
  assert.deepEqual(await observed, snapshot("signed_in"));
});

test("the look for the account's element tells the page's status, a plain one does not", async () => {
  const { observe, render } = accountPage("#menu", "complete", 503);
  render('<button id="menu">Account</button>');
  assert.deepEqual(await observe(), { ...snapshot("signed_in"), status: 503 });
  assert.deepEqual(await observe(false), snapshot("signed_in"));
});

test("a missing load event does not hide a visible account indicator", async () => {
  const { observe, render } = accountPage("#menu", "interactive");
  render('<button id="menu">Account</button>');
  const observed = observe();
  assert.equal(vi.getTimerCount(), 0);
  assert.deepEqual(await observed, snapshot("signed_in"));
});

const shop = location.origin;
const other = "https://other.example.org";
const bearer = {
  header: "authorization",
  origin: shop,
  prefix: "Bearer ",
  storage: "access_token",
};
const token = "synthetic-member-session";

for (const [label, pageOrigin, target, source, expected] of [
  ["same origin", shop, shop, shop, `Bearer ${token}`],
  ["page moved", other, shop, shop, null],
  ["other API", shop, other, shop, null],
  ["other store", shop, shop, other, null],
] as const) {
  test(`an API sign-in check confines its header to the page and declared origin (${label})`, async () => {
    const requests: RequestInit[] = [];
    const script = fetchJson("GET", `${target}/me`, undefined, {
      allowed: [target],
      checkAuth: [{ ...bearer, origin: source }],
    });
    const result = await runOn(page, script, {
      fetch: async (_url, init) => {
        requests.push(init);
        return await Promise.resolve(Response.json({ echo: token }));
      },
      localStorage: storageArea(new Map([[bearer.storage, token]])),
      location: new URL(pageOrigin),
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.redirect, "manual");
    const headers = new Headers(requests[0]?.headers);
    assert.equal(headers.get(bearer.header), expected);
    assert.deepEqual(result, { body: null, redirected: false, status: 200 });
    assert.ok(!script.includes(token));
  });
}

test("a check reads a declared session storage field and withholds a fetch error", async () => {
  const requests: RequestInit[] = [];
  const script = fetchJson("GET", `${shop}/me`, undefined, {
    checkAuth: [{ ...bearer, area: "session", field: "user.token" }],
  });
  const stored = JSON.stringify({ user: { token } });
  const result = await runOn(page, script, {
    fetch: async (_url, init) => {
      requests.push(init);
      return await Promise.reject(new Error(token));
    },
    location,
    sessionStorage: storageArea(new Map([[bearer.storage, stored]])),
  });
  const headers = new Headers(requests[0]?.headers);
  assert.equal(headers.get(bearer.header), `Bearer ${token}`);
  assert.deepEqual(result, { body: "the call did not go through", status: 0 });
});

for (const [what, stored, expected] of [
  ["the only key", { a1: { token } }, `Bearer ${token}`],
  ["no key", {}, null],
  ["several keys", { a1: { token }, b2: { token: "another" } }, null],
  ["no object", "text", null],
] as const) {
  test(`a check takes a value under an account's own id from ${what} as the saved session does`, async () => {
    const checkAuth = [{ ...bearer, field: "by_id.*.token" }];
    const kept = JSON.stringify({ by_id: stored });
    const globals = {
      localStorage: storageArea(new Map([[bearer.storage, kept]])),
      location,
    };
    const requests: RequestInit[] = [];
    await runOn(
      page,
      fetchJson("GET", `${shop}/me`, undefined, { checkAuth }),
      {
        ...globals,
        fetch: async (_url, init) => {
          requests.push(init);
          return await Promise.resolve(Response.json({}));
        },
      }
    );
    const sent = new Headers(requests[0]?.headers).get(bearer.header);
    assert.equal(sent, expected);
    assert.equal(
      await runOn(page, hasCheckStorage(checkAuth), globals),
      expected !== null
    );
    const value = fieldOf(kept, "by_id.*.token");
    assert.equal(value === undefined ? null : `Bearer ${value}`, expected);
  });
}

// A request with no header to derive runs the script byte for byte as before signed-in checks
// could derive one: its SHA-256, taken from that earlier script for this exact call.
test("a request with no derived header runs the unchanged fetch script", () => {
  const script = fetchJson("GET", "https://www.example.com/api/me", undefined, {
    headers: { "x-a": "1" },
    kind: "json",
  });
  assert.equal(
    createHash("sha256").update(script).digest("hex"),
    "00ca9062f92e942689efd0b4ca40d75e7b191397e3d58e176a73dda56fcae467"
  );
});

for (const area of ["local", "session"] as const) {
  test(`a refused ${area} key is cleared only in the app with no value returned`, async () => {
    const local = new Map([
      ["token", "local-value"],
      ["other", "keep"],
    ]);
    const session = new Map([
      ["token", "session-value"],
      ["other", "keep"],
    ]);
    const globals = {
      location,
      localStorage: storageArea(local),
      sessionStorage: storageArea(session),
    };
    const keys = [
      {
        area,
        storage: "token",
        origin: location.origin,
        header: "authorization",
      },
    ];
    const away = {
      ...globals,
      location: { origin: "https://other.example.com" },
    };
    assert.equal(await runOn(page, hasCheckStorage(keys), away), false);
    assert.equal(await runOn(page, removeCheckStorage(keys), away), false);
    assert.equal(await runOn(page, hasCheckStorage(keys), globals), true);
    assert.equal(await runOn(page, removeCheckStorage(keys), globals), true);
    assert.equal(await runOn(page, hasCheckStorage(keys), globals), false);
    assert.equal(
      local.get("token"),
      area === "local" ? undefined : "local-value"
    );
    assert.equal(
      session.get("token"),
      area === "session" ? undefined : "session-value"
    );
    assert.equal(local.get("other"), "keep");
    assert.equal(session.get("other"), "keep");
  });
}

test("a refused check can clear only the header it sent, even across documents", async () => {
  const entries = new Map([[bearer.storage, token]]);
  const keys = [bearer];
  const globals = { localStorage: storageArea(entries), location };
  const result = await runOn(
    page,
    fetchJson("GET", `${shop}/me`, undefined, { checkAuth: keys }),
    {
      ...globals,
      fetch: async () => {
        entries.set(bearer.storage, "replacement");
        return await Promise.resolve(Response.json({}, { status: 401 }));
      },
    }
  );
  const { checkDigest } = Schema.decodeUnknownSync(
    Schema.Struct({ checkDigest: Schema.String })
  )(result);
  assert.match(checkDigest, /^[a-f0-9]{64}$/u);
  const clear = removeCheckStorage(keys, checkDigest);
  assert.ok(!JSON.stringify(result).includes(token) && !clear.includes(token));
  assert.equal(await runOn(page, clear, globals), "changed");
  assert.equal(entries.get(bearer.storage), "replacement");
  entries.set(bearer.storage, token);
  assert.equal(await runOn(page, clear, globals), true);
  assert.equal(entries.has(bearer.storage), false);
  // Dropped by the app itself: nothing replaced it, so the app is opened again.
  assert.equal(await runOn(page, clear, globals), true);
});

/** An element of the page below, with the box its `data-box="top height"` gives it. */
interface Boxed {
  readonly dataset: Readonly<Record<string, string | undefined>>;
  readonly id: string;
}

interface BoxedPage {
  readonly body: object;
  readonly querySelectorAll: (css: string) => Iterable<Boxed>;
}

// Linkedom has no layout and so no elementFromPoint. This stands in for it: a window 100 pixels
// high onto a page of full-width boxes, where a later element is painted over an earlier one and
// `data-through` lets a click through (pointer-events: none), as Chromium's hit test answers. The
// page scrolls smoothly (scroll-behavior: smooth): only an instant scroll has moved it by now.
const locatedOn = async (
  html: string,
  target: Parameters<typeof locate>[0],
  button?: string
) => {
  const parsed = parseHTML(`<html><body>${html}</body></html>`);
  const { document }: { document: BoxedPage } = parsed;
  const boxes = [...document.querySelectorAll("[data-box]")];
  let scrolled = 0;
  const boxOf = (el: Boxed) => {
    const [top = 0, height = 0] = (el.dataset.box ?? "").split(" ").map(Number);
    return { height, left: 0, top: top - scrolled, width: 100 };
  };
  const scrollTo = (el: Boxed) => {
    const { height, top } = boxOf(el);
    scrolled += el.dataset.stays === undefined ? top + height / 2 - 50 : 0;
  };
  const layOut = (el: Boxed) => {
    Object.defineProperties(el, {
      getBoundingClientRect: { value: () => boxOf(el) },
      labels: {
        value: [...document.querySelectorAll(`label[for="${el.id}"]`)],
      },
      scrollIntoView: {
        value: ({ behavior }: { readonly behavior?: string }) => {
          if (behavior === "instant") {
            scrollTo(el);
          }
        },
      },
    });
  };
  for (const el of boxes) {
    layOut(el);
  }
  const painted = (y: number) =>
    boxes.findLast((el) => {
      const { height, top } = boxOf(el);
      return el.dataset.through === undefined && y >= top && y < top + height;
    }) ?? document.body;
  Object.defineProperty(document, "elementFromPoint", {
    value: (_x: number, y: number) => (y < 0 || y >= 100 ? null : painted(y)),
  });
  return await runOn("", locate(target, false, button), {
    document,
    getComputedStyle: () => ({}),
  });
};

const buy = { text: "Buy" };
const middle = { x: 50, y: 50 };

test("an act checks the visible button words at the point of the click", async () => {
  const html = '<button data-box="500 20">Check   in</button>';
  const target = { css: "button" };
  assert.deepEqual(await locatedOn(html, target, "Check in"), middle);
  assert.deepEqual(await locatedOn(html, target, "Check out"), {
    ...middle,
    blocked: "no longer the button that was previewed",
  });
});

test("the last look at an act's button reads the same words as its preview", async () => {
  // An icon beside the word, and a part the page doesn't show: what innerText reads otherwise.
  const html =
    '<button data-box="500 20"><i>+</i><span>Check in</span><style>.x{}</style></button>';
  const shown = Schema.decodeUnknownSync(
    Schema.Struct({ label: Schema.String })
  )(await runOn(html, read(undefined, { label: { css: "button" } })));
  assert.equal(shown.label, "+ Check in");
  assert.deepEqual(
    await locatedOn(html, { css: "button" }, shown.label),
    middle
  );
});

for (const [what, html, target] of [
  ["itself", '<button data-box="500 20">Buy</button>', buy],
  [
    "something inside it",
    '<button data-box="500 20"><b data-box="500 20">Buy</b></button>',
    buy,
  ],
  [
    "what is around it",
    '<div data-box="500 20"><button data-box="500 20" data-through>Buy</button></div>',
    buy,
  ],
  [
    "its label",
    '<input id="terms" data-box="500 20"><label for="terms" data-box="500 20">I agree</label>',
    { css: "#terms" },
  ],
] as const) {
  test(`a target the page answers for with ${what} is where a click goes, once scrolled to`, async () => {
    assert.deepEqual(await locatedOn(html, target), middle);
  });
}

for (const [blocked, html] of [
  [
    "covered by div#cookies.banner",
    '<button data-box="500 20">Buy</button><div id="cookies" class="banner wide" data-box="400 300">Ada, we use cookies</div>',
  ],
  [
    "covered by svg.shade",
    '<button data-box="500 20">Buy</button><svg class="shade" data-box="400 300"></svg>',
  ],
  [
    "covered by dialog",
    '<button data-box="500 20">Buy</button><dialog data-box="400 300">Ada</dialog>',
  ],
  [
    "covered by div",
    '<button data-box="500 20">Buy</button><div id="Ada Lovelace" class="für-ada" data-box="400 300"></div>',
  ],
  [
    "covered by div.shade",
    `<button data-box="500 20">Buy</button><div id="${"a".repeat(41)}" class="shade" data-box="400 300"></div>`,
  ],
  ["disabled", '<button data-box="500 20" disabled>Buy</button>'],
  [
    "disabled",
    '<div aria-disabled="true"><a href="/buy" data-box="500 20">Buy</a></div>',
  ],
  ["disabled", '<div inert><button data-box="500 20">Buy</button></div>'],
  [
    "outside the visible page",
    '<button data-box="500 20" data-stays>Buy</button>',
  ],
] as const) {
  test(`a click would not reach a target that is ${blocked}: ${html}`, async () => {
    const { blocked: why } = Schema.decodeUnknownSync(
      Schema.Struct({ blocked: Schema.String })
    )(await locatedOn(html, buy));
    assert.equal(why, blocked);
  });
}

const signInHost = "https://login.example.org";
const landing = "/signed-in.html";

/** A page whose hidden frame lands where `to` says; undefined while it is on the sign-in host. */
const framed = (to: string | undefined) => {
  const frames: { attributes: Record<string, string>; src: string }[] = [];
  let open = 0;
  return {
    document: {
      body: {
        append: () => {
          open += 1;
        },
      },
      createElement: () => {
        const attributes: Record<string, string> = {};
        const frame = {
          attributes,
          // Another host's page cannot be looked at: the browser throws.
          get contentWindow() {
            if (to === undefined) {
              throw new Error("cross-origin");
            }
            return { location: new URL(to, shop) };
          },
          remove: () => {
            open -= 1;
          },
          setAttribute: (name: string, value: string) => {
            attributes[name] = value;
          },
          src: "",
          style: {},
        };
        frames.push(frame);
        return frame;
      },
    },
    frames,
    left: () => open,
  };
};

const tradeOn = (
  to: string | undefined,
  address = `${signInHost}/authorize?state=s-1`,
  status = 200
) => {
  const at = framed(to);
  const signals: (AbortSignal | undefined)[] = [];
  const urls: string[] = [];
  const script = tradeCode(
    {
      back: landing,
      field: "sign_in.url",
      path: `/ask?back=${landing}`,
      provider: signInHost,
    },
    `${shop}/trade?back=${landing}`,
    { headers: { "x-a": "1" } }
  );
  const running = runOn(page, script, {
    document: at.document,
    fetch: async (url, init) => {
      urls.push(url);
      assert.equal(init.redirect, "manual");
      assert.equal(new Headers(init.headers).get("x-a"), "1");
      signals.push(init.signal ?? undefined);
      const answer = Response.json(
        url.includes("/ask")
          ? { sign_in: { url: address } }
          : { accessToken: token },
        { status }
      );
      // As a browser's answer: with the address it came from.
      Object.defineProperty(answer, "url", { value: url });
      return await Promise.resolve(answer);
    },
    location,
  });
  return { ...at, running, signals, urls };
};

test("a code is traded inside the page, in a frame no script runs in, and never leaves it", async () => {
  const at = tradeOn(`${landing}?code=one%2Fuse&state=s-1`);
  const result = await at.running;
  assert.deepEqual(at.urls, [
    `${shop}/ask?back=${landing}`,
    `${shop}/trade?back=%2Fsigned-in.html&code=one%2Fuse&state=s-1`,
  ]);
  // The site's own page for coming back would hand the code to the app around the frame.
  assert.deepEqual(
    at.frames.map(({ attributes, src }) => ({ attributes, src })),
    [
      {
        attributes: { sandbox: "allow-same-origin" },
        src: `${signInHost}/authorize?state=s-1`,
      },
    ]
  );
  assert.equal(at.left(), 0);
  assert.partialDeepStrictEqual(result, {
    body: { accessToken: token },
    ended_at: "token",
    status: 200,
  });
  const said = decodeURIComponent(JSON.stringify(result));
  assert.ok(!said.includes("one/use") && !said.includes("s-1"));
  // Both requests end with the trade's own time, and nothing is left waiting for it.
  assert.equal(new Set(at.signals).size, 1);
  assert.equal(at.signals[0]?.aborted, false);
});

test("a sign-in host says why it gave no code", async () => {
  for (const [error, ended_at] of [
    ["login_required", "nobody"],
    ["interaction_required", "consent"],
    ["account_selection_required", "consent"],
    ["consent_required", "consent"],
    ["server_error", "code"],
  ] as const) {
    const at = tradeOn(`${landing}?error=${error}&state=s-1`);
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    const result = await at.running;
    assert.deepEqual(result, { body: null, ended_at, status: 0 });
    assert.equal(at.urls.length, 1);
    assert.equal(at.left(), 0);
  }
});

test("an address that is not on the sign-in host is never opened", async () => {
  const at = tradeOn(landing, "https://elsewhere.example.com/authorize");
  const result = await at.running;
  assert.partialDeepStrictEqual(result, {
    body: null,
    ended_at: "address",
    status: 200,
  });
  assert.equal(at.frames.length, 0);
});

test("an address in an answer that is no success is never opened", async () => {
  const at = tradeOn(landing, undefined, 403);
  assert.partialDeepStrictEqual(await at.running, {
    body: null,
    ended_at: "address",
    status: 403,
  });
  assert.equal(at.frames.length, 0);
});

test("the same page on another origin is no way back", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const at = tradeOn(`${other}${landing}?code=somebody-elses&state=s-1`);
  await vi.advanceTimersByTimeAsync(10_100);
  assert.partialDeepStrictEqual(await at.running, { ended_at: "code" });
  assert.equal(at.urls.length, 1);
});

test("a sign-in host that never comes back ends the wait, and the frame goes", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const at = tradeOn(undefined);
  await vi.advanceTimersByTimeAsync(10_100);
  assert.deepEqual(await at.running, {
    body: null,
    ended_at: "code",
    status: 0,
  });
  assert.equal(at.left(), 0);
  assert.equal(vi.getTimerCount(), 0);
});

test("a slow shop leaves the sign-in host less time, so that the trade still has its own", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const at = framed(undefined);
  let ended = false;
  const running = runOn(
    page,
    tradeCode(
      { back: landing, field: "url", path: "/ask", provider: signInHost },
      `${shop}/trade`
    ),
    {
      document: at.document,
      fetch: async () => {
        // The address takes nine seconds: ten more for the frame would be too long.
        vi.setSystemTime(Date.now() + 9000);
        return await Promise.resolve(
          Response.json({ url: `${signInHost}/authorize` })
        );
      },
      location,
    }
  );
  const watched = (async () => {
    await running;
    ended = true;
  })();
  await vi.advanceTimersByTimeAsync(2900);
  assert.equal(ended, false);
  await vi.advanceTimersByTimeAsync(200);
  assert.equal(ended, true);
  await watched;
});

test("a shop that never answers ends the trade before the browser stops waiting for the script", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const script = tradeCode(
    { back: landing, field: "url", path: "/ask", provider: signInHost },
    `${shop}/trade`
  );
  const running = runOn(page, script, {
    fetch: async (_url, { signal }) => {
      assert.ok(signal instanceof AbortSignal);
      await once(signal, "abort");
      throw new Error("aborted");
    },
    location,
  });
  await vi.advanceTimersByTimeAsync(16_000);
  assert.deepEqual(await running, {
    body: null,
    ended_at: "address",
    final_url: null,
    status: 0,
  });
  assert.equal(vi.getTimerCount(), 0);
});

/** What of a page is needed to give each of its elements a size. */
interface DrawnPage {
  readonly querySelectorAll: (
    css: string
  ) => Iterable<{ readonly closest: (css: string) => object | null }>;
}

/** What a probe for Cloudflare's page finds on a page with this script in its head. */
const wallOn = async (src: string) => {
  const { document }: { readonly document: DrawnPage } = parseHTML(
    `<!doctype html><html><head><script src="${src}"></script></head><body><p>Wait</p></body></html>`
  );
  // As a browser draws it: what is in the head has no box, and neither has a script.
  for (const el of document.querySelectorAll("*")) {
    const side = el.closest("head, script") === null ? 20 : 0;
    Object.assign(el, {
      getBoundingClientRect: () => ({ height: side, width: side }),
    });
  }
  return await runOn(page, probe({ bare: ["script"], wall: [WALL] }), {
    document,
    getComputedStyle: () => ({}),
    location,
  });
};

test("a probe tells Cloudflare's page by its script, which cannot be seen, and no page by the small one it adds", async () => {
  assert.deepEqual(
    await wallOn("/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1"),
    snapshot("wall")
  );
  assert.deepEqual(
    await wallOn("/cdn-cgi/challenge-platform/scripts/jsd/main.js"),
    snapshot()
  );
});
