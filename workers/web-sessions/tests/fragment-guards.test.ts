import assert from "node:assert/strict";

import { Effect, Option } from "effect";
import { test } from "vitest";

import { Browser } from "../src/browser.ts";
import { openFragment } from "../src/fragment.ts";
import { defineSite } from "../src/site.ts";
import { withWebSessions } from "../src/testing.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";

const origin = "https://shop.example.com";
const shop = defineSite({
  endpoints: [],
  fragments: ["home/*", "orders/*"],
  id: "shop",
  name: "Shop",
  origins: [origin],
  pages: ["/", "/receipt"],
  sign_in: {
    password: "#password",
    path: "/login",
    username: "#name",
    submit: "button",
  },
  signed_in: { css: ".member", path: "/" },
});
const view = { do: "fragment", fragment: "home/dashboard" } as const;
const read = {
  as: "page",
  do: "read",
  fields: { heading: { css: "h1" } },
} as const;
const target = { text: "Submit" };
const commit = { commits: true, do: "click", target } as const;
const preview = { as: "delivery", do: "preview", fields: read.fields } as const;

for (const step of [
  { do: "click", target, prepares: true },
  { do: "fill", target, value: "Milk", prepares: true },
  { do: "choose", target, option: "One", prepares: true },
  { do: "press", key: "Enter", prepares: true },
  { do: "json", method: "POST", path: "/cart", as: "cart", prepares: true },
  { do: "json", method: "GET", path: "/cart", as: "cart", prepares: true },
  commit,
] as const) {
  const action = step.do === "json" ? step.method : step.do;
  test(`no fragment after a ${action} that ${"commits" in step ? "commits" : "prepares"}`, async ({
    onTestFinished,
  }) => {
    const h = await withWebSessions(shop, {});
    onTestFinished(h.close);
    const result = await h.run(
      shop.run({
        intent: { write: "Send the order" },
        steps:
          "commits" in step
            ? [preview, step, view]
            : [step, view, preview, commit],
      })
    );
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NotAllowed"
    );
    assert.match(result.failure.message, /fragment/u);
    assert.equal(h.tabs.count, 0);
  });
}

for (const turn of [1, 2]) {
  test(`a redirect to the site's undeclared login page on load ${turn} needs the person`, async ({
    onTestFinished,
  }) => {
    let loads = 0;
    const h = await withWebSessions(shop, {
      "/": () => {
        loads += 1;
        return loads === turn ? { redirect: "/login" } : "<h1>Old</h1>";
      },
      "/login": "<h1>Welcome</h1>",
    });
    onTestFinished(h.close);
    const result = await h.run(
      shop.run({ intent: "read", steps: [view, read] })
    );
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NeedsPerson",
      JSON.stringify(result)
    );
    assert.equal(result.failure.why, "signed_out");
    assert.equal(loads, turn);
  });
}

for (const [rewritten, allowed] of [
  ["home/dashboard-mode:list", true],
  ["orders/42?display=summary", true],
  ["settings/private", false],
  ["orders/a%2Fdelete", false],
  ["orders/%2e%2E", false],
  ["orders/a%5cdelete", false],
  ["orders/a%0A", false],
] as const) {
  test(`the app's rewrite to ${rewritten} is ${allowed ? "allowed" : "refused"}`, async ({
    onTestFinished,
  }) => {
    let loads = 0;
    const h = await withWebSessions(shop, {
      "/": () => {
        loads += 1;
        return loads === 1
          ? "<h1>Old</h1>"
          : { redirect: `/receipt#${rewritten}` };
      },
      "/receipt": "<h1>New</h1>",
    });
    onTestFinished(h.close);
    const result = await h.run(
      shop.run({ intent: "read", steps: [view, read] })
    );
    if (allowed) {
      assert.ok(result._tag === "Success", JSON.stringify(result));
      assert.deepEqual(result.success.results.page, { heading: "New" });
    } else {
      assert.ok(
        result._tag === "Failure" && result.failure._tag === "NotAllowed",
        JSON.stringify(result)
      );
      assert.ok(!JSON.stringify(result.failure).includes(rewritten));
    }
  });
}

for (const name of ["code", "ticket", "%63ode", "access_token"]) {
  test(`a query with ${name} is never repeated or reported`, async ({
    onTestFinished,
  }) => {
    const h = await withWebSessions(shop, {
      "/": { redirect: `/receipt?lang=en&${name}=one-use-only` },
      "/receipt": "<h1>Old</h1>",
    });
    onTestFinished(h.close);
    const result = await h.run(
      shop.run({ intent: "read", steps: [view, read] })
    );
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NotAllowed"
    );
    assert.doesNotMatch(
      JSON.stringify([result.failure, h.events]),
      /one-use-only|receipt/u
    );
    assert.deepEqual(
      h.seen.map(({ path }) => path),
      ["/", "/receipt"]
    );
  });
}

test("a page reached by POST opens its fragment by GET and keeps session storage", async () => {
  const visits: string[] = [];
  const browser = fakeBrowser({
    send: async (url, init) => {
      visits.push(`${init.method} ${url.pathname}`);
      const html =
        url.pathname === "/"
          ? '<form method="post" action="/receipt"><button>Submit</button></form>'
          : `<h1>${init.method === "POST" ? "Old" : "New"}</h1>`;
      return await Promise.resolve(new Response(html));
    },
  });
  const result = await Effect.runPromise(
    Effect.gen(function* visit() {
      const tab = yield* (yield* Browser).open({
        visible: false,
        ttlMs: 10_000,
      });
      yield* tab.go(`${origin}/`);
      yield* tab.setStorage("session", { language: "de" }, origin);
      const button = yield* tab.locate(target, false);
      assert.ok(Option.isSome(button));
      yield* tab.click(button.value);
      yield* openFragment(
        {
          tab,
          site: shop.site,
          account: "personal",
          visitor: false,
          take: Effect.void,
        },
        view.fragment
      );
      const page = yield* tab.read(undefined, read.fields);
      return { page, storage: yield* tab.storage("session", origin) };
    }).pipe(Effect.scoped, Effect.provide(browser.layer))
  );
  assert.deepEqual(result.storage, { language: "de" });
  assert.deepEqual(result.page, { heading: "New" });
  assert.deepEqual(visits, ["GET /", "POST /receipt", "GET /receipt"]);
});
