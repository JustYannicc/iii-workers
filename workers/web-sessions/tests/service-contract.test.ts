// What a service worker writes to: the write it commits is bound to the facts the person
// approved, a failure after the committing step says the write may have happened, a site can
// require an egress route for every account, and a refusal a service must surface has a code.
import assert from "node:assert/strict";

import { Effect, Layer, Logger, Option } from "effect";
import type { Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, testLayer } from "iii-effect";
import type { OnBehalf } from "iii-effect/contract";
import { afterAll, test } from "vitest";

import { approvedIntent } from "../src/approval.ts";
import { CONTRACT, register, signIn } from "../src/contracts.ts";
import { canonical } from "../src/preview.ts";
import { findAccount } from "../src/records.ts";
import { stepsRefusal } from "../src/run-rules.ts";
import { defineSite } from "../src/site.ts";
import type { Step } from "../src/site.ts";
import { harness } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  startStandIn,
  USER,
} from "./stand-in/site.ts";

const site = await startStandIn();
const shop = defineSite(describeStandIn(site.origin));
const vault = { SHOP_PW: PASSWORD, SHOP_USER: USER };
const login = { password: "secret://SHOP_PW", username: "secret://SHOP_USER" };
const account = "personal";

/** The service worker's own functions, as their contracts mark what they do for the person. */
const placeOrder = {
  id: "stand-in-shop::orders::place",
  onBehalf: "spends",
} as const;
/**
 * A write built as the kit's `approvedWrite` builds it from person-approval's proof, with the
 * proof's contract and its arguments the facts shown: what the person approved is what the page
 * must show. The proof itself, from requirePersonApproval, is in its own test below.
 */
const approvedVia = (
  contract: { readonly id: string; readonly onBehalf?: OnBehalf },
  input: Parameters<typeof approvedIntent>[2]
) =>
  approvedIntent(
    shop.site.id,
    {
      arguments: input.shows,
      contract: { id: contract.id, onBehalf: contract.onBehalf },
      decidedAt: undefined,
    },
    input
  );

const renameProfile = {
  id: "stand-in-shop::profile::rename",
  onBehalf: "sends",
} as const;

/** How often milk was taken out of the cart. */
const removals = () =>
  site.requests.filter((r) => r === "DELETE /api/cart/milk").length;

/** How often the cart page was loaded. */
const loads = () => site.requests.filter((r) => r === "GET /cart").length;

const checkouts = () =>
  site.requests.filter((r) => r === "GET /checkout").length;

/** The tag a call fails with, or "ok". */
const outcome = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>
) =>
  Effect.result(effect).pipe(
    Effect.map((r) => (r._tag === "Success" ? "ok" : r.failure._tag))
  );

const signedIn = Effect.gen(function* signIntoShop() {
  yield* call(register, shop.site);
  yield* call(signIn, { account, login, site: shop.site.id });
});

// ---- The one way to bind a write to what the person approved -------------------------------

/** The service worker's own steps for an order: the same in the preview and in the commit. */
const orderSteps: readonly Step[] = [
  { do: "go", path: "/cart" },
  {
    as: "order",
    do: "preview",
    each: ".cart-item",
    fields: { name: { css: ".name" }, price: { css: ".price" } },
  },
  // What the person pays in total, whatever else the page lists.
  {
    as: "pays",
    do: "preview",
    fields: {
      amount: { css: ".total" },
      currency: { attr: "data-currency", css: ".total" },
    },
    total: { amount: "amount", currency: "currency" },
  },
  { commits: true, do: "click", target: { text: "Checkout" } },
];

/** The facts a person approves, as the service worker's spend function takes them. */
interface Order {
  readonly items: readonly { readonly name: string; readonly price: string }[];
  readonly total: string;
}
const wordsFor = (order: Order) =>
  `Order ${order.items.map((i) => `${i.name} for ${i.price}`).join(", ")}, USD ${order.total} in all`;

/** The service worker's preview function: what the page shows, for the person to approve. */
const preview = (order: Order) =>
  shop.run({ account, intent: { write: wordsFor(order) }, steps: orderSteps });

/**
 * The service worker's spend function: only the approved facts as arguments, no digest. In a
 * real one, `requirePersonApproval` comes first.
 */
const spend = (order: Order, steps: readonly Step[] = orderSteps) =>
  approvedVia(placeOrder, {
    account,
    shows: {
      order: order.items.map((i) => ({ name: i.name, price: i.price })),
      pays: { amount: order.total, currency: "USD" },
    },
    steps,
    write: wordsFor(order),
  }).pipe(Effect.flatMap((intent) => shop.run({ account, intent, steps })));

