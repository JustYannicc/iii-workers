// A key whose service has no who-am-I is checked only for working: a 200 that is the service's own
// answer (JSON holding a pointer, or text starting with what it should) connects it, named for the
// key itself; a page from elsewhere, a refusal or a description that mixes the two kinds is not
// taken. connect/testing's checkIdentity runs the same check against a stand-in.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { onTestFinished, test } from "vitest";

import { services, storedAccount } from "../src/accounts.ts";
import { checkPasses } from "../src/api.ts";
import { checkAccount } from "../src/check.ts";
import type { Service } from "../src/contracts.ts";
import { link } from "../src/keys.ts";
import { whyNot } from "../src/services.ts";
import { checkIdentity } from "../src/testing.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

const keyed = (identity: NonNullable<Service["identity"]>): Service => ({
  api: { base_url: "https://api.keyed.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://keyed.example.com/keys" } },
  id: "keyed",
  identity,
  name: "Keyed",
});

/** A stand-in that answers every request with the same status, type and body. */
const answering =
  (status: number, contentType: string, body: string): typeof fetch =>
  async () =>
    await Promise.resolve(
      new Response(body, { headers: { "content-type": contentType }, status })
    );

test("a check-only answer counts only when it is the service's own", () => {
  const json = { check_only: true as const, expect: "/data", path: "/batches" };
  assert.equal(checkPasses(json, { body: { data: [] } }), true);
  assert.equal(checkPasses(json, { body: { error: "x" } }), false);
  assert.equal(checkPasses(json, { body: "<html>login</html>" }), false);
  const any = { check_only: true as const, expect: "", path: "/search" };
  assert.equal(checkPasses(any, { body: [] }), true);
  assert.equal(checkPasses(any, { body: "<html></html>" }), false);
  const calendar = {
    check_only: true as const,
    expect_text: "BEGIN:VCALENDAR",
    path: "/ics/get",
  };
  assert.equal(
    checkPasses(calendar, { body: "\u{FEFF}\n BEGIN:VCALENDAR\nVERSION:2.0" }),
    true
  );
  assert.equal(checkPasses(calendar, { body: "<html>" }), false);
});

test("a description that mixes check-only and identity fields, or names no id, is refused", () => {
  assert.equal(
    whyNot(keyed({ check_only: true, path: "/batches" })),
    undefined
  );
  assert.match(String(whyNot(keyed({ path: "/me" }))), /identity\.id/u);
  assert.match(
    String(whyNot(keyed({ expect: "/data", id: "id", path: "/me" }))),
    /go with identity\.check_only/u
  );
  assert.match(
    String(
      whyNot(keyed({ check_only: true, expect: "data", path: "/batches" }))
    ),
    /JSON pointer/u
  );
  assert.match(
    String(
      whyNot(
        keyed({
          check_only: true,
          expect: "",
          expect_text: "BEGIN",
          path: "/batches",
        })
      )
    ),
    /one or the other/u
  );
});

test("checkIdentity names a working check-only key by its digest and passes on a refusal's own words", async () => {
  const service = keyed({
    check_only: true,
    expect: "/data",
    path: "/batches",
  });
  const works = await checkIdentity(
    service,
    { key: "k-1" },
    { fetch: answering(200, "application/json", '{"data":[]}') }
  );
  assert.equal(works?.status, 200);
  assert.match(works?.identity?.id ?? "", /^key:[0-9a-f]{16}$/u);
  assert.equal(works?.identity?.name, "Keyed");
  const page = await checkIdentity(
    service,
    { key: "k-1" },
    { fetch: answering(200, "text/html", "<html>sign in</html>") }
  );
  assert.equal(page?.identity, undefined);
  const refused = await checkIdentity(
    service,
    { key: "k-1" },
    { fetch: answering(403, "application/json", '{"message":"Not allowed"}') }
  );
  assert.equal(refused?.status, 403);
  assert.equal(refused?.said, "Not allowed");
});

test("a check-only key of a suite is named for the suite, not the one member it was checked with", async () => {
  const member: Service = {
    ...keyed({ check_only: true, path: "/v1/places/x" }),
    id: "maps-places",
    name: "Maps Places",
    suite: { id: "maps", name: "Maps" },
  };
  const works = await checkIdentity(
    member,
    { key: "k-maps" },
    { fetch: answering(200, "application/json", '{"id":"x"}') }
  );
  assert.equal(works?.identity?.name, "Maps");
});

test("the daily check of a check-only key notes an answer that is not the service's own, and signs nobody out", async () => {
  provider.keys.set("k-daily", { email: "daily@example.com", id: "u-daily" });
  const world = makeWorld();
  world.secrets.set("DAILY_KEY", "k-daily");
  const opened = open(world);
  onTestFinished(opened.close);
  const linkedWith: Service = {
    ...keyed({ check_only: true, expect: "/email", path: "/api/me" }),
    api: { base_url: provider.service.api.base_url },
  };
  const exit = await opened.run(
    Effect.gen(function* daily() {
      yield* services.set(linkedWith.id, linkedWith);
      const record = yield* link({
        secret: "secret://DAILY_KEY",
        service: linkedWith.id,
      });
      const stored = yield* storedAccount({
        account: record.account,
        service: "keyed",
      });
      assert.ok(Option.isSome(stored));
      // The same answer, judged now by a pointer it does not hold: not the service's own.
      const elsewhere: Service = {
        ...linkedWith,
        identity: { check_only: true, expect: "/missing", path: "/api/me" },
      };
      const outcome = yield* checkAccount(elsewhere, stored.value);
      const after = yield* storedAccount({
        account: record.account,
        service: "keyed",
      });
      return { after, outcome };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.outcome, "unreachable");
  assert.ok(Option.isSome(exit.value.after));
  assert.equal(exit.value.after.value.status, "connected");
  assert.match(exit.value.after.value.last_error ?? "", /not as Keyed does/u);
});
