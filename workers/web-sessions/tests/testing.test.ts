// `web-sessions/testing` as a service worker's tests use it: a small shop with a cart, a checkout
// that previews the order and a button that places it, driven through the kit alone.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";
import { call, CurrentInvocation, implement, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { defineSite } from "web-sessions/site";
import { withWebSessions } from "web-sessions/testing";
import type { Pages } from "web-sessions/testing";

import { approvedIntent } from "../src/approval.ts";
import { Failure } from "../src/contracts.ts";

const shop = defineSite({
  endpoints: [],
  id: "shop",
  name: "Shop",
  origins: ["https://shop.example.com"],
  pages: ["/cart", "/checkout", "/done"],
  signed_in: { css: ".account", path: "/cart" },
});

/** The shop's pages: the checkout's markup can change, and each order placed is kept. */
const shopPages = () => {
  const orders: string[] = [];
  const markup = { changed: false };
  const pages: Pages = {
    "/cart": `<p class="account">Ada</p>
      <ul><li class="item"><span class="name">Milk</span> <span class="price">1.60</span></li>
      <li class="item"><span class="name">Bread</span> <span class="price">3.20</span></li></ul>`,
    "/checkout": () =>
      markup.changed
        ? `<section class="sum"><b>2 items</b> <b>4.80</b></section>`
        : `<section class="summary"><span class="items">2 items</span>
           <span class="total" data-currency="CHF">4.80</span></section>
           <form method="post" action="/order"><button>Place order</button></form>`,
    "/done": `<p class="done">Thank you</p>`,
    "POST /order": (request) => {
      orders.push(request.account ?? "nobody");
      return { redirect: "/done" };
    },
  };
  return { markup, orders, pages };
};

const order = {
  as: "order",
  do: "preview" as const,
  fields: {
    currency: { attr: "data-currency", css: ".summary .total" },
    items: { css: ".summary .items" },
    total: { css: ".summary .total" },
  },
  // What the person pays in total: a spend's approval needs it.
  total: { amount: "total", currency: "currency" },
};
/** The shop service's spending function, as its contract marks it. */
const placeOrderContract = {
  id: "shop::orders::place",
  onBehalf: "spends",
} as const;

const placeOrder = [
  { do: "go" as const, path: "/checkout" },
  order,
  {
    commits: true as const,
    do: "click" as const,
    target: { text: "Place order" },
  },
];

/** What the person approves, as the service's spend function takes it: its own arguments. */
interface Order {
  readonly items: string;
  readonly total: string;
}
const wordsFor = (o: Order) => `Order ${o.items} for ${o.total}`;
const words = wordsFor({ items: "2 items", total: "4.80" });

/** The service's spend function: the approval is built from the facts, never passed in. */
const spend = (o: Order, steps = placeOrder) =>
  approvedIntent(
    shop.site.id,
    // What person-approval's proof carries for the spend function: its contract and arguments.
    {
      arguments: { currency: "CHF", items: o.items, total: o.total },
      contract: placeOrderContract,
      decidedAt: undefined,
    },
    {
      account: "personal",
      shows: { order: { currency: "CHF", items: o.items, total: o.total } },
      steps: placeOrder,
      write: wordsFor(o),
    }
  ).pipe(Effect.flatMap((intent) => shop.run({ intent, steps })));

await test("a read run returns what the page shows", async () => {
  const { pages } = shopPages();
  const h = await withWebSessions(shop, pages);
  const result = await h.run(
    shop.run({
      intent: "read",
      steps: [
        { do: "go", path: "/cart" },
        {
          as: "items",
          do: "read",
          each: ".item",
          fields: { name: { css: ".name" }, price: { css: ".price" } },
        },
      ],
    })
  );
  await h.close();
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(result.success.results.items, [
    { name: "Milk", price: "1.60" },
    { name: "Bread", price: "3.20" },
  ]);
  assert.deepEqual(
    h.seen.map((r) => [r.method, r.path, r.account]),
    [["GET", "/cart", "personal"]]
  );
  assert.equal(h.tabs.open, 0, "the tab was closed");
});

await test("a write run without approval stops at the preview and returns what it read, with no digest", async () => {
  const { orders, pages } = shopPages();
  const h = await withWebSessions(shop, pages);
  const result = await h.run(
    shop.run({ intent: { write: words }, steps: placeOrder })
  );
  await h.close();
  assert.ok(result._tag === "Success", String(result));
  assert.equal(result.success.stopped, "preview");
  assert.equal("previews" in result.success, false, "no digest to pass back");
  assert.deepEqual(result.success.results.order, {
    currency: "CHF",
    items: "2 items",
    total: "4.80",
  });
  assert.deepEqual(orders, [], "nothing after the preview ran");
});

await test("a total the page changes on its own after the preview read it stops the order at the click", async () => {
  const { orders, pages } = shopPages();
  const h = await withWebSessions(shop, pages, {
    // The page's own script moves the price right after the preview read it.
    pageChanges: (reads, page) => {
      if (reads === 1) {
        page.set(".summary .total", "5.80");
      }
    },
  });
  const result = await h.run(spend({ items: "2 items", total: "4.80" }));
  await h.close();
  assert.ok(result._tag === "Failure", String(result));
  assert.equal(result.failure._tag, "NotAsAgreed");
  assert.deepEqual(orders, [], "nothing was ordered");
});

await test("a page opened as the commit (a confirmation link) is the write: it never opens without the approval, nor in a read", async () => {
  const { pages } = shopPages();
  const h = await withWebSessions(shop, pages);
  const confirm = [
    { do: "go" as const, path: "/checkout" },
    order,
    { commits: true as const, do: "go" as const, path: "/done" },
  ];
  const facts = { currency: "CHF", items: "2 items", total: "4.80" };
  const unapproved = await h.run(
    shop.run({ intent: { write: words }, steps: confirm })
  );
  const read = await h.run(shop.run({ intent: "read", steps: confirm }));
  const doneBefore = h.seen.filter((r) => r.path === "/done").length;
  const approved = await h.run(
    approvedIntent(
      shop.site.id,
      { arguments: facts, contract: placeOrderContract, decidedAt: undefined },
      {
        account: "personal",
        shows: { order: facts },
        steps: confirm,
        write: words,
      }
    ).pipe(Effect.flatMap((intent) => shop.run({ intent, steps: confirm })))
  );
  await h.close();
  assert.ok(unapproved._tag === "Success", String(unapproved));
  assert.equal(unapproved.success.stopped, "preview");
  assert.ok(read._tag === "Failure" && read.failure._tag === "NotAllowed");
  assert.equal(
    doneBefore,
    0,
    "the confirmation was not opened before the approval"
  );
  assert.ok(approved._tag === "Success", String(approved));
  assert.equal(h.seen.filter((r) => r.path === "/done").length, 1);
});

await test("an approved write runs once: the same approval again is refused before anything is ordered", async () => {
  const { orders, pages } = shopPages();
  const h = await withWebSessions(shop, pages);
  const facts = { currency: "CHF", items: "2 items", total: "4.80" };
  const result = await h.run(
    Effect.gen(function* twice() {
      const intent = yield* approvedIntent(
        shop.site.id,
        {
          arguments: facts,
          contract: placeOrderContract,
          decidedAt: undefined,
        },
        {
          account: "personal",
          shows: { order: facts },
          steps: placeOrder,
          write: words,
        }
      );
      yield* shop.run({ intent, steps: placeOrder });
      return yield* shop.run({ intent, steps: placeOrder }).pipe(Effect.flip);
    })
  );
  await h.close();
  assert.ok(result._tag === "Success", String(result));
  assert.equal(result.success._tag, "NotAllowed");
  assert.equal(orders.length, 1, "ordered once");
});

await test("the spend function with the facts the page shows places the order", async () => {
  const { orders, pages } = shopPages();
  const h = await withWebSessions(shop, pages);
  const result = await h.run(spend({ items: "2 items", total: "4.80" }));
  await h.close();
  assert.ok(result._tag === "Success", String(result));
  assert.equal(result.success.stopped, undefined);
  assert.deepEqual(orders, ["personal"]);
  assert.deepEqual(
    h.seen.slice(-3).map((r) => `${r.method} ${r.path}`),
    ["GET /checkout", "POST /order", "GET /done"]
  );
});

await test("other facts than the page shows are NotAsAgreed, other steps than the approval was built for are refused, and nothing is clicked", async () => {
  const { orders, pages } = shopPages();
  const h = await withWebSessions(shop, pages);
  const otherWords = await h.run(
    Effect.flip(spend({ items: "2 items", total: "1.00" }))
  );
  const extraStep = await h.run(
    Effect.flip(
      spend({ items: "2 items", total: "4.80" }, [
        ...placeOrder,
        { do: "go", path: "/done" },
      ])
    )
  );
  await h.close();
  assert.ok(otherWords._tag === "Success" && extraStep._tag === "Success");
  assert.equal(otherWords.success._tag, "NotAsAgreed");
  // The kit takes an approved write only with the steps it was built for.
  assert.equal(extraStep.success._tag, "NotAllowed");
  assert.deepEqual(orders, []);
  assert.ok(!h.seen.some((r) => r.method === "POST"));
});

await test("a page whose markup changed is PageChanged, naming the step", async () => {
  const { markup, pages } = shopPages();
  const h = await withWebSessions(shop, pages);
  markup.changed = true;
  const result = await h.run(
    Effect.flip(shop.run({ intent: "read", steps: placeOrder.slice(0, 2) }))
  );
  await h.close();
  assert.ok(result._tag === "Success");
  assert.ok(result.success._tag === "PageChanged", result.success._tag);
  assert.equal(result.success.step, 2);
});

await test("a worker that does not own the site is refused before anything is sent", async () => {
  const { pages } = shopPages();
  const h = await withWebSessions(shop, pages);
  const result = await h.run(
    Effect.flip(
      shop.run({ intent: "read", steps: [{ do: "go", path: "/cart" }] })
    ),
    { worker: "other-worker" }
  );
  await h.close();
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "NotAllowed");
  assert.deepEqual(h.seen, []);
  assert.equal(h.tabs.count, 0);
});

