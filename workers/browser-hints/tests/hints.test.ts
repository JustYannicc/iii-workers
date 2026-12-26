import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer, Ref } from "effect";
import type { WideEvent } from "evlog";
import { call, testLayer } from "iii-effect";
import { test } from "vitest";

import { buildCatalog, lookup } from "../src/catalog.ts";
import type { Catalog } from "../src/catalog.ts";
import { reason, tools, visit } from "../src/contracts.ts";
import { history } from "../src/history.ts";
import { handlers, hooks } from "../src/hooks.ts";

const row = {
  function_id: "shop::orders::list",
  worker: "shop",
  namespace: "default",
  says_it_reads: true,
  description: "List orders",
  standing: "reads",
  decided_by: "definition",
} as const;
const service = {
  id: "shop",
  owner: "shop",
  accounts: ["sample"],
  vendor_host: "shop.example.org",
};
const pages = { id: "shop", owner: "shop", hosts: ["store.example.org"] };
const catalog = buildCatalog(
  [
    row,
    { ...row, function_id: "shop::items::search", description: "Search items" },
  ],
  [service],
  [pages],
  "default",
  "default_deny"
);
const url = "https://shop.example.org/orders?filter=sample#private";
const nav = (address = url, turn = "a") => ({
  step: 0,
  session_id: "chat",
  turn_id: turn,
  call: {
    id: randomUUID(),
    function_id: "browser::navigate",
    namespace: "default",
    arguments: { session_id: "tab" },
  },
  result: {
    is_error: false,
    content: [{ type: "text", text: "Original result" }],
    details: { ok: true, url: address },
  },
});
const use = {
  ...nav(),
  step: 1,
  call: { ...nav().call, function_id: "browser::snapshot" },
  result: { is_error: false },
};

test("matches declared hosts exactly, ranks the page's functions and quotes only registered IDs", () => {
  const hit = lookup(catalog, url);
  assert.ok(hit);
  assert.match(
    hit.hint,
    /shop is already connected\. Try shop::orders::list or shop::items::search/u
  );
  assert.match(
    lookup(catalog, "https://store.example.org/items")?.hint ?? "",
    /Try shop::items::search/u
  );
  for (const address of [
    "file://shop.example.org/",
    "https://shop.example.org.other.example.net",
    "https://shop.example.org/setup",
    "https://shop.example.org/developers/apps",
    "https://shop.example.org/apps/admin",
    "https://shop.example.org/account/tokens",
    "https://elsewhere.example.org/?host=shop.example.org",
    "invalid",
  ]) {
    assert.equal(lookup(catalog, address), undefined);
  }
  assert.doesNotMatch(
    JSON.stringify(hit),
    /private|sample|filter|List orders/u
  );
});
test("new services need no host table and unclassified, denied and ambiguous matches are skipped", () => {
  const other = {
    ...row,
    function_id: "example::find",
    worker: "example",
    description: "Search https://store.example.net/products",
  };
  const next = buildCatalog(
    [other],
    [{ id: "example", owner: "example", accounts: ["test"] }],
    [],
    "default",
    "default_deny"
  );
  assert.equal(lookup(next, "https://store.example.net")?.worker, "example");
  for (const standing of ["never", "unclassified", "denied_by_list"] as const) {
    assert.equal(
      buildCatalog(
        [{ ...row, standing }],
        [service],
        [pages],
        "default",
        "default_deny"
      ).size,
      0
    );
  }
  const mixed = buildCatalog(
    [row, other],
    [service, { ...service, id: "example", owner: "example" }],
    [],
    "default",
    "list"
  );
  assert.equal(lookup(mixed, url), undefined);
});
test("one hint per turn and host, plus one reminder at a connected sign-in", () => {
  const { after } = history();
  assert.notEqual(after(nav(), catalog).hint, undefined);
  assert.equal(after(nav(), catalog).hint, undefined);
  const login = nav("https://shop.example.org/users/sign_in");
  assert.notEqual(after(login, catalog).hint, undefined);
  assert.deepEqual(after(nav("https://shop.example.org/log_in"), catalog), {});
  assert.notEqual(after(nav(url, "b"), catalog).hint, undefined);
  assert.notEqual(
    after({ ...nav(), session_id: "other" }, catalog).hint,
    undefined
  );
  const offline = buildCatalog(
    [row],
    [{ ...service, accounts: [] }],
    [],
    "default",
    "list"
  );
  const task = history();
  assert.doesNotMatch(task.after(nav(), offline).hint ?? "", /connected/u);
  assert.equal(task.after(login, offline).hint, undefined);
});
test("a failed navigation, download or move off the site cannot credit the previous site", () => {
  for (const details of [
    { url, ok: false },
    { url, download: { name: "file" } },
    { url: "https://elsewhere.example.org" },
    { url, error: "failure" },
  ]) {
    const { after } = history();
    assert.notEqual(after(nav(), catalog).hint, undefined);
    assert.deepEqual(
      after({ ...nav(), result: { ...nav().result, details } }, catalog),
      {}
    );
    assert.deepEqual(after(use, catalog), {});
  }
});
test("only a successful follow-up earns one fixed reason, joined by call and tab", () => {
  for (const [description, expected] of [
    ["Function missing", "function_missing"],
    ["Worker failed", "worker_failed"],
    ["private detail", "unspecified"],
  ] as const) {
    const { before, after } = history();
    const start = {
      ...nav(),
      call: {
        id: "open",
        function_id: "browser::sessions::start",
        namespace: "default",
      },
      result: { ...nav().result, details: { url, session_id: "tab" } },
    };
    assert.notEqual(after(start, catalog).hint, undefined);
    before({ ...use, call: { ...use.call, description } });
    assert.deepEqual(
      after(
        {
          ...use,
          call: {
            ...use.call,
            id: "other",
            arguments: { session_id: "other" },
          },
        },
        catalog
      ),
      {}
    );
    assert.deepEqual(after(use, catalog), {
      gap: { worker: "shop", host: "shop.example.org", reason: expected },
    });
    assert.deepEqual(after(use, catalog), {});
  }
});