const cart: Order = {
  items: [
    { name: "Milk", price: "1.60" },
    { name: "Bread", price: "3.20" },
  ],
  total: "4.80",
};

test("a write commits only when the page shows exactly the facts the person approved, passed as arguments", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const shown = yield* preview(cart);
      const before = checkouts();
      // The person approved other facts than the page shows: nothing after the preview runs.
      const other = yield* outcome(
        spend({
          ...cart,
          items: [
            { name: "Milk", price: "1.50" },
            { name: "Bread", price: "3.20" },
          ],
        })
      );
      const refusedClicks = checkouts() - before;
      // The facts the page shows: the committing click goes ahead (and the stand-in's bank
      // asks the person to confirm, as payments do).
      const same = yield* outcome(spend(cart));
      return {
        other,
        refusedClicks,
        same,
        sameClicks: checkouts() - before,
        shown: [shown.results.order, shown.results.pays],
        stopped: shown.stopped,
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    other: "NotAsAgreed",
    refusedClicks: 0,
    same: "NeedsPerson",
    sameClicks: 1,
    shown: [
      [
        { name: "Milk", price: "1.60" },
        { name: "Bread", price: "3.20" },
      ],
      { amount: "4.80", currency: "USD" },
    ],
    stopped: "preview",
  });
});

test("the approved prices with a charge added beside them are refused: the total the person pays differs", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const before = checkouts();
      // Every item as approved; a service fee outside the items raises the total.
      site.mode.fee = true;
      const charged = yield* outcome(spend(cart));
      site.mode.fee = false;
      return { charged, clicks: checkouts() - before };
    })
  );
  site.mode.fee = false;
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { charged: "NotAsAgreed", clicks: 0 });
});

test("every place the page has the total says the same, shown or hidden, or the run stops before the click", async () => {
  const h = harness({ vault });
  /** One case: the decoy, what the spend answers, and how often the checkout was asked for. */
  const tryDecoy = (decoy: "shown" | "hidden" | "copy") =>
    Effect.gen(function* attempt() {
      const before = checkouts();
      site.mode.decoy = decoy;
      const answer = yield* outcome(spend(cart));
      site.mode.decoy = undefined;
      return [answer, checkouts() - before] as const;
    });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      return {
        copy: yield* tryDecoy("copy"),
        hidden: yield* tryDecoy("hidden"),
        shown: yield* tryDecoy("shown"),
      };
    })
  );
  site.mode.decoy = undefined;
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    // A hidden copy with the same amount is the same total: the order goes to the bank.
    copy: ["NeedsPerson", 1],
    hidden: ["PageChanged", 0],
    shown: ["PageChanged", 0],
  });
});

test("a spend is refused before anything is sent when no preview names its total, or the approval does not carry it", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const after = site.requests.length;
      const withoutTotal = orderSteps.filter(
        (step) => !(step.do === "preview" && step.as === "pays")
      );
      return {
        noTotal: yield* outcome(spend(cart, withoutTotal)),
        notCarried: yield* outcome(
          approvedVia(placeOrder, {
            account,
            shows: { order: [], pays: { amount: cart.total } },
            steps: orderSteps,
            write: wordsFor(cart),
          }).pipe(
            Effect.flatMap((intent) =>
              shop.run({ account, intent, steps: orderSteps })
            )
          )
        ),
        // A function not marked as acting in the person's name builds no approval.
        unmarked: yield* outcome(
          approvedVia(
            { id: "stand-in-shop::cart::look" },
            {
              account,
              shows: {
                order: cart.items,
                pays: { amount: cart.total, currency: "USD" },
              },
              steps: orderSteps,
              write: wordsFor(cart),
            }
          )
        ),
        sentMeanwhile: site.requests.length - after,
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    noTotal: "NotAllowed",
    notCarried: "NotAllowed",
    sentMeanwhile: 0,
    unmarked: "NotAllowed",
  });
});

// ---- Nothing done, or maybe done ------------------------------------------------------------

const renameSteps = (...after: Step[]): Step[] => [
  { do: "go", path: "/account" },
  {
    as: "who",
    do: "preview",
    fields: { name: { css: "[data-user]" } },
    recipient: "name",
  },
  ...after,
];