await test("a preview reads the option a choose step picked", async () => {
  const delivery = defineSite({
    endpoints: [],
    id: "delivery",
    name: "Delivery",
    origins: ["https://delivery.example.com"],
    pages: ["/pick"],
    signed_in: { css: ".account", path: "/pick" },
  });
  const h = await withWebSessions(delivery, {
    "/pick": `<p class="account">Ada</p><form method="post" action="/send">
      <select id="speed" name="speed"><option value="slow">Slow</option><option value="fast">Fast</option></select>
      <button>Send</button></form>`,
  });
  const result = await h.run(
    delivery.run({
      intent: { write: "Send it fast" },
      steps: [
        { do: "go", path: "/pick" },
        {
          do: "choose",
          option: "Fast",
          prepares: true,
          target: { css: "#speed" },
        },
        {
          as: "pick",
          do: "preview",
          fields: { speed: { css: "#speed", prop: "value" } },
        },
        { commits: true, do: "click", target: { text: "Send" } },
      ],
    })
  );
  await h.close();
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.stopped, "preview");
  assert.deepEqual(result.success.results.pick, { speed: "fast" });
});

/** A function of the shop's own worker that reads the cart through web-sessions. */
const readCart = defineFunction({
  description: "Reads the cart, and says who called it.",
  error: Failure,
  id: "shop::cart::read",
  input: Schema.Struct({}),
  output: Schema.Struct({ caller: Schema.NullOr(Schema.String) }),
  readOnly: true,
});

