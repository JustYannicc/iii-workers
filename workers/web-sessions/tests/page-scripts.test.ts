/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion -- linkedom has no types the checker follows, and a page script answers plain JSON */
// The scripts that run in a tab, run on a DOM: what a read gives back of a page, from the script
// itself rather than the test browser's copy of it.
import assert from "node:assert/strict";

import { parseHTML } from "linkedom";
import { test } from "vitest";

import { read, storageWrite } from "../src/page-scripts.ts";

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
  readonly location?: { readonly origin: string };
  readonly localStorage?: StorageArea;
  readonly sessionStorage?: StorageArea;
}

const PAGE_GLOBALS = ["location", "localStorage", "sessionStorage"] as const;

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
  return await run(document, ...PAGE_GLOBALS.map((name) => globals[name]));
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
