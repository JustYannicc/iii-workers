import assert from "node:assert/strict";

import { Deferred, Effect, Fiber, Option } from "effect";
import { call, CallFailed, CurrentInvocation } from "iii-effect";
import { stateGet, stateSet, stateTake } from "iii-effect/state";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { deliveries } from "../src/delivery-records.ts";
import { removeServiceLive } from "../src/service-owners.ts";
import { registerServiceLive } from "../src/services.ts";
import { resizeIcon } from "../src/site-icon-image.ts";
import { icons, registrations } from "../src/site-icon-records.ts";
import {
  fetchRegisteredIcon,
  listSiteIconsLive,
  refreshOn,
} from "../src/site-icon-store.ts";
import { fetchIconPart } from "../src/site-icons.ts";
import { stepServices } from "../src/steps-records.ts";
import { replaceMembers } from "../src/suite-replaced.ts";
import { inScope, makeWorld } from "./harness.ts";
import type { Intercept } from "./harness.ts";
import { input, resized, service, site, web } from "./site-icon-fixtures.ts";

const by = (worker: string, functionId: string) =>
  Effect.provideService(CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker },
    functionId,
    invocationId: "test",
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  });
const register = (description: Service) =>
  registerServiceLive
    .handler(description)
    .pipe(by(description.id, "connect::services::register"));

const respond = (visited: string[]): Intercept => {
  const fetch = web(
    { "/": '<link rel=icon href="/icon">', "/icon": input },
    visited
  );
  return (request, proceed) =>
    request.functionId === resizeIcon.id
      ? resized(request)
      : fetch(request, proceed);
};

const iconKey = inScope("connect.site-icons");

test("a row signed in by its worker's steps gets the icon of the page service-logos names, asked for once", async () => {
  const visited: string[] = [];
  const saved = Effect.runSync(Deferred.make<true>());
  const next = respond(visited);
  const world = makeWorld({}, (request, proceed) =>
    request.functionId === stateSet.id && iconKey(request.payload)
      ? proceed.pipe(Effect.tap(() => Deferred.succeed(saved, true)))
      : next(request, proceed)
  );
  await Effect.runPromise(
    Effect.gen(function* rows() {
      yield* stepServices.set("kernel-steps", {
        id: "kernel-steps",
        kept: "on_machine",
        name: "Kernel",
        worker: "kernel",
      });
      const list = listSiteIconsLive.handler({});
      assert.deepEqual(yield* list, { icons: [] });
      yield* Deferred.await(saved);
      const { icons: found } = yield* list;
      assert.deepEqual(
        found.map(({ service: id }) => id),
        ["kernel-steps"]
      );
      assert.deepEqual(visited, [
        "https://www.kernel.sh/",
        "https://www.kernel.sh/icon",
      ]);
      // Once a service takes the id, the earlier icon is not its own.
      yield* services.set("kernel-steps", { ...service, id: "kernel-steps" });
      assert.deepEqual(yield* list, { icons: [] });
    }).pipe(Effect.provide(world.layer))
  );
});

const gate = () => Effect.runSync(Deferred.make<true>());

test.each(["remove", "replace"])(
  "%s survives an icon delete failure and never reuses the orphan for the same page",
  async (mode) => {
    const messages: string[] = [];
    const next = respond([]);
    const blocked = gate();
    const release = gate();
    const saved = gate();
    let removed = false;
    const world = makeWorld(
      {
        onLog: (_level, message) => {
          messages.push(message);
        },
      },
      (request, proceed) => {
        const { functionId, payload } = request;
        if (functionId === stateTake.id && iconKey(payload)) {
          return Effect.fail(
            new CallFailed({
              code: "invocation_failed",
              functionId,
              message: "delete failed",
            })
          );
        }
        if (removed && functionId === fetchIconPart.id) {
          return Deferred.succeed(blocked, true).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(next(request, proceed))
          );
        }
        if (removed && functionId === stateSet.id && iconKey(payload)) {
          return proceed.pipe(Effect.tap(() => Deferred.succeed(saved, true)));
        }
        return next(request, proceed);
      }
    );
    await Effect.runPromise(
      Effect.gen(function* orphan() {
        yield* services.set(service.id, service);
        yield* fetchRegisteredIcon(service).pipe(Effect.flatMap(Fiber.join));
        const old = Option.getOrThrow(yield* icons.get(service.id));
        assert.equal((yield* listSiteIconsLive.handler({})).icons.length, 1);
        yield* deliveries.set(service.id, {
          account: "main",
          bindings: [],
          confirmed_at: "2026-01-01T00:00:00Z",
          key: service.id,
          secret: "EXAMPLE_KEY",
          service: service.id,
          suite: service.id,
          worker: "example",
          written: "example",
        });
        if (mode === "remove") {
          yield* removeServiceLive
            .handler({ service: service.id })
            .pipe(by("browser:console", "connect::services::remove"));
        } else {
          assert.deepEqual(yield* replaceMembers(yield* services.list), [
            service.id,
          ]);
        }
        assert.ok(Option.isNone(yield* services.get(service.id)));
        assert.ok(Option.isNone(yield* deliveries.get(service.id)));
        assert.deepEqual(yield* icons.get(service.id), Option.some(old));
        assert.match(messages.join(" "), /Could not clear the site icon/u);
        removed = true;
        yield* register(service);
        yield* Deferred.await(blocked);
        const current = Option.getOrThrow(yield* registrations.get(service.id));
        assert.notEqual(current.icon_registration, old.registration);
        assert.deepEqual(yield* listSiteIconsLive.handler({}), { icons: [] });
        yield* Deferred.succeed(release, true);
        yield* Deferred.await(saved);
        const fresh = Option.getOrThrow(yield* icons.get(service.id));
        assert.equal(fresh.registration, current.icon_registration);
        assert.equal((yield* listSiteIconsLive.handler({})).icons.length, 1);
      }).pipe(Effect.provide(world.layer))
    );
  }
);

