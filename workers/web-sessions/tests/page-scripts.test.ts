/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion -- linkedom has no types the checker follows, and a page script answers plain JSON */
// The scripts that run in a tab, run on a DOM: what a read gives back of a page, from the script
// itself rather than the test browser's copy of it.
import assert from "node:assert/strict";

import { parseHTML } from "linkedom";
import { test } from "vitest";

import { probe, read, storageWrite } from "../src/page-scripts.ts";

const page = `<!doctype html><html><head><title>Account</title><script>window.boot = {"token":"hd-1234abcd"}</script><style>.x{}</style></head><body>
<div data-user>Ada</div><script id="__NEXT_DATA__" type="application/json">{"token":"nd-1234abcd"}</script>
<div hidden><script>var t = "hidden-1234abcd";</script>Shown only to scripts</div>
<svg><script>var s = "svg-1234abcd";</script><text>Chart</text></svg>
<form><input type="hidden" name="csrf" value="csrf-1234abcd"><input type="password" value="pw-1234abcd"><input name="nick" value="ada"></form>
</body></html>`;

/** A storage area as a page script uses it. */
interface StorageArea {
  readonly setItem: (key: string, value: string) => void;
}

/** The page globals besides `document` that a script may read. */
interface PageGlobals {
  readonly document?: object;
  readonly location?: {
    readonly href?: string;
    readonly origin: string;
    readonly pathname?: string;
  };
  readonly performance?: {
    readonly getEntriesByType: (
      kind: string
    ) => readonly { name: string; responseStatus?: number }[];
  };
  readonly localStorage?: StorageArea;
  readonly sessionStorage?: StorageArea;
}

const PAGE_GLOBALS = [
  "location",
  "localStorage",
  "sessionStorage",
  "performance",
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
