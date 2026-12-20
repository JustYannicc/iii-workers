import assert from "node:assert/strict";

import { Effect, Exit, Fiber, Layer, Schema } from "effect";
import { call, CallFailed, serve } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import { listSiteIcons, Service } from "../src/contracts.ts";
import { Declared, judge, NOTHING_DECLARED } from "../src/declared-entries.ts";
import { whyNot } from "../src/services.ts";
import { defaults } from "../src/settings.ts";
import { raster, resizeIcon } from "../src/site-icon-image.ts";
import {
  fetchRegisteredIcon,
  listSiteIconsLive,
  refreshOn,
  siteIconsChangedLive,
} from "../src/site-icon-store.ts";
import { vendorPage } from "../src/site-icons.ts";
import { makeWorld } from "./harness.ts";
import {
  ico,
  input,
  output,
  service,
  site,
  visit,
  web,
} from "./site-icon-fixtures.ts";

test("only the registered vendor page, setup origin or API origin can supply the icon", () => {
  const app = { app_from: { url: "https://apps.example.org/new" } };
  const connecting = {
    ...app,
    key_from: { url: "https://keys.example.org/keys" },
  };
  assert.equal(vendorPage(service)?.href, site.href);
  assert.equal(
    vendorPage({ ...service, connecting: app })?.href,
    "https://apps.example.org/"
  );
  assert.equal(
    vendorPage({ ...service, connecting })?.href,
    "https://keys.example.org/"
  );
  const vendor_site = "https://publisher.example.org/about";
  const description = Schema.decodeUnknownSync(Service)({
    ...service,
    connecting,
    vendor_site,
  });
  assert.equal(vendorPage(description)?.href, vendor_site);
  const tenant = {
    ...service,
    api: { base_url: "https://{site}.example.org" },
    site: { example: "customer", name: "Tenant", kind: "label" as const },
  };
  assert.equal(vendorPage(tenant), undefined);
  assert.equal(vendorPage({ ...tenant, vendor_site })?.href, vendor_site);
  assert.equal(
    vendorPage({ ...service, api: { base_url: "http://api.example.org" } }),
    undefined
  );
  const signedIn = new URL(site);
  signedIn.username = "reader";
  for (const bad of [
    "http://news.example.org",
    "https://127.1",
    // check-public: allow-next-line the trailing dot must not hide localhost
    "https://localhost.",
    // check-public: allow-next-line a fictional local name that must be refused
    "https://office.internal",
    signedIn.href,
    "https://{site}.example.org",
  ]) {
    const invalid = { ...service, vendor_site: bad };
    assert.equal(vendorPage(invalid), undefined);
    assert.ok(whyNot(invalid));
  }
});

test("raster signatures and lengths exclude markup, cut files and bitmap-only ICOs", () => {
  assert.deepEqual(raster(input), input);
  assert.equal(raster(input, true), null);
  assert.deepEqual(raster(ico(input)), input);
  const jpeg = Buffer.from(
    "ffd8ffe000104a46494600010100000100010000ffd9",
    "hex"
  );
  const webp = Buffer.from("524946460c000000574542505650384c00000000", "hex");
  for (const bytes of [jpeg, webp]) {
    assert.deepEqual(raster(bytes), bytes);
  }
  for (const bytes of [input, ico(input), jpeg, webp]) {
    assert.equal(raster(bytes.subarray(0, -1)), null);
  }
  for (const bytes of [
    Buffer.from("<svg/>"),
    Buffer.from("<html>"),
    Buffer.alloc(2),
    ico(Buffer.alloc(40)),
  ]) {
    assert.equal(raster(bytes), null);
  }
});

const page =
  '<link rel="shortcut icon" href="plain"><link rel="APPLE-TOUCH-ICON" href="apple"><link rel="manifest" href="/app/manifest.json">';
const manifest = '{"icons":[{"src":"brand.png"}]}';
test("manifest icons precede touch and regular icons, then favicon if the budget permits", async () => {
  const files = {
    "/": page,
    "/app/manifest.json": manifest,
    "/app/brand.png": "<svg/>",
    "/apple": "blocked",
  };
  assert.deepEqual(await visit(files), [
    "/",
    "/app/manifest.json",
    "/app/brand.png",
    "/apple",
    "/plain",
  ]);
  assert.deepEqual(await visit(files, 3), [
    "/",
    "/app/manifest.json",
    "/app/brand.png",
  ]);
  assert.deepEqual(await visit({ "/": page }), [
    "/",
    "/app/manifest.json",
    "/apple",
    "/plain",
    "/favicon.ico",
  ]);
});

test("redirects count and neither a redirect nor a page link can switch to HTTP or a local host", async () => {
  const files = {
    "/": { location: "/start/" },
    "/start/":
      '<link rel=icon href="http://news.example.org/plain"><link rel=icon href="https://127.1/private"><link rel=icon href="mark">',
    "/start/mark": { location: "http://news.example.org/other" },
  };
  assert.deepEqual(await visit(files), [
    "/",
    "/start/",
    "/start/mark",
    "/favicon.ico",
  ]);
  assert.deepEqual(await visit(files, 2), ["/", "/start/"]);
});