/** Runs `steps` as an approved write; the failure's tag and where it says it stopped. */
const approvedRun = (steps: readonly Step[]) =>
  Effect.result(
    approvedVia(renameProfile, {
      account,
      shows: { who: { name: "Ada" } },
      steps,
      write: "Rename the profile to bob",
    }).pipe(Effect.flatMap((intent) => shop.run({ account, intent, steps })))
  ).pipe(
    Effect.map((r) => {
      if (r._tag === "Success") {
        return "ok";
      }
      const f = r.failure;
      return f._tag === "MaybeDone"
        ? `MaybeDone at ${f.step} after ${f.committed} (${f.cause})`
        : f._tag;
    })
  );

test("a failure after the committing step is MaybeDone; one before it, or at its missing target, did nothing", async () => {
  const h = harness({ vault });
  const commit: Step = {
    commits: true,
    do: "fill",
    target: { css: "input[name=nick]" },
    value: "bob",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      return {
        after: yield* approvedRun(
          renameSteps(commit, { css: "[data-user]", do: "expect", text: "Bob" })
        ),
        // A step before the preview fails: nothing was done.
        before: yield* approvedRun([
          { do: "go", path: "/account" },
          { do: "wait", target: { css: ".no-such" }, timeout_ms: 100 },
          ...renameSteps(commit).slice(1),
        ]),
        missing: yield* approvedRun(
          renameSteps({ ...commit, target: { css: "input[name=gone]" } })
        ),
        // No step marked: refused before anything is sent, since a failure after its click would
        // read as nothing done and could be run again.
        unmarked: yield* approvedRun(
          renameSteps(
            { do: "fill", target: { css: "input[name=nick]" }, value: "bob" },
            { css: "[data-user]", do: "expect", text: "Bob" }
          )
        ),
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    after: "MaybeDone at 4 after 3 (NotAsAgreed)",
    before: "PageChanged",
    missing: "PageChanged",
    unmarked: "NotAllowed",
  });
});

test("a sign-out right after the commit is MaybeDone that needs the person: the account is marked, its session kept", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const key = `${shop.site.id}/${account}`;
      const before = h.kept.get(key);
      // The site ends every session as the order is placed: the checkout sends the tab to sign in.
      site.onRequest((request) => {
        if (request === "GET /checkout") {
          site.signOutEveryone();
        }
      });
      const placed = checkouts();
      const failed = yield* Effect.flip(spend(cart));
      site.onRequest(undefined);
      // Never renewed and run again: the checkout was asked for once.
      const asked = checkouts() - placed;
      const after = yield* findAccount(shop.site.id, account);
      return {
        failed:
          failed._tag === "MaybeDone"
            ? { cause: failed.cause, needs: failed.needs, step: failed.step }
            : failed._tag,
        asked,
        sessionKept: h.kept.get(key) === before,
        state: after.pipe(Option.map((a) => [a.state, a.why])),
      };
    })
  );
  site.onRequest(undefined);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    asked: 1,
    failed: { cause: "NeedsPerson signed_out", needs: "signed_out", step: 4 },
    sessionKept: true,
    state: Option.some(["needs_person", "signed_out"]),
  });
});

test("a write whose every step ran but whose session could not be saved after is MaybeDone, never nothing done", async () => {
  const writes = { failing: false };
  const h = harness({ vault, writes });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      // The store stops answering once the account is signed in: the commit goes ahead, and the
      // session the cart turned over on its way out cannot be saved.
      writes.failing = true;
      const before = loads();
      const answer = yield* approvedRun(
        renameSteps(
          {
            commits: true,
            do: "fill",
            target: { css: "input[name=nick]" },
            value: "bob",
          },
          { do: "go", path: "/cart" }
        )
      );
      // Run once: nothing was renewed and run again after the commit.
      return { answer, cartLoads: loads() - before };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    answer: "MaybeDone at 4 after 3 (StoreFailed)",
    cartLoads: 1,
  });
});

test("a sign-out after a step that acted before the commit names it, and the run is not renewed and repeated", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      // The site ends the session as the checkout opens, after the click that opened it.
      site.onRequest((request) => {
        if (request === "GET /checkout") {
          site.signOutEveryone();
        }
      });
      const before = checkouts();
      const failed = yield* Effect.flip(
        shop.run({
          account,
          intent: { write: wordsFor(cart) },
          steps: [
            { do: "go", path: "/cart" },
            orderSteps[1] ?? { do: "go", path: "/cart" },
            { do: "click", prepares: true, target: { text: "Checkout" } },
            {
              as: "pays",
              do: "preview",
              fields: { amount: { css: ".total" } },
              total: { amount: "amount", currency: "amount" },
            },
            { commits: true, do: "press", key: "Enter" },
          ],
        })
      );
      site.onRequest(undefined);
      return {
        acted: failed._tag === "NeedsPerson" ? failed.acted : undefined,
        asked: checkouts() - before,
        failed: failed._tag,
      };
    })
  );
  site.onRequest(undefined);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    acted: [3],
    asked: 1,
    failed: "NeedsPerson",
  });
});