test.each(["harness", "other"])(
  "only the harness can append, with the original result intact and a host-only event (%s)",
  async (caller) => {
    const events: WideEvent[] = [];
    const observed: unknown[] = [];
    const live = hooks.pipe(
      Layer.provideMerge(handlers(Ref.makeUnsafe<Catalog>(catalog))),
      Layer.provideMerge(
        testLayer({
          name: "browser-hints",
          caller: { worker: caller },
          onEvent: (e) => {
            events.push(e);
          },
          onObserve: (o) => {
            observed.push(o.source);
          },
        })
      )
    );
    const answer = await Effect.runPromise(
      Effect.gen(function* drive() {
        const generation = {
          session_id: "chat",
          turn_id: "a",
          step: 0,
          own_namespace: "default",
          generate: { tools: [{ name: row.function_id }] },
        };
        assert.deepEqual(yield* call(visit, nav()), { decision: "continue" });
        yield* call(tools, {
          ...generation,
          generate: { tools: [{ name: "browser::navigate" }] },
        });
        assert.deepEqual(yield* call(visit, nav()), { decision: "continue" });
        yield* call(tools, generation);
        assert.deepEqual(yield* call(visit, { ...nav(), step: 1 }), {
          decision: "continue",
        });
        // The harness projects a missing session_id in a tab start as null arguments.
        const open = yield* call(visit, {
          ...nav(),
          call: {
            ...nav().call,
            function_id: "browser::sessions::start",
            arguments: null,
          },
          result: { ...nav().result, details: { url, session_id: "tab" } },
        });
        yield* call(reason, {
          ...use,
          call: { ...use.call, description: "Worker failed" },
        });
        yield* call(visit, use);
        yield* call(visit, use);
        return open;
      }).pipe(Effect.provide(live))
    );
    assert.equal(answer.decision, "continue");
    assert.equal(observed.length, 4);
    if (caller === "harness") {
      assert.deepEqual(answer.mutations?.content[0], nav().result.content[0]);
      assert.equal(answer.mutations?.content.length, 2);
      assert.doesNotMatch(JSON.stringify(answer), /items::search/u);
    } else {
      assert.equal(answer.mutations, undefined);
    }
    assert.deepEqual(
      events.flatMap((e) =>
        e.browser_gap === undefined ? [] : [e.browser_gap]
      ),
      caller === "harness"
        ? [
            {
              host: "shop.example.org",
              worker: "shop",
              worker_failed: 1,
            },
          ]
        : []
    );
    assert.doesNotMatch(
      JSON.stringify(events),
      /filter=sample|Original result|#private/u
    );
  }
);

test("Connect setup pages are not product hosts", () => {
  const offered = {
    id: "orders",
    owner: "shop",
    accounts: ["sample"],
    connecting: { key_from: { url: "https://orders.example.org/setup" } },
  };
  const page = "https://orders.example.org/login";
  const current = buildCatalog([row], [offered], [], "default", "default_deny");
  assert.equal(lookup(current, page), undefined);
  const noOwner = buildCatalog(
    [row],
    [
      {
        ...offered,
        vendor_host: "orders.example.org",
        owner: undefined,
        id: "shop",
      },
    ],
    [],
    "default",
    "default_deny"
  );
  assert.equal(lookup(noOwner, page), undefined);
});

test("redelivery repeats the hint without a gap and projected null details retain the tab", () => {
  const { after } = history();
  const first = nav();
  const hint = after(first, catalog);
  assert.deepEqual(after(first, catalog), hint);
  const read = {
    ...use,
    call: { ...use.call, function_id: "browser::dom::read" },
    result: { is_error: false, details: null },
  };
  assert.equal(after(read, catalog).gap?.reason, "unspecified");
  assert.deepEqual(after(read, catalog), {});
});
test("a run or screenshot on another host cannot attribute a gap to the old tab", () => {
  for (const key of ["page", "details"]) {
    const { after } = history();
    after(nav(), catalog);
    const changed = {
      ...use,
      result: {
        is_error: false,
        details: { [key]: { url: "https://other.example.org" } },
      },
    };
    assert.deepEqual(after(changed, catalog), {});
    assert.deepEqual(after(use, catalog), {});
  }
});