const fresh = () =>
  fetchRegisteredIcon(service).pipe(Effect.flatMap(Fiber.join));
const read = call(listSiteIcons, {});

// image-resize 0.3.3 returns dimensions in the answer and sends the PNG to output_channel.
test("missing or failing resize stores nothing new, and the page sees only uncovered services", async () => {
  const visited: string[] = [];
  const fetch = web({ "/": "<html>", "/favicon.ico": ico(input) }, visited);
  const sent: Buffer[] = [];
  let mode: "missing" | "running" | "failed" = "missing";
  const world = makeWorld(
    { caller: { worker: "browser:console" } },
    (request, proceed) => {
      if (request.functionId !== resizeIcon.id) {
        return fetch(request, proceed);
      }
      if (mode === "missing") {
        return proceed;
      }
      if (mode === "failed") {
        return Effect.fail(
          new CallFailed({
            code: "invocation_failed",
            functionId: resizeIcon.id,
            message: "invalid image",
          })
        );
      }
      const { input_channel, output_channel, metadata } =
        Schema.decodeUnknownSync(resizeIcon.input)(request.payload);
      return Effect.promise(async () => {
        assert.deepEqual(metadata, {
          max_bytes: 32_768,
          output_format: "png",
          strategy: "scale-to-fit",
          target_height: 64,
          target_width: 64,
        });
        sent.push(await input_channel.bytes());
        await output_channel.write(Buffer.from(output, "base64"));
        await output_channel.close();
        return {
          format: "png",
          width: 1,
          height: 1,
          source_width: 1,
          source_height: 1,
          strategy: "scale-to-fit",
        };
      });
    }
  );
  const layer = serve(listSiteIconsLive, siteIconsChangedLive).pipe(
    Layer.provideMerge(world.layer)
  );
  await Effect.runPromise(
    Effect.gen(function* proof() {
      yield* services.set(service.id, service);
      yield* fresh();
      assert.deepEqual(yield* read, { icons: [] });
      mode = "running";
      yield* fresh();
      assert.deepEqual(sent, [input]);
      const expected = { icons: [{ service: service.id, png_base64: output }] };
      assert.deepEqual(yield* read, expected);
      mode = "failed";
      yield* fresh();
      assert.deepEqual(yield* read, expected);
      const declared = {
        ...NOTHING_DECLARED,
        file: "read" as const,
        entries: judge([
          { description: service, owner: "bulletin", logo: "cloudflare" },
        ]),
        outcomes: new Map([[0, {}]]),
      };
      assert.deepEqual(
        yield* listSiteIconsLive
          .handler({})
          .pipe(Effect.provideService(Declared, declared)),
        { icons: [] }
      );
      yield* services.set(service.id, {
        ...service,
        vendor_site: "https://other.example.org",
      });
      assert.deepEqual(yield* read, { icons: [] });
      yield* services.set("gmail", { ...service, id: "gmail" });
      yield* fetchRegisteredIcon({ ...service, id: "gmail" }).pipe(
        Effect.flatMap(Fiber.join)
      );
      assert.equal(visited.length, 6);
    }).pipe(Effect.provide(layer))
  );
});

test.each(["other", "harness"])("the icon list refuses %s", async (worker) => {
  const layer = serve(listSiteIconsLive).pipe(
    Layer.provideMerge(makeWorld({ caller: { worker } }).layer)
  );
  const exit = await Effect.runPromiseExit(read.pipe(Effect.provide(layer)));
  assert.ok(Exit.isFailure(exit));
  const [reason] = exit.cause.reasons;
  assert.ok(reason?._tag === "Fail" && reason.error.code === "denied");
});

test("a truncated page, manifest or image is never used", async () => {
  assert.deepEqual(
    await visit({ "/": page, "/favicon.ico": ico(input) }, 5, 32),
    ["/", "/favicon.ico"]
  );
  const links = '<link rel=manifest href="/file"><link rel=icon href="/mark">';
  assert.deepEqual(
    await visit(
      { "/": links, "/file": manifest.padEnd(128), "/mark": input },
      5,
      64
    ),
    ["/", "/file", "/mark", "/favicon.ico"]
  );
});

const scheduledRequests = async (days: number) => {
  const visited: string[] = [];
  const world = makeWorld({ site_icon_every_days: days }, web({}, visited));
  await Effect.runPromise(
    Effect.gen(function* scheduled() {
      yield* services.set(service.id, service);
      yield* refreshOn(new Date("2026-12-19T03:17:00Z"));
      yield* refreshOn(new Date("2026-12-20T03:17:00Z"));
    }).pipe(Effect.provide(world.layer))
  );
  return visited.length;
};

test("a daily cron tick refreshes on Sundays by default, or every day when configured", async () => {
  assert.equal(await scheduledRequests(defaults.site_icon_every_days), 2);
  assert.equal(await scheduledRequests(1), 4);
});
