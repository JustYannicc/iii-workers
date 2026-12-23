import assert from "node:assert/strict";

import { test } from "vitest";

import type { ActsFor } from "./on-behalf.ts";
import {
  JSON_UNBOUND,
  JSON_UNBOUND_EVER,
  jsonWriteProblems,
} from "./web-json.ts";

const fn = (fields: Partial<ActsFor> = {}): ActsFor => ({
  approvedBy: undefined,
  calledBy: undefined,
  callers: undefined,
  keeps: undefined,
  describes: true,
  errors: '{"_tag":{"const":"NeedsPersonApproval"}}',
  event: false,
  id: "shop::orders::place",
  name: "placeOrder",
  onBehalf: "spends",
  readOnly: false,
  refuses: undefined,
  ...fields,
});

const SITE = `import { defineSite } from "web-sessions/site";\n`;

/** What the rule names for a worker with these files, as one text. */
const named = (
  files: Readonly<Record<string, string>>,
  marked: ActsFor = fn(),
  worker = "shop",
  listed: readonly string[] = JSON_UNBOUND
) =>
  jsonWriteProblems(
    worker,
    [marked],
    Object.entries(files).map(([path, text]) => ({ path, text })),
    listed
  ).join("\n");

test("the list only shrinks: it never names a worker that was not on it", () => {
  assert.deepEqual(
    JSON_UNBOUND.filter((w) => !JSON_UNBOUND_EVER.includes(w)),
    []
  );
});

test("a deletion for good is held too, but not one no agent can call, which asks nobody", () => {
  const files = {
    "src/f.ts": `${SITE}implement(placeOrder, () => shop.json({ method: "DELETE", path: "/order" }));`,
  };
  const onBehalf = "deletes_for_good";
  assert.match(
    named(files, fn({ onBehalf })),
    /writes to a site with a DELETE json call/u
  );
  assert.equal(
    named(
      files,
      fn({ calledBy: "The person, on its page", callers: "app", onBehalf })
    ),
    ""
  );
});

test("a marked handler makes no json write but the one approvedJson built", () => {
  assert.match(
    named({
      "src/f.ts": `${SITE}implement(placeOrder, () => shop.json({ method: "POST", path: "/order" }));`,
    }),
    /src\/f\.ts:2: shop::orders::place writes to a site with a POST json call/u
  );
  // A method it cannot read is refused too.
  assert.match(
    named({
      "src/f.ts": `${SITE}const m = "POST";\nimplement(placeOrder, () => shop.json({ method: m, path: "/order" }));`,
    }),
    /whose method it cannot read/u
  );
  // A GET written as such, and the intent approvedJson built, pass; so does a comment or a string.
  assert.equal(
    named({
      "src/f.ts": `${SITE}implement(placeOrder, () => Effect.gen(function* () {\n  // shop.json({ method: "POST" })\n  const s = 'shop.json({ method: "POST" })';\n  yield* shop.json({ method: "GET", path: "/cart" });\n  const proof = yield* requirePersonApproval(placeOrder);\n  const intent = yield* shop.approvedJson(proof, request);\n  return yield* shop.json(intent);\n}));`,
    }),
    ""
  );
  assert.equal(
    named({
      "src/f.ts": `${SITE}implement(placeOrder, () => Effect.gen(function* () {\n  const proof = yield* requirePersonApproval(placeOrder);\n  return yield* shop.approvedJson(proof, request).pipe(Effect.flatMap((intent) => shop.json(intent)));\n}));`,
    }),
    ""
  );
});

test("the rule follows the worker's own helpers, in the file and through relative imports", () => {
  const files = {
    "src/f.ts": `${SITE}import { place } from "./orders.ts";\nimplement(placeOrder, (input) => place(input));`,
    "src/orders.ts": `import { post } from "./send/post.ts";\nexport const place = (input) => post(input.body);`,
    "src/send/post.ts": `export const post = (body) => shop.json({ method: "POST", path: "/order", body });`,
  };
  assert.match(
    named(files),
    /src\/send\/post\.ts:1: shop::orders::place writes to a site with a POST json call/u
  );
});

test("a write of the person's own, and a worker off web-sessions, post as they do", () => {
  const post = `implement(placeOrder, () => shop.json({ method: "POST", path: "/enrol" }));`;
  assert.equal(
    named({ "src/f.ts": `${SITE}${post}` }, fn({ onBehalf: "nobody_else" })),
    ""
  );
  assert.equal(named({ "src/f.ts": post }), "");
});

test("a listed worker may write unbound, and comes off the list once it no longer does", () => {
  const unbound = `${SITE}const send = (r) => site.json(asked(r));\nimplement(placeOrder, () => Effect.gen(function* () { const route = yield* Route; return yield* route.send(x); }));`;
  // A worker on the list, as each one that was ever on it once was.
  const listed = ["migros"];
  assert.equal(named({ "src/f.ts": unbound }, fn(), "migros", listed), "");
  assert.match(
    named(
      {
        "src/f.ts": `${SITE}implement(placeOrder, () => shop.json({ method: "GET", path: "/x" }));`,
      },
      fn(),
      "migros",
      listed
    ),
    /migros no longer makes json calls that bind nothing.*Fix: take it off JSON_UNBOUND/u
  );
});

test("web-sessions itself is the kit, and is not held", () => {
  assert.equal(
    named(
      {
        "src/f.ts": `${SITE}implement(placeOrder, () => shop.json({ method: "POST", path: "/x" }));`,
      },
      fn(),
      "web-sessions"
    ),
    ""
  );
});
