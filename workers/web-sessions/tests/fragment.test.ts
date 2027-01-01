import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { register, registrationContract, run, Step } from "../src/contracts.ts";
import { defineSite } from "../src/site.ts";
import { withWebSessions } from "../src/testing.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";

const origin = "https://shop.example.com";
const description = {
  endpoints: [],
  id: "stand-in",
  name: "Shop",
  origins: [origin],
  pages: ["/", "/*/app"],
  sign_in: {
    password: "#password",
    path: "/login",
    username: "#name",
    submit: "button",
  },
  signed_in: { css: ".member", path: "/" },
};
const shop = defineSite({
  ...description,
  fragments: ["home/dashboard", "orders/*", "reports/**"],
});
const view = { do: "fragment", fragment: "home/dashboard" } as const;
const fields = { heading: { css: "h1" } };
const read = { as: "page", do: "read", fields } as const;
const landing = "/private-shop/app?language=de";

test("a fragment first opens home and opens the redirected page by GET with its query intact", async ({
  onTestFinished,
}) => {
  const views: string[] = [];
  let loads = 0;
  const h = await withWebSessions(
    shop,
    {
      "/": { redirect: landing },
      "/private-shop/app": () => {
        loads += 1;
        return loads === 1 ? "<h1>Old</h1>" : "<h1>New</h1>";
      },
    },
    {
      beforeProbe: async (url): Promise<undefined> => {
        views.push(url.hash);
        await Promise.resolve(undefined);
      },
    }
  );
  onTestFinished(h.close);
  const result = await h.run(shop.run({ intent: "read", steps: [view, read] }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.results.page, { heading: "New" });
  assert.deepEqual(
    h.seen.map(({ path, query }) => [path, query]),
    [
      ["/", {}],
      ["/private-shop/app", { language: "de" }],
      ["/private-shop/app", { language: "de" }],
    ]
  );
  assert.ok(views.includes("#home/dashboard"));
  assert.equal(h.tabs.open, 0);
});

for (const fragment of [
  "orders/42",
  "reports/team/day",
  "reports/summary?year=1",
]) {
  test(`a read can open ${fragment} after go`, async ({ onTestFinished }) => {
    const h = await withWebSessions(shop, { "/": "<h1>Welcome</h1>" });
    onTestFinished(h.close);
    const result = await h.run(
      shop.run({
        intent: "read",
        steps: [{ do: "go", path: "/" }, { do: "fragment", fragment }, read],
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(h.seen.length, 2);
  });
}

test("only sites declaring fragments require contract 7", async () => {
  assert.equal(registrationContract(description), 3);
  assert.equal(registrationContract(shop.site), 7);
  const old = await harness().run(
    call(register, { ...shop.site, contract: 6 })
  );
  assert.ok(old._tag === "Failure" && old.failure._tag === "NotAllowed");
});

test("a site without fragments refuses one before opening a tab", async ({
  onTestFinished,
}) => {
  const site = defineSite(description);
  const h = await withWebSessions(site, {});
  onTestFinished(h.close);
  const result = await h.run(site.run({ intent: "read", steps: [view] }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotAllowed");
  assert.equal(h.tabs.count, 0);
});

for (const [what, fragment] of [
  ["undeclared", "orders/one/two"],
  ["empty", ""],
  ["slash", "orders/a%2Fdelete"],
  ["backslash", "orders/a\\delete"],
  ["encoded backslash", "orders/a%5Cdelete"],
  ["single dot", "orders/."],
  ["double dot", "orders/.."],
  ["encoded dots", "orders/%2E%2E"],
  ["leading hash", "#home/dashboard"],
  ["embedded hash", "orders/a#b"],
  ["line break", "orders/a\nb"],
  ["encoded", "orders/a%0Ab"],
  ["twice encoded", "orders/a%250Ab"],
  ["query control", "reports/day?q=%0A"],
  ["too long", `reports/${"x".repeat(2041)}`],
] as const) {
  test(`a ${what} fragment stops the whole run before the first go`, async ({
    onTestFinished,
  }) => {
    const h = await withWebSessions(shop, {});
    onTestFinished(h.close);
    const result = await h.run(
      shop.run({
        intent: "read",
        steps: [
          { do: "go", path: "/" },
          { do: "fragment", fragment },
        ],
      })
    );
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NotAllowed"
    );
    assert.equal(h.tabs.count, 0);
  });
}

test("a fragment cannot carry either write mark", () => {
  assert.equal(Schema.is(Step)({ ...view, commits: true }), false);
  assert.equal(Schema.is(Step)({ ...view, prepares: true }), false);
});

const preview = { as: "items", do: "preview", fields } as const;
const recipient = { ...preview, as: "delivery", recipient: "heading" };
const commit = {
  commits: true,
  do: "click",
  target: { text: "Send" },
} as const;
for (const [what, steps] of [
  ["a preview without terms", [preview, view, commit]],
  ["a preview before the last", [preview, view, recipient, commit]],
  ["the preview with terms", [recipient, view, commit]],
] as const) {
  test(`a fragment after ${what} cannot change the page before the commit`, async ({
    onTestFinished,
  }) => {
    const h = await withWebSessions(shop, {});
    onTestFinished(h.close);
    const result = await h.run(
      shop.run({ intent: { write: "Send the order" }, steps })
    );
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NotAllowed"
    );
    assert.match(result.failure.message, /fragment/u);
    assert.equal(h.tabs.count, 0);
  });
}

for (const [when, redirect] of [
  ["before", "/private-shop/other"],
  ["after", "/private-shop/other"],
  ["after", "https://away.example.com/private-shop/app"],
] as const) {
  test(`an undeclared address ${when} the fragment is refused without quoting it (${redirect})`, async () => {
    const visits: string[] = [];
    const browser = fakeBrowser({
      send: async (url) => {
        visits.push(url.href);
        return await Promise.resolve(
          visits.length === (when === "before" ? 1 : 2)
            ? new Response(null, {
                status: 302,
                headers: { location: redirect },
              })
            : new Response("<h1>Private</h1>")
        );
      },
    });
    const result = await harness({ browser }).run(
      Effect.gen(function* check() {
        yield* call(register, {
          ...shop.site,
          contract: registrationContract(shop.site),
        });
        return yield* call(run, {
          site: shop.site.id,
          guest: true,
          intent: "read",
          steps: [view, read],
        });
      })
    );
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NotAllowed",
      JSON.stringify(result)
    );
    assert.doesNotMatch(
      JSON.stringify(result.failure),
      /private-shop|away\.example/u
    );
    assert.equal(visits.length, when === "before" ? 2 : 3);
  });
}

for (const [why, html] of [
  ["signed_out", '<input id="password">'],
  ["captcha", '<div class="h-captcha"></div>'],
] as const) {
  test(`a fresh page showing ${why} needs its person before a read`, async ({
    onTestFinished,
  }) => {
    let first = true;
    const h = await withWebSessions(shop, {
      "/": () => {
        if (first) {
          first = false;
          return "<h1>Old</h1>";
        }
        return html;
      },
    });
    onTestFinished(h.close);
    const result = await h.run(
      shop.run({ intent: "read", steps: [view, read] })
    );
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NeedsPerson",
      JSON.stringify(result)
    );
    assert.equal(result.failure.why, why);
  });
}

test("a browser error quoting the private address is withheld", async ({
  onTestFinished,
}) => {
  const h = await withWebSessions(
    shop,
    {
      "/": { redirect: landing },
      "/private-shop/app": "<h1>Old</h1>",
    },
    {
      beforeProbe: async (url): Promise<undefined> => {
        if (url.search !== "") {
          throw new Error(`lost the document at ${url.href}`);
        }
        await Promise.resolve(undefined);
      },
    }
  );
  onTestFinished(h.close);
  const result = await h.run(shop.run({ intent: "read", steps: [view, read] }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "SiteUnavailable",
    JSON.stringify(result)
  );
  assert.doesNotMatch(
    JSON.stringify(result.failure),
    /private-shop|language=de|dashboard/u
  );
});

test("a fragment pattern can put ** only at the end", async () => {
  const result = await harness().run(
    call(register, {
      ...shop.site,
      contract: registrationContract(shop.site),
      fragments: ["reports/**/team"],
    })
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotAllowed");
  assert.match(result.failure.message, /last segment/u);
});
