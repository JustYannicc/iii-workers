import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import type { CallFailed } from "iii-effect";
import { test } from "vitest";
import type { CallFailure, json } from "web-sessions/contracts";
import {
  NeedsPerson as SessionNeedsPerson,
  NotAllowed,
  TooFast,
  UnknownSite,
} from "web-sessions/site";

import {
  NeedsAnotherRoute,
  NeedsPerson,
  RateLimited,
  searchProducts,
  UnexpectedAnswer,
  viewCart,
} from "../src/contracts.ts";
import type { Failure as MigrosFailure } from "../src/contracts.ts";
import { routes, spends } from "../src/migros/routes.ts";
import { site } from "../src/migros/site.ts";
import { SITE } from "../src/route.ts";
import { makeShop } from "../stand-in/shop.ts";
import { throughShop, TODAY, withShop } from "./fixtures.ts";

type Asked = typeof json.input.Type;

test("the catalogue goes through web-sessions as a visitor, the cart as the account, on the site migros", async () => {
  const asked: Asked[] = [];
  const result = await withShop(
    () =>
      Effect.gen(function* both() {
        const found = yield* call(searchProducts, { query: "milk" });
        const cart = yield* call(viewCart, { account: "home" });
        return { cart, found };
      }),
    { webSessions: throughShop(makeShop({ today: TODAY }), asked) }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.found.products[0]?.name, "Whole milk");
  assert.ok(asked.every((input) => input.site === "migros"));
  const search = asked.find((input) => input.path.endsWith("/products/search"));
  assert.equal(search?.guest, true);
  assert.equal(search?.account, undefined);
  const lists = asked.find((input) => input.path.endsWith("/lists/overview"));
  assert.equal(lists?.account, "home");
  assert.equal(lists?.guest, undefined);
});

const failing = (failure: typeof CallFailure.Type) => (_input: Asked) =>
  Effect.fail(failure);

test("web-sessions' failures become this worker's own", async () => {
  const cases = [
    ...(
      [
        ["second_factor", "Sign in again on Connect's page."],
        [
          "consent",
          "Review the site's consent request in the Browser app before continuing.",
        ],
        [
          "unexpected_redirect",
          "Open the site in the Browser app and check where it sent you before trying again.",
        ],
      ] as const
    ).map(([why, fix]) => ({
      failure: new SessionNeedsPerson({
        account: "default",
        fix,
        site: "migros",
        why,
      }),
      check: (failure: MigrosFailure | CallFailed) =>
        failure instanceof NeedsPerson &&
        failure.why === why &&
        failure.fix === fix,
    })),
    {
      failure: new TooFast({ retry_after_ms: 2500, site: "migros" }),
      check: (failure: MigrosFailure | CallFailed) =>
        failure instanceof RateLimited && failure.retryAfterSeconds === 3,
    },
    {
      failure: new NotAllowed({
        reason: "not in the description",
        site: "migros",
      }),
      check: (failure: MigrosFailure | CallFailed) =>
        failure instanceof UnexpectedAnswer,
    },
    {
      failure: new UnknownSite({ site: "migros" }),
      check: (failure: MigrosFailure | CallFailed) =>
        failure instanceof NeedsAnotherRoute,
    },
  ];
  for (const { check, failure } of cases) {
    // oxlint-disable-next-line no-await-in-loop -- each case gets its own worker, one after another
    const result = await withShop(() => call(viewCart, {}), {
      webSessions: failing(failure),
    });
    assert.ok(result._tag === "Failure", failure._tag);
    assert.ok(
      check(result.failure),
      `${failure._tag} became ${String(result.failure)}`
    );
  }
});

/** Whether a path matches one of the description's patterns: * is one segment. */
const matches = (pattern: string, path: string) =>
  new RegExp(
    `^${pattern.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&").replaceAll("*", "[^/]+")}$`,
    "u"
  ).test(path);

test("every call the worker makes is one the site's description lists", () => {
  const made = [
    routes.search("milk", 1),
    routes.cards(["1"]),
    routes.detail("1"),
    routes.offers(undefined, 1),
    routes.lists(),
    routes.list(undefined, "l1"),
    routes.setItems(undefined, "l1", []),
    routes.favourites(undefined, 1),
    routes.addresses(),
    routes.slots(undefined, {}),
    routes.summary(undefined, {}),
    routes.orders(undefined, {}),
    routes.order(undefined, "o1"),
    routes.previewItems(undefined, "o1", []),
    routes.cumulus(),
    routes.coupons(),
    routes.coupon(undefined, "2000000000011", "activate"),
    routes.coupon(undefined, "2000000000011", "deactivate"),
    routes.vouchers(),
    routes.receipts(undefined, {}),
    routes.receiptLines(undefined, "r1"),
  ];
  // The spends' writes, which go as the person approved them.
  const writes = [
    spends.place(),
    spends.cancel("o1"),
    spends.reslot("o1"),
    spends.setItems("o1"),
  ];
  assert.equal(made.length, Object.keys(routes).length + 1);
  assert.equal(writes.length, Object.keys(spends).length);
  const every: { method: string; path: string; origin?: string | undefined }[] =
    [...made, ...writes];
  for (const request of every) {
    const listed = site.site.endpoints.some(
      (endpoint) =>
        endpoint.method === request.method &&
        (endpoint.origin ?? SITE) === (request.origin ?? SITE) &&
        matches(endpoint.path, request.path)
    );
    assert.ok(
      listed,
      `${request.method} ${request.path} is not in the description`
    );
  }
});