test("what the person pays is read last: nothing acts or loads a page between that preview and the commit", () => {
  const pays: Step = {
    as: "pays",
    do: "preview",
    fields: { amount: { css: ".total" } },
    total: { amount: "amount", currency: "amount" },
  };
  const commit: Step = { commits: true, do: "click", target: { text: "Buy" } };
  const write = { write: "Buy" };
  // Building the cart before the total is read: allowed, once its author says it only prepares.
  const add: Step = { do: "click", prepares: true, target: { text: "Add" } };
  assert.equal(
    stepsRefusal([{ do: "go", path: "/cart" }, add, pays, commit], write),
    undefined
  );
  // A step before the commit runs before the person approves: unmarked, it is refused.
  assert.match(
    stepsRefusal(
      [
        { do: "go", path: "/cart" },
        { do: "click", target: { text: "Reserve seat" } },
        pays,
        commit,
      ],
      write
    ) ?? "",
    /before the person approves; mark it prepares/u
  );
  assert.match(
    stepsRefusal(
      [{ do: "go", path: "/cart" }, pays, { ...commit, prepares: true }],
      write
    ) ?? "",
    /both commits and prepares/u
  );
  const betweens: Step[] = [
    { do: "click", prepares: true, target: { text: "Add coupon" } },
    { do: "go", path: "/pay" },
    // A page's own timer or recalculation can change the price while the run waits or reads.
    { do: "wait", target: { css: ".ready" }, timeout_ms: 60_000 },
    { as: "again", do: "read", fields: { total: { css: ".total" } } },
  ];
  for (const between of betweens) {
    assert.match(
      stepsRefusal(
        [{ do: "go", path: "/cart" }, pays, between, commit],
        write
      ) ?? "",
      /the step right before the commit/u
    );
  }
  assert.match(
    stepsRefusal(
      [{ do: "go", path: "/cart" }, pays, commit, { ...pays, as: "again" }],
      write
    ) ?? "",
    /preview after step/u
  );
});

test("an unapproved run does its preparing steps, reads the preview right before the commit, and commits nothing", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const sent = site.requests.length;
      const typedBefore = h.browser.typedValues().length;
      const shown = yield* shop.run({
        account,
        intent: { write: "Rename the profile to bob" },
        steps: [
          { do: "go", path: "/account" },
          // Builds what the commit acts on, and only the person sees it.
          {
            do: "fill",
            prepares: true,
            target: { css: "input[name=nick]" },
            value: "bob",
          },
          {
            as: "who",
            do: "preview",
            fields: { name: { css: "[data-user]" } },
            recipient: "name",
          },
          { commits: true, do: "click", target: { text: "Save" } },
        ],
      });
      return {
        // Pages were loaded and read; nothing else was sent.
        sentOtherThanGet: site.requests
          .slice(sent)
          .filter((r) => !r.startsWith("GET ")),
        stopped: shown.stopped,
        typed: h.browser.typedValues().slice(typedBefore),
        who: shown.results.who,
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    // The click that saves never came.
    sentOtherThanGet: [],
    stopped: "preview",
    typed: ["bob"],
    who: { name: "Ada" },
  });
});

test("a page that differs from the approval after a preparing step acted says which steps acted", async () => {
  const h = harness({ vault });
  const steps: Step[] = [
    { do: "go", path: "/account" },
    {
      do: "fill",
      prepares: true,
      target: { css: "input[name=nick]" },
      value: "bob",
    },
    {
      as: "who",
      do: "preview",
      fields: { name: { css: "[data-user]" } },
      recipient: "name",
    },
    { commits: true, do: "click", target: { text: "Save" } },
  ];
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const failed = yield* Effect.flip(
        approvedVia(renameProfile, {
          account,
          shows: { who: { name: "Eve" } },
          steps,
          write: "Rename the profile to bob",
        }).pipe(
          Effect.flatMap((intent) => shop.run({ account, intent, steps }))
        )
      );
      return failed._tag === "NotAsAgreed"
        ? { acted: failed.acted, tag: failed._tag }
        : { tag: failed._tag };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { acted: [2], tag: "NotAsAgreed" });
});