await test("a call that comes from the harness reaches the service's function as the harness, and web-sessions as the service", async () => {
  const { pages } = shopPages();
  const h = await withWebSessions(shop, pages, {
    functions: serve(
      implement(readCart, () =>
        Effect.gen(function* reading() {
          const caller = (yield* CurrentInvocation)?.caller?.worker ?? null;
          yield* shop.run({
            intent: "read",
            steps: [{ do: "go", path: "/cart" }],
          });
          return { caller };
        })
      )
    ),
  });
  const result = await h.run(call(readCart, {}), { caller: "harness" });
  await h.close();
  assert.ok(result._tag === "Success");
  // The function saw the harness; web-sessions saw the shop, which owns the site, and read it.
  assert.deepEqual(result.success, { caller: "harness" });
  assert.deepEqual(
    h.seen.map((r) => r.path),
    ["/cart"]
  );
});

await test("a click on a box's label turns the box over, as in a browser", async () => {
  const h = await withWebSessions(shop, {
    "/cart": `<p class="account">Ada</p>
      <form method="post" action="/done">
        <label for="share">Share with my network</label>
        <input type="checkbox" id="share" name="share" value="yes" />
        <button>Save</button>
      </form>`,
    "/done": `<p class="done">Saved</p>`,
  });
  const result = await h.run(
    shop.run({
      intent: { write: "Share the cart" },
      steps: [
        { do: "go", path: "/cart" },
        {
          do: "click",
          prepares: true,
          target: { text: "Share with my network" },
        },
        {
          as: "sharing",
          do: "preview",
          fields: { shared: { css: "#share", prop: "checked" } },
        },
        { commits: true, do: "click", target: { text: "Save" } },
      ],
    })
  );
  await h.close();
  assert.ok(result._tag === "Success");
  assert.equal(result.success.stopped, "preview");
  assert.deepEqual(result.success.results.sharing, { shared: "true" });
});
