import assert from "node:assert/strict";

import { Effect, Option, Predicate } from "effect";
import { CallFailed, EvlogLogger } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import { resizeIcon } from "../src/site-icon-image.ts";
import { icons } from "../src/site-icon-records.ts";
import { refreshOn } from "../src/site-icon-store.ts";
import { fetchIconPart } from "../src/site-icons.ts";
import { makeWorld } from "./harness.ts";
import {
  input,
  notPublic,
  output,
  resized,
  service,
  site,
  web,
  webInfo,
} from "./site-icon-fixtures.ts";

const sunday = new Date("2026-12-20T03:17:00Z");

test("every refresh checks the current web schema before sending a URL and keeps the last good PNG", async () => {
  const visited: string[] = [];
  const fetch = web(
    { "/": '<link rel=icon href="/icon">', "/icon": input },
    visited
  );
  let mode = "supported";
  let checks = 0;
  const world = makeWorld({}, (request, proceed) => {
    const { functionId } = request;
    if (functionId === "engine::functions::info") {
      checks += 1;
      if (mode === "failed") {
        return Effect.fail(
          new CallFailed({
            code: "invocation_failed",
            functionId,
            message: "unavailable",
          })
        );
      }
      if (mode === "other") {
        return Effect.succeed({ ...webInfo, function_id: "other::fetch" });
      }
      if (mode === "stock" || mode === "wrong type") {
        return Effect.succeed({
          function_id: "web::fetch",
          request_schema: {
            properties:
              mode === "stock"
                ? { follow_redirects: { type: ["boolean", "null"] } }
                : { public_only: { type: "string" } },
          },
        });
      }
    }
    if (functionId === resizeIcon.id) {
      return resized(request);
    }
    return fetch(request, proceed);
  });
  await Effect.runPromise(
    Effect.gen(function* verify() {
      yield* services.set(service.id, service);
      yield* refreshOn(sunday);
      const before = yield* icons.get(service.id);
      assert.equal(Option.getOrThrow(before).png_base64, output);
      assert.deepEqual(visited, [site.href, new URL("/icon", site).href]);
      for (const unsupported of ["stock", "wrong type", "other", "failed"]) {
        mode = unsupported;
        yield* refreshOn(sunday);
        assert.equal(visited.length, 2);
        assert.deepEqual(yield* icons.get(service.id), before);
        const event = (yield* EvlogLogger).getContext();
        assert.match(
          JSON.stringify(event.site_icons),
          mode === "failed"
            ? /web_schema_unreadable/u
            : /public_only_unsupported/u
        );
      }
      assert.equal(checks, 5);
    }).pipe(Effect.provide(world.layer))
  );
});

test.each([
  { hop: 0, response: "missing" },
  { hop: 1, response: "missing" },
  { hop: 2, response: "false" },
  { hop: 2, response: "not_public" },
])(
  "web response ($response) at request $hop stops all candidates",
  async ({ hop, response }) => {
    const visited: string[] = [];
    const fetch = web(
      {
        "/": { location: "/page" },
        "/page": '<link rel=icon href="/icon"><link rel=icon href="/another">',
        "/icon": input,
        "/another": input,
      },
      visited
    );
    let resizes = 0;
    const messages: string[] = [];
    const world = makeWorld(
      {
        onLog: (_, message) => {
          messages.push(message);
        },
      },
      (request, proceed) => {
        if (request.functionId === resizeIcon.id) {
          resizes += 1;
          return resized(request);
        }
        const answer = fetch(request, proceed);
        if (
          request.functionId !== fetchIconPart.id ||
          visited.length !== hop + 1
        ) {
          return answer;
        }
        return answer.pipe(
          Effect.map((value) => {
            if (response === "not_public") {
              // Even an unexpected message containing an address must stay out of the log.
              return {
                ...notPublic,
                message: `${notPublic.message} ${site.hostname}`,
              };
            }
            assert.ok(Predicate.isObject(value));
            const { public_only: _ack, ...rest } = value;
            return response === "missing"
              ? rest
              : { ...rest, public_only: false };
          })
        );
      }
    );
    await Effect.runPromise(
      Effect.gen(function* verify() {
        yield* services.set(service.id, service);
        yield* refreshOn(sunday);
        assert.equal(visited.length, hop + 1);
        assert.equal(resizes, 0);
        assert.ok(Option.isNone(yield* icons.get(service.id)));
        const event = (yield* EvlogLogger).getContext();
        assert.deepEqual(event.site_icons, [
          {
            service: service.id,
            requests: hop + 1,
            saved: false,
            ...(response === "not_public"
              ? { skipped: "not_public", hop: 0 }
              : { skipped: "public_only_unconfirmed" }),
          },
        ]);
        assert.ok(!JSON.stringify([event, messages]).includes(site.hostname));
      }).pipe(Effect.provide(world.layer))
    );
  }
);

test("scheduled refreshes keep a refusal separate from the next service's saved icon", async () => {
  const visited: string[] = [];
  const fetch = web(
    { "/": '<link rel=icon href="/icon">', "/icon": input },
    visited
  );
  const world = makeWorld({}, (request, proceed) => {
    if (request.functionId === resizeIcon.id) {
      return resized(request);
    }
    const answer = fetch(request, proceed);
    return request.functionId === fetchIconPart.id && visited.length === 1
      ? Effect.succeed(notPublic)
      : answer;
  });
  await Effect.runPromise(
    Effect.gen(function* sweep() {
      yield* services.set(service.id, service);
      const second = {
        ...service,
        id: "daily",
        vendor_site: "https://daily.example.org/",
      };
      yield* services.set(second.id, second);
      yield* refreshOn(sunday);
      assert.ok(Option.isNone(yield* icons.get(service.id)));
      assert.equal(
        Option.getOrThrow(yield* icons.get(second.id)).png_base64,
        output
      );
      const event = (yield* EvlogLogger).getContext();
      assert.equal(event.site_icon, undefined);
      assert.deepEqual(event.site_icons, [
        {
          service: service.id,
          requests: 1,
          saved: false,
          skipped: "not_public",
          hop: 0,
        },
        {
          service: second.id,
          requests: 2,
          saved: true,
          input_bytes: input.length,
          png_bytes: Buffer.byteLength(output, "base64"),
          width: 1,
          height: 1,
        },
      ]);
    }).pipe(Effect.provide(world.layer))
  );
});
