import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { Browser } from "../src/browser.ts";
import { CONTRACT, register } from "../src/contracts.ts";
import { noteAccount } from "../src/registry.ts";
import { capture, restore } from "../src/session.ts";
import { defineSite } from "../src/site.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";

const home = "https://app.example.com";
const api = "https://api.example.com";
const site = {
  apis: [{ origin: api }],
  contract: 3,
  endpoints: [],
  id: "stand-in",
  name: "App",
  origins: [home],
  pages: [],
  signed_in: { endpoint: "/member" },
};

const withPage = (cookie_path: string, contract = CONTRACT) => ({
  ...site,
  apis: [{ cookie_path, origin: api }],
  contract,
});

test("a site can add a cookie page on an existing API host while accounts exist", async () => {
  const h = harness();
  const result = await h.run(
    Effect.gen(function* registerAgain() {
      yield* call(register, site);
      yield* noteAccount(site.id, "personal", true);
      return yield* call(register, withPage("/api/config"));
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.contract, CONTRACT);
});

for (const path of [
  "config",
  "//other.example.com/",
  "/\\other.example.com/",
  "/../config",
  "/%2fconfig",
  "/config?value=1",
  "/config#part",
  "/api/*",
]) {
  test(`registration refuses cookie path ${path}`, async () => {
    const result = await harness().run(call(register, withPage(path)));
    assert.ok(result._tag === "Failure");
  });
}

test("a login_field without a cookie page to read it from is refused", async () => {
  const result = await harness().run(
    call(register, {
      ...site,
      apis: [{ login_field: "hasSession", origin: api }],
      contract: CONTRACT,
    })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NotAllowed");
});

test("a cookie page requires contract 4", async () => {
  const result = await harness().run(
    call(register, withPage("/api/config", 3))
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NotAllowed");
});

test("a redirect between storage reads discards the entire snapshot", async () => {
  const browser = fakeBrowser({
    beforeStorage: (area, url) =>
      area === "session" && url.origin === home ? `${api}/moved` : undefined,
    send: async (url) =>
      await Promise.resolve(
        new Response(
          url.origin === home
            ? '<script>localStorage.setItem("new", "home")</script>'
            : '<script>sessionStorage.setItem("other", "private")</script>'
        )
      ),
  });
  const original = {
    cookies: [],
    saved_at: "",
    session_storage: { [home]: { old: "tab" } },
    storage: { [home]: { old: "local" } },
  };
  const result = await harness({ browser }).run(
    Effect.scoped(
      Effect.gen(function* snapshot() {
        const tab = yield* (yield* Browser).open({
          ttlMs: 10_000,
          visible: false,
        });
        yield* tab.go(`${home}/`);
        return yield* capture(tab, original, site);
      })
    )
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.storage, original.storage);
  assert.deepEqual(result.success.session_storage, original.session_storage);
});

test("a former page now listed only as an API gets no stored values", async () => {
  const visits: string[] = [];
  const browser = fakeBrowser({
    send: async (url) => {
      visits.push(url.href);
      return await Promise.resolve(new Response("Page"));
    },
  });
  const result = await harness({ browser }).run(
    Effect.scoped(
      Effect.gen(function* restoring() {
        const tab = yield* (yield* Browser).open({
          ttlMs: 10_000,
          visible: false,
        });
        yield* restore(
          tab,
          {
            cookies: [],
            saved_at: "",
            storage: { [api]: { old: "private" } },
          },
          Effect.void,
          site
        );
      })
    )
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(visits, []);
});

test("web-sessions still accepts descriptions from contracts 1 and 2", async () => {
  const result = await harness().run(
    Effect.gen(function* olderWorkers() {
      yield* call(register, { ...site, contract: 1 });
      yield* call(register, { ...site, contract: 2, require_egress: "home" });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

for (const [field, version, description] of [
  ["no extra fields", 3, site],
  ["require_egress", 3, { ...site, require_egress: "home" }],
  [
    "sign_in_at",
    3,
    { ...site, origins: [home, api], sign_in_at: { [home]: api } },
  ],
  ["cookie_path", 4, withPage("/api/config")],
  [
    "signed_out",
    4,
    { ...site, signed_in: { endpoint: "/member", signed_out: "button" } },
  ],
] as const) {
  test(`the kit registers ${field} with contract ${version}`, async () => {
    const versions: (number | undefined)[] = [];
    const receiver = serve(
      implement(register, (input) => {
        versions.push(input.contract);
        return Effect.succeed({ contract: CONTRACT, site: input.id });
      })
    );
    const kit = defineSite(description);
    await Effect.runPromise(
      waitFor("the site's registration", () => versions.length > 0).pipe(
        Effect.provide(
          Layer.merge(kit.registered, receiver).pipe(
            Layer.provideMerge(testLayer())
          )
        ),
        Effect.scoped
      )
    );
    assert.deepEqual(versions, [version]);
  });
}

test("a secondary page that redirects to the app saves the app's new cookie and storage", async () => {
  const browser = fakeBrowser({
    send: async (url) =>
      await Promise.resolve(
        url.origin === api
          ? Response.redirect(`${home}/returned`)
          : new Response(
              `<script>localStorage.setItem("page", "${url.pathname}")</script>`,
              { headers: { "set-cookie": `page=${url.pathname}; Path=/` } }
            )
      ),
  });
  const result = await harness({ browser }).run(
    Effect.scoped(
      Effect.gen(function* snapshot() {
        const tab = yield* (yield* Browser).open({
          ttlMs: 10_000,
          visible: false,
        });
        yield* tab.go(`${home}/`);
        return yield* capture(
          tab,
          { cookies: [], saved_at: "", storage: {} },
          { ...site, origins: [home, api] },
          "check"
        );
      })
    )
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.storage, { [home]: { page: "/returned" } });
  assert.equal(result.success.cookies[0]?.value, "/returned");
});