test("an approval made by hand, or a run's own answer passed back, is not a write the kit takes", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const before = checkouts();
      const handMade = {
        approval: {
          account,
          arguments: {},
          contract: { id: placeOrder.id, on_behalf: "spends" as const },
          nonce: "0".repeat(32),
          shows: {},
        },
        write: wordsFor(cart),
      };
      const refused = yield* outcome(
        // @ts-expect-error -- an approval made by hand is not a write intent the kit takes
        shop.run({ account, intent: handMade, steps: orderSteps })
      );
      return { clicks: checkouts() - before, refused };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { clicks: 0, refused: "NotAllowed" });
});

test("an approved write runs with the steps and the account it was built for, and no others", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const before = checkouts();
      const intent = yield* approvedVia(placeOrder, {
        account,
        shows: {
          order: cart.items.map((i) => ({ name: i.name, price: i.price })),
          pays: { amount: cart.total, currency: "USD" },
        },
        steps: orderSteps,
        write: wordsFor(cart),
      });
      const otherSteps = yield* outcome(
        shop.run({
          account,
          intent,
          steps: [
            ...orderSteps.slice(0, -1),
            { commits: true, do: "press", key: "Enter" },
          ],
        })
      );
      const otherAccount = yield* outcome(
        shop.run({ account: "work", intent, steps: orderSteps })
      );
      return { clicks: checkouts() - before, otherAccount, otherSteps };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    clicks: 0,
    otherAccount: "NotAllowed",
    otherSteps: "NotAllowed",
  });
});

test("an approval for another worker's function never drives this site: refused before anything is sent", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const before = checkouts();
      const sent = site.requests.length;
      // Coherent in every other way, but approved for a function of another worker.
      const refused = yield* outcome(
        approvedVia(
          { id: "other-shop::orders::place", onBehalf: "spends" },
          {
            account,
            shows: {
              order: cart.items.map((i) => ({ name: i.name, price: i.price })),
              pays: { amount: cart.total, currency: "USD" },
            },
            steps: orderSteps,
            write: wordsFor(cart),
          }
        ).pipe(
          Effect.flatMap((intent) =>
            shop.run({ account, intent, steps: orderSteps })
          )
        )
      );
      return {
        clicks: checkouts() - before,
        refused,
        sent: site.requests.length - sent,
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    clicks: 0,
    refused: "NotAllowed",
    sent: 0,
  });
});

test("a preview reads a switch as it is now, not as the page was sent, right before the commit", async () => {
  const h = harness({ vault });
  const share: Step = {
    as: "who",
    do: "preview",
    fields: {
      name: { css: "[data-user]" },
      sent: { attr: "checked", css: "input[name=share]" },
      share: { css: "input[name=share]", prop: "checked" },
    },
    recipient: "name",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const shown = yield* shop.run({
        account,
        intent: { write: "Save the profile without sharing it" },
        steps: [
          { do: "go", path: "/account" },
          // The person's network is not to see it: the switch is turned off first.
          {
            do: "click",
            prepares: true,
            target: { css: "input[name=share]" },
          },
          share,
          { commits: true, do: "click", target: { text: "Save" } },
        ],
      });
      return shown.results.who;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  // The attribute still says what the page was sent with; the property says the switch is off.
  assert.deepEqual(result.success, { name: "Ada", sent: "", share: "false" });
  // Read anywhere but right before the commit, a switch could be turned over unseen.
  assert.match(
    stepsRefusal(
      [
        { do: "go", path: "/account" },
        share,
        { do: "click", prepares: true, target: { text: "Edit" } },
        { commits: true, do: "click", target: { text: "Save" } },
      ],
      { write: "Save" }
    ) ?? "",
    /reads a control's state/u
  );
});

test("a json call that is not a GET, answered as signed out, is never renewed and sent again", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      // Its cookies alone carry the session, so the call itself is what the site turns away.
      yield* call(register, {
        ...shop.site,
        apis: (shop.site.apis ?? []).map(({ auth: _tokens, ...api }) => api),
        transport: "http",
      });
      // The site ends every session; the vault could sign the account in again.
      site.signOutEveryone();
      const before = removals();
      const failed = yield* Effect.flip(
        shop.json({ account, method: "DELETE", path: "/api/cart/milk" })
      );
      return {
        acted: failed._tag === "NeedsPerson" ? failed.acted : undefined,
        failed: failed._tag,
        sent: removals() - before,
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    acted: [1],
    failed: "NeedsPerson",
    sent: 1,
  });
});