test("a delayed cron read reserves its page before a new registration can supersede it", async () => {
  const visited: string[] = [];
  const next = respond(visited);
  const reading = gate();
  const resume = gate();
  const saved = gate();
  const newer = { ...service, vendor_site: "https://publisher.example.org/" };
  let hold = false;
  let registered = false;
  const world = makeWorld({}, (request, proceed) => {
    if (
      hold &&
      request.functionId === stateGet.id &&
      inScope("connect.services")(request.payload)
    ) {
      hold = false;
      return proceed.pipe(
        Effect.tap(() => Deferred.succeed(reading, true)),
        Effect.tap(() => Deferred.await(resume))
      );
    }
    if (
      request.functionId === stateSet.id &&
      iconKey(request.payload) &&
      registered
    ) {
      return proceed.pipe(Effect.tap(() => Deferred.succeed(saved, true)));
    }
    return next(request, proceed);
  });
  await Effect.runPromise(
    Effect.gen(function* cron() {
      yield* services.set(service.id, service);
      hold = true;
      const sweep = yield* refreshOn(new Date("2026-12-20T03:17:00Z")).pipe(
        Effect.forkChild
      );
      yield* Deferred.await(reading);
      const changed = yield* register(newer).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            registered = true;
          })
        ),
        Effect.forkChild({ startImmediately: true })
      );
      const waiting = changed.pollUnsafe() === undefined;
      yield* Deferred.succeed(resume, true);
      yield* Fiber.join(changed);
      yield* Fiber.join(sweep);
      assert.ok(waiting);
      yield* Deferred.await(saved);
      const icon = Option.getOrThrow(yield* icons.get(service.id));
      assert.equal(icon.page, newer.vendor_site);
      assert.equal(
        visited.filter((url) => url === newer.vendor_site).length,
        1
      );
      assert.ok(visited.includes(site.href));
    }).pipe(Effect.provide(world.layer))
  );
});

test("refreshing a description from an older worker preserves its other fields and ignores an unstamped icon", async () => {
  const world = makeWorld({}, respond([]));
  const key = { scope: "connect.services", key: service.id };
  const legacy = {
    ...service,
    api: { ...service.api, extra: "kept" },
    other: "kept",
  };
  await Effect.runPromise(
    Effect.gen(function* upgrade() {
      yield* call(stateSet, { ...key, value: legacy });
      yield* call(stateSet, {
        key: service.id,
        scope: "connect.site-icons",
        value: { page: site.href, png_base64: "YWJj" },
      });
      assert.deepEqual(yield* listSiteIconsLive.handler({}), { icons: [] });
      yield* fetchRegisteredIcon(service).pipe(Effect.flatMap(Fiber.join));
      const saved = Option.getOrThrow(yield* icons.get(service.id));
      assert.deepEqual(yield* call(stateGet, key), {
        ...legacy,
        icon_registration: saved.registration,
      });
      assert.equal((yield* listSiteIconsLive.handler({})).icons.length, 1);
      yield* services.set(service.id, service);
      assert.deepEqual(yield* icons.get(service.id), Option.some(saved));
      assert.equal((yield* listSiteIconsLive.handler({})).icons.length, 1);
    }).pipe(Effect.provide(world.layer))
  );
});