test("a failed labelled interaction keeps its reason for a successful retry in this tab", () => {
  const { before, after } = history();
  after(nav(), catalog);
  before({ ...use, call: { ...use.call, description: "Worker failed" } });
  assert.deepEqual(
    after({ ...use, result: { is_error: true, details: null } }, catalog),
    {}
  );
  const retry = { ...use, call: { ...use.call, id: "retry" } };
  assert.equal(after(retry, catalog).gap?.reason, "worker_failed");
});

test("a failed navigation does not credit the old page and preserves the label for a same-host retry", () => {
  const { before, after } = history();
  after(nav(), catalog);
  const failed = nav();
  before({ ...failed, call: { ...failed.call, description: "Worker failed" } });
  assert.deepEqual(
    after({ ...failed, result: { is_error: true, details: null } }, catalog),
    {}
  );
  assert.equal(
    after({ ...nav(), step: 2 }, catalog).gap?.reason,
    "worker_failed"
  );
});

test("batched calls cannot consume a gap, and a worker outage cannot hide the next one", () => {
  const { before, after } = history();
  after(nav(), catalog);
  assert.deepEqual(after({ ...use, step: 0 }, catalog), {});
  before({ ...use, call: { ...use.call, description: "Worker failed" } });
  assert.deepEqual(after(use, new Map()), {
    gap: { host: "shop.example.org", worker: "shop", reason: "worker_failed" },
  });
  assert.deepEqual(after({ ...use, step: 2 }, catalog), {});
});
test("a move with no eligible tools clears the tab even during an outage", () => {
  const { after } = history();
  after(nav(), catalog);
  assert.deepEqual(
    after({ ...nav("https://other.example.org"), step: 1 }, new Map()),
    {}
  );
  assert.deepEqual(after({ ...use, step: 2 }, catalog), {});
});

test("shared hosts match a whole product segment and count only that product", () => {
  const host = "suite.example.org";
  const shop = {
    ...service,
    vendor_sites: [`${host}/shop`, "store.example.org"],
  };
  const list = { ...row, worker: "lists", function_id: "lists::list" };
  const lists = {
    id: "lists",
    owner: "lists",
    accounts: ["sample"],
    vendor_sites: [`${host}/lists`],
  };
  const index = buildCatalog(
    [row, list],
    [shop, lists],
    [{ ...pages, hosts: [host] }],
    "default",
    "default_deny"
  );
  const page = (path: string) => `https://${host}${path}`;
  assert.equal(lookup(index, "https://store.example.org")?.worker, "shop");
  assert.equal(lookup(index, page("/shop"))?.worker, "shop");
  for (const path of [
    "/",
    "/shopping",
    "/Shop",
    "/lists-old",
    "/other?next=/shop",
    "/shop/../other",
  ]) {
    assert.equal(lookup(index, page(path)), undefined);
  }
  const task = history();
  assert.match(
    task.after(nav(page("/shop/cart")), index).hint ?? "",
    /shop::orders/u
  );
  assert.deepEqual(task.after({ ...nav(page("/else")), step: 1 }, index), {});
  assert.match(
    task.after({ ...nav(page("/lists/private")), step: 2 }, index).hint ?? "",
    /lists::list/u
  );
  assert.deepEqual(task.after({ ...use, step: 3 }, index), {
    gap: { host, worker: "lists", reason: "unspecified" },
  });
  const off = buildCatalog(
    [row],
    [shop, { ...lists, accounts: [] }],
    [],
    "default",
    "default_deny"
  );
  assert.equal(lookup(off, page("/lists")), undefined);
});

test("a linked grant offers only its own reads on a shared site", () => {
  const catalogRead = { ...row, function_id: "shop::catalog::get" };
  const grant = {
    id: "shop-catalog",
    owner: "shop",
    accounts: ["sample"],
    vendor_sites: ["shop.example.org"],
    vendor_reads: [catalogRead.function_id],
  };
  const orders = {
    ...grant,
    id: "shop-orders",
    vendor_reads: [row.function_id],
  };
  const writes = { ...grant, id: "shop-write", vendor_reads: [] };
  const index = (grants: (typeof grant)[]) =>
    buildCatalog([row, catalogRead], grants, [], "default", "default_deny");
  for (const grants of [
    [grant, { ...orders, accounts: [] }],
    [{ ...orders, accounts: [] }, grant],
  ]) {
    const hit = lookup(index(grants), url);
    assert.ok(hit);
    assert.match(hit.hint, /shop::catalog::get/u);
    assert.doesNotMatch(hit.hint, /orders/u);
  }
  assert.equal(lookup(index([writes]), url), undefined);
  assert.match(
    lookup(index([orders, grant]), url)?.hint ?? "",
    /shop::orders::list/u
  );
  assert.equal(
    lookup(index([grant]), "https://shop.example.org/package/setup")?.worker,
    "shop"
  );
});