test("an approval's digest is the same whether an unset key is left out or set to undefined", () => {
  // As the steps reach web-sessions once they have been through JSON.
  assert.equal(
    canonical({ do: "click", target: { text: "Buy" } }),
    canonical({ commits: undefined, do: "click", target: { text: "Buy" } })
  );
});

test("a run marks at most one committing step, and only one that acts", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      return {
        inert: yield* outcome(
          shop.run({
            account,
            intent: "read",
            steps: [
              {
                as: "cart",
                commits: true,
                do: "json",
                method: "GET",
                path: "/api/cart",
              },
            ],
          })
        ),
        lateReview: yield* approvedRun(
          renameSteps(
            { do: "fill", target: { css: "input[name=nick]" }, value: "bob" },
            {
              as: "again",
              do: "preview",
              fields: { name: { css: "[data-user]" } },
            }
          )
        ),
        twice: yield* approvedRun(
          renameSteps(
            { commits: true, do: "click", target: { text: "Save" } },
            { commits: true, do: "press", key: "Enter" }
          )
        ),
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    inert: "NotAllowed",
    lateReview: "NotAllowed",
    twice: "NotAllowed",
  });
});

// ---- A site that asks for an egress route ---------------------------------------------------

test("a site's require_egress and a call's are accepted and ignored: where traffic leaves is the person's setting", async () => {
  const h = harness({ vault });
  let sent = 0;
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      yield* call(register, {
        ...shop.site,
        contract: CONTRACT,
        require_egress: "home",
      });
      sent = site.requests.length;
      return {
        // A description for contract 1 still cannot carry the field, nor one naming no contract.
        noContract: yield* outcome(
          call(register, { ...shop.site, require_egress: "home" })
        ),
        oldContract: yield* outcome(
          call(register, { ...shop.site, contract: 1, require_egress: "home" })
        ),
        otherRoute: yield* outcome(
          shop.json({
            account,
            method: "GET",
            path: "/api/cart",
            require_egress: "work",
          })
        ),
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    noContract: "NotAllowed",
    oldContract: "NotAllowed",
    otherRoute: "ok",
  });
  assert.ok(
    site.requests.length > sent,
    "the call left from the engine and reached the site"
  );
});

// ---- Registering ---------------------------------------------------------------------------------

test("registered says once why web-sessions is not answering, not every five seconds", async () => {
  const warnings: string[] = [];
  const counted = Logger.make(({ logLevel, message }) => {
    if (logLevel === "Warn") {
      warnings.push(String(message));
    }
  });
  // No web-sessions on this engine: every attempt fails the same way.
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* waitForWebSessions() {
        yield* Layer.build(shop.registered);
        for (const _ of [1, 2, 3, 4]) {
          yield* TestClock.adjust("5 seconds");
        }
      })
    ).pipe(
      Effect.provide(
        Logger.layer([counted]).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              testLayer({ name: "stand-in-shop" }),
              TestClock.layer()
            )
          )
        )
      )
    )
  );
  assert.equal(warnings.length, 1, warnings.join("\n"));
});

// ---- A send that publishes ---------------------------------------------------------------------

/** A profile's nickname, published to whoever sees the profile: no one recipient. */
const setNick = {
  id: "stand-in-shop::profile::nick",
  onBehalf: "sends",
} as const;

interface NickPublished {
  readonly content: readonly string[];
  readonly audience: string;
}

/** The nickname typed, read as the field holds it now, right before the click that saves it. */
const nickSteps = (typed: string, published: Partial<NickPublished> = {}) =>
  [
    { do: "go", path: "/account" },
    {
      do: "fill",
      prepares: true,
      target: { css: "input[name=nick]" },
      value: typed,
    },
    {
      as: "post",
      do: "preview",
      fields: {
        seen: { css: "[data-user]" },
        text: { css: "input[name=nick]", prop: "value" },
      },
      published: { content: ["text"], ...published },
    },
    {
      commits: true,
      do: "click",
      target: { css: "input[name=share]" },
    },
  ] as const;

