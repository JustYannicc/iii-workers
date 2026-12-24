import assert from "node:assert/strict";

import { Effect, Fiber, Option } from "effect";
import { CallFailed } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import { resizeIcon } from "../src/site-icon-image.ts";
import { icons } from "../src/site-icon-records.ts";
import { fetchRegisteredIcon } from "../src/site-icon-store.ts";
import { vendorPage } from "../src/site-icons.ts";
import { makeWorld } from "./harness.ts";
import {
  input,
  output,
  resized,
  service,
  site,
  visit,
  web,
  webObserver,
} from "./site-icon-fixtures.ts";

const fresh = () =>
  fetchRegisteredIcon(service).pipe(Effect.flatMap(Fiber.join));

const failure = (functionId: string) =>
  Effect.fail(
    new CallFailed({
      code: "invocation_failed",
      functionId,
      message: "worker refused",
    })
  );

test("web must have one active configuration observer and expressly refuse loopback on every hop", async () => {
  const visited: string[] = [];
  const fetch = web(
    { "/": '<link rel=icon href="/icon">', "/icon": input },
    visited
  );
  let policy = "restricted";
  const world = makeWorld({}, (request, proceed) => {
    const { functionId } = request;
    if (functionId === "engine::observers::list" && policy === "ambiguous") {
      return Effect.succeed({ observers: [webObserver, webObserver] });
    }
    if (functionId === "configuration::get") {
      if (policy === "unreadable") {
        return failure(functionId);
      }
      if (policy === "private") {
        return Effect.succeed({
          id: "configured-web",
          value: { allow_loopback: false, allow_private_networks: true },
        });
      }
      if (policy === "absent") {
        return Effect.succeed({ id: "configured-web", value: {} });
      }
      if (
        policy === "permissive" ||
        (policy === "changed" && visited.length > 2)
      ) {
        return Effect.succeed({
          id: "configured-web",
          value: { allow_loopback: true },
        });
      }
    }
    if (functionId === resizeIcon.id) {
      return resized(request);
    }
    return fetch(request, proceed);
  });
  await Effect.runPromise(
    Effect.gen(function* proof() {
      yield* services.set(service.id, service);
      yield* fresh();
      const before = yield* icons.get(service.id);
      assert.ok(Option.isSome(before));
      assert.equal(before.value.png_base64, output);
      assert.equal(visited.length, 2);
      for (const mode of [
        "permissive",
        "unreadable",
        "absent",
        "ambiguous",
        "private",
      ]) {
        policy = mode;
        yield* fresh();
        assert.equal(visited.length, 2);
        assert.deepEqual(yield* icons.get(service.id), before);
      }
      policy = "changed";
      yield* fresh();
      assert.equal(visited.length, 3);
      assert.deepEqual(yield* icons.get(service.id), before);
    }).pipe(Effect.provide(world.layer))
  );
});

test.each([
  { extra: { page_reader: "reader" }, allowed: true },
  { extra: { page_reader: null }, allowed: true },
  { extra: { page_reader: true }, allowed: false },
  {
    extra: { page_reader: "reader", page_reader_allow_query: true },
    allowed: true,
  },
  { extra: { page_reader_allow_query: false }, allowed: true },
  { extra: { page_reader_allow_query: "true" }, allowed: false },
  { extra: { page_reader: "reader", unknown_switch: false }, allowed: false },
])(
  "web configuration $extra permits a public-only request: $allowed",
  async ({ extra, allowed }) => {
    const visited: string[] = [];
    const fetch = web({}, visited);
    const world = makeWorld({ site_icon_requests: 1 }, (request, proceed) => {
      if (request.functionId === "configuration::get") {
        return Effect.succeed({
          id: "configured-web",
          value: { allow_loopback: false, ...extra },
        });
      }
      return fetch(request, proceed);
    });
    await Effect.runPromise(
      services
        .set(service.id, service)
        .pipe(Effect.andThen(fresh()), Effect.provide(world.layer))
    );
    assert.deepEqual(visited, allowed ? [site.href] : []);
  }
);

test("all links and redirects require a public name on HTTPS port 443 without credentials", async () => {
  const user = new URL(site);
  user.username = "reader";
  const refused = [
    "https://news.example.org:444/",
    // check-public: allow-next-line a public IP literal must also be refused
    "https://1.1.1.1/",
    // check-public: allow-next-line a public IPv6 literal must also be refused
    "https://[2606:4700:4700::1111]/",
    // check-public: allow-next-line a subdomain of localhost must be refused
    "https://test.localhost/",
    "https://localhost/",
    "http://news.example.org/",
    user.href,
  ];
  for (const vendor_site of refused) {
    assert.equal(vendorPage({ ...service, vendor_site }), undefined);
  }
  assert.equal(
    vendorPage({ ...service, vendor_site: "https://news.example.org:443/" })
      ?.href,
    site.href
  );
  const links = refused.map((url) => `<link rel=icon href="${url}">`).join("");
  const manifest = JSON.stringify({ icons: refused.map((src) => ({ src })) });
  assert.deepEqual(
    await visit({
      "/": `${links}<link rel=manifest href="/manifest"><link rel=icon href="/other">`,
      "/manifest": manifest,
      "/other": { location: user.href },
    }),
    ["/", "/manifest", "/other", "/favicon.ico"]
  );
});

test.each(["refused", "bad output"])(
  "a touch icon with %s from resize leaves the regular PNG its turn",
  async (mode) => {
    const visited: string[] = [];
    const fetch = web(
      {
        "/": '<link rel=apple-touch-icon href="/touch"><link rel=icon href="/plain">',
        "/touch": input,
        "/plain": input,
      },
      visited
    );
    let count = 0;
    const world = makeWorld({}, (request, proceed) => {
      if (request.functionId !== resizeIcon.id) {
        return fetch(request, proceed);
      }
      count += 1;
      if (count === 1) {
        return mode === "refused"
          ? failure(request.functionId)
          : resized(request, "YWJj");
      }
      return resized(request);
    });
    await Effect.runPromise(
      Effect.gen(function* proof() {
        yield* services.set(service.id, service);
        yield* fresh();
        assert.deepEqual(
          visited.map((url) => new URL(url).pathname),
          ["/", "/touch", "/plain"]
        );
        const saved = yield* icons.get(service.id);
        assert.ok(Option.isSome(saved));
        assert.equal(saved.value.png_base64, output);
      }).pipe(Effect.provide(world.layer))
    );
  }
);

// iii 0.28.0 omits worker_name for an unnamed observer (engine/src/observer/builtins.rs).
test("an unrelated unnamed observer does not hide web's active entry", async () => {
  const visited: string[] = [];
  const fetch = web({}, visited);
  const world = makeWorld({ site_icon_requests: 1 }, (request, proceed) => {
    if (request.functionId === "engine::observers::list") {
      return Effect.succeed({
        observers: [
          {
            filters: null,
            state: "active",
            target: { function_id: "other::changed" },
            worker: { worker_id: "anonymous" },
          },
          webObserver,
        ],
      });
    }
    return fetch(request, proceed);
  });
  await Effect.runPromise(
    services
      .set(service.id, service)
      .pipe(Effect.andThen(fresh()), Effect.provide(world.layer))
  );
  assert.deepEqual(visited, [site.href]);
});