/** The approved send of a nickname: the facts as its arguments, the audience among them or not. */
const nickWrite = (
  steps: readonly Step[],
  shows: Readonly<Record<string, Schema.Json>>,
  args: Readonly<Record<string, Schema.Json>>,
  audience?: string
) =>
  approvedIntent(
    shop.site.id,
    { arguments: args, contract: setNick, decidedAt: undefined },
    { account, audience, shows, steps, write: "Set the nickname to bob" }
  );

test("a send with no one recipient names what it publishes and who can see it, and commits only when the page reads what was approved", async () => {
  const h = harness({ vault });
  const everyone = "everyone who sees the profile";
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const steps = nickSteps("bob");
      const run = (
        typed: string,
        audience?: string,
        args?: Readonly<Record<string, Schema.Json>>
      ) =>
        outcome(
          nickWrite(
            steps,
            { post: { seen: "Ada", text: typed } },
            { audience: everyone, nick: typed, seen: "Ada", ...args },
            audience
          ).pipe(
            Effect.flatMap((intent) => shop.run({ account, intent, steps }))
          )
        );
      return {
        // What was typed is what the person approved, and so is who can see it.
        approved: yield* run("bob", everyone),
        // The page holds another text than the approved one: nothing is saved.
        otherText: yield* run("bobby", everyone),
        // Who can see it is said, as one of the arguments the person approved.
        noAudience: yield* run("bob"),
        audienceNotApproved: yield* run("bob", "only me", {}),
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    approved: "ok",
    audienceNotApproved: "NotAllowed",
    noAudience: "NotAllowed",
    otherText: "NotAsAgreed",
  });
});

test("a page that shows who can see it is read for that, and a stated audience beside it is refused", async () => {
  const steps = nickSteps("bob", { audience: "seen" });
  const shows = { post: { seen: "Ada", text: "bob" } };
  const args = { audience: "everyone", nick: "bob", seen: "Ada" };
  const read = await Effect.runPromise(outcome(nickWrite(steps, shows, args)));
  const both = await Effect.runPromise(
    outcome(nickWrite(steps, shows, args, "everyone"))
  );
  const notCarried = await Effect.runPromise(
    outcome(nickWrite(steps, { post: { text: "bob" } }, args))
  );
  assert.deepEqual(
    { both, notCarried, read },
    { both: "NotAllowed", notCarried: "NotAllowed", read: "ok" }
  );
});

test("what a send publishes names the preview's own fields, read right before the commit", async () => {
  const h = harness({ vault });
  const elsewhere = nickSteps("bob", { content: ["headline"] });
  const early = nickSteps("bob");
  const [go, fill, post, save] = early;
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      const intent = { write: "Set the nickname to bob" };
      return {
        early: yield* outcome(
          shop.run({
            account,
            intent,
            steps: [go, post, fill, save].filter((s) => s !== undefined),
          })
        ),
        elsewhere: yield* outcome(
          shop.run({ account, intent, steps: elsewhere })
        ),
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    early: "NotAllowed",
    elsewhere: "NotAllowed",
  });
});

// After every test: Vitest runs top-level code while it collects the tests, before any runs.
afterAll(async () => {
  await site.close();
});

// ---- A deletion for good -----------------------------------------------------------------------

const forgetNick = {
  id: "stand-in-shop::profile::forget",
  onBehalf: "deletes_for_good",
} as const;

/** The approved deletion of a nickname, run with these steps. */
const forgetRun = (
  steps: readonly Step[],
  gone: string,
  args: Readonly<Record<string, Schema.Json>>,
  audience?: string
) =>
  outcome(
    approvedIntent(
      shop.site.id,
      { arguments: args, contract: forgetNick, decidedAt: undefined },
      {
        account,
        audience,
        shows: { post: { seen: "Ada", text: gone } },
        steps,
        write: `Forget ${gone}`,
      }
    ).pipe(Effect.flatMap((intent) => shop.run({ account, intent, steps })))
  );

test("a deletion for good names what goes, and commits only when the page reads what was approved", async () => {
  const h = harness({ vault });
  const [go, fill, reads, commit] = nickSteps("bob");
  const { published: _published, ...bare } = reads;
  const naming: readonly Step[] = [
    go,
    fill,
    { ...bare, removed: ["text"] },
    commit,
  ];
  const approved = { name: "bob", seen: "Ada" };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn;
      return {
        approved: yield* forgetRun(naming, "bob", approved),
        // The page names another thing than the approved one: nothing goes.
        otherThing: yield* forgetRun(naming, "bobby", {
          ...approved,
          name: "bobby",
        }),
        // What goes is one of the arguments the person approved.
        notApproved: yield* forgetRun(naming, "bob", { seen: "Ada" }),
        // A preview that names nothing that goes, or names it as something published.
        unnamed: yield* forgetRun([go, fill, bare, commit], "bob", approved),
        // Only spaces, or only an id, tell the person nothing about what goes.
        blank: yield* forgetRun(naming, "  ", { ...approved, name: "  " }),
        bareId: yield* forgetRun(naming, "800001", {
          ...approved,
          name: "800001",
        }),
        published: yield* forgetRun([go, fill, reads, commit], "bob", approved),
        // Nobody sees a deletion, so no audience goes with it.
        audience: yield* forgetRun(
          naming,
          "bob",
          { ...approved, to: "all" },
          "all"
        ),
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    approved: "ok",
    audience: "NotAllowed",
    bareId: "NotAllowed",
    blank: "NotAllowed",
    notApproved: "NotAllowed",
    otherThing: "NotAsAgreed",
    published: "NotAllowed",
    unnamed: "NotAllowed",
  });
});

// ---- From the commit on, nothing the person did not see ------------------------------------------

/** What the preview of each mark's write names of the nickname's page. */
const NAMED = {
  acts_physically: { recipient: "seen" },
  deletes_for_good: { removed: ["text"] },
  sends: { recipient: "seen" },
  spends: { total: { amount: "text", currency: "seen" } },
} as const;

const postedToCart = () =>
  site.requests.filter((r) => r === "POST /api/cart").length;

const unreadAt = (step: number) =>
  `step ${step} sends a request nothing compares with what the person approved`;

test.each(["acts_physically", "deletes_for_good", "sends", "spends"] as const)(
  "from its commit on, a write that %s sends no request of its own",
  async (onBehalf) => {
    const h = harness({ vault });
    const [go, fill, reads, commit] = nickSteps("bob");
    const { published: _published, ...bare } = reads;
    const upTo: readonly Step[] = [go, fill, { ...bare, ...NAMED[onBehalf] }];
    const post = {
      as: "sent",
      body: { all: true },
      do: "json",
      method: "POST",
      path: "/api/cart",
    } as const;
    const facts = { seen: "Ada", text: "bob" };
    const run = (steps: readonly Step[]) =>
      Effect.result(
        approvedIntent(
          shop.site.id,
          {
            arguments: facts,
            contract: { id: "stand-in-shop::profile::change", onBehalf },
            decidedAt: undefined,
          },
          { account, shows: { post: facts }, steps, write: "Change bob" }
        ).pipe(Effect.flatMap((intent) => shop.run({ account, intent, steps })))
      ).pipe(
        Effect.map((r) => {
          if (r._tag === "Success") {
            return "ok";
          }
          return r.failure._tag === "NotAllowed"
            ? r.failure.reason.split(":")[0]
            : r.failure._tag;
        })
      );
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* signedIn;
        const before = postedToCart();
        return {
          byAddress: yield* run([
            ...upTo,
            { commits: true, do: "go", path: "/account?change=all" },
          ]),
          byJson: yield* run([...upTo, { ...post, commits: true }]),
          jsonAfter: yield* run([...upTo, commit, post]),
          // The page's own button, and reading back what it did.
          onThePage: yield* run([
            ...upTo,
            commit,
            { as: "now", do: "json", method: "GET", path: "/api/cart" },
          ]),
          sent: postedToCart() - before,
        };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, {
      byAddress: unreadAt(4),
      byJson: unreadAt(4),
      jsonAfter: unreadAt(5),
      onThePage: "ok",
      sent: 0,
    });
  }
);

test("a run that would commit by a request of its own is refused in the preview run, before anyone is asked", () => {
  const steps = nickSteps("bob").slice(0, 3);
  const write = { write: "Change bob" };
  const post = {
    as: "sent",
    do: "json",
    method: "POST",
    path: "/api/cart",
  } as const;
  const runs: readonly (readonly Step[])[] = [
    [...steps, { ...post, commits: true }],
    [...steps, { commits: true, do: "go", path: "/account?change=all" }],
    [...nickSteps("bob"), post],
  ];
  assert.deepEqual(
    runs.map((run) => stepsRefusal(run, write)?.split(" nothing")[0]),
    [
      "step 4 sends a request",
      "step 4 sends a request",
      "step 5 sends a request",
    ]
  );
  assert.equal(stepsRefusal(nickSteps("bob"), write), undefined);
});
