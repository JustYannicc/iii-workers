import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call, eventText, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { deviceStart, deviceState } from "../src/contracts.ts";
import { deviceStartLive, deviceStateLive } from "../src/device-start.ts";
import { getAccountLive, removeAccountLive } from "../src/functions.ts";
import { registerServiceLive } from "../src/services.ts";
import { as } from "./amazon-world.ts";
import {
  CLIENT_SECRET,
  describeAws,
  DEVICE_CODE,
  REFRESH_TOKEN,
  startAwsStandIn,
} from "./aws-stand-in.ts";
import { makeWorld } from "./harness.ts";

const service = "aws";
const site = "https://example.eu-west-1.portal.amazonaws.com";
const classic = "https://example.awsapps.com/start";
const begin = { service, site };

const setup = async (worker?: string) => {
  const stand = await startAwsStandIn();
  onTestFinished(stand.close);
  const events: WideEvent[] = [];
  const options = {
    oidc: () => stand.url,
    onEvent: (event: WideEvent) => {
      events.push(event);
    },
  };
  const world = makeWorld(
    worker === undefined ? options : { ...options, caller: { worker } }
  );
  const aws = describeAws(stand);
  const register = registerServiceLive.handler(aws).pipe(as(service));
  const layer = serve(deviceStartLive, deviceStateLive).pipe(
    Layer.provideMerge(world.layer)
  );
  return { aws, events, layer, register, stand, world };
};

const settled = (attempt: string) =>
  Effect.gen(function* settle() {
    let answer = yield* call(deviceState, { attempt, service });
    while (answer.state === "waiting") {
      yield* Effect.yieldNow;
      answer = yield* call(deviceState, { attempt, service });
    }
    return answer;
  });

test("only the owner gets AWS's public code and link, then a saved, removable account", async () => {
  const { events, layer, register, stand } = await setup(service);
  const before = Date.now();
  const outcome = await Effect.runPromise(
    Effect.gen(function* signIn() {
      yield* register;
      const started = yield* call(deviceStart, {
        ...begin,
        account: "My Work",
      });
      const first = yield* call(deviceState, {
        attempt: started.attempt,
        service,
      });
      const last = yield* settled(started.attempt);
      const name = { account: started.account, service };
      const saved = yield* getAccountLive.handler(name);
      const conflict = yield* Effect.flip(
        call(deviceStart, { ...name, site: classic, region: "eu-west-1" })
      );
      yield* removeAccountLive.handler(name);
      return { started, first, last, saved, conflict };
    }).pipe(Effect.provide(layer))
  );
  const { started, first, last, saved, conflict } = outcome;
  assert.deepEqual(started, {
    account: "my-work",
    attempt: started.attempt,
    code: stand.userCode,
    expires_at: started.expires_at,
    link: stand.link,
  });
  assert.ok(Date.parse(started.expires_at) >= before + 600_000);
  assert.ok(Date.parse(started.expires_at) <= Date.now() + 600_000);
  assert.deepEqual(first, { state: "waiting" });
  assert.deepEqual(last, { account: "my-work", state: "connected" });
  assert.equal(saved.account, "my-work");
  assert.equal(saved.named, true);
  assert.equal(saved.identity.id, `${site}/start`);
  assert.equal(conflict._tag, "NameTaken");
  assert.equal(stand.logouts.length, 1);
  assert.ok(events.length >= 3);
  const logged = eventText(events);
  assert.ok(!logged.includes(started.code));
  assert.ok(!logged.includes(started.attempt));
  const seen = JSON.stringify({ started, first, last, logged });
  for (const secret of [
    DEVICE_CODE,
    CLIENT_SECRET,
    REFRESH_TOKEN,
    ...stand.tokens,
  ]) {
    assert.ok(!seen.includes(secret));
  }
});

for (const worker of ["aws-other", "browser:aws", undefined]) {
  test(`both device calls refuse ${worker ?? "an unnamed caller"}`, async () => {
    const { layer, register, stand } = await setup(worker);
    const errors = await Effect.runPromise(
      Effect.gen(function* refused() {
        yield* register;
        return [
          yield* Effect.flip(call(deviceStart, begin)),
          yield* Effect.flip(
            call(deviceState, { service, attempt: "unknown" })
          ),
        ];
      }).pipe(Effect.provide(layer))
    );
    assert.deepEqual(
      errors.map((error) => error._tag),
      ["NotOwner", "NotOwner"]
    );
    assert.deepEqual(stand.startUrls, []);
  });
}

test("only Identity Center signs in by device, and only with a valid portal and matching region", async () => {
  const { layer, register, stand } = await setup(service);
  const errors = await Effect.runPromise(
    Effect.gen(function* invalid() {
      yield* register;
      const other = "aws-key";
      yield* registerServiceLive
        .handler({
          api: { base_url: stand.url },
          auth: { type: "api_key", in: "header", name: "X-Key" },
          id: other,
          name: "Example",
        })
        .pipe(as(service));
      return [
        yield* Effect.flip(call(deviceStart, { service: other, site })),
        yield* Effect.flip(
          call(deviceState, { service: other, attempt: "unknown" })
        ),
        yield* Effect.flip(call(deviceStart, { service, site: classic })),
        yield* Effect.flip(
          call(deviceStart, { ...begin, region: "us-east-1" })
        ),
        yield* Effect.flip(
          call(deviceStart, {
            service,
            site: "https://example.com/start",
            region: "us-east-1",
          })
        ),
        yield* Effect.flip(call(deviceStart, { ...begin, account: "!!!" })),
      ];
    }).pipe(Effect.provide(layer))
  );
  assert.deepEqual(
    errors.map((error) =>
      error._tag === "SignInFailed" ? error.kind : error._tag
    ),
    ["not_set_up", "not_set_up", "site", "site", "site", "not_set_up"]
  );
  assert.deepEqual(stand.startUrls, []);
});

test("unknown attempts and another service's attempts are over even for the same owner", async () => {
  const { aws, layer, register, stand } = await setup(service);
  stand.answer = "decline";
  const outcome = await Effect.runPromise(
    Effect.gen(function* signIn() {
      yield* register;
      yield* registerServiceLive
        .handler({ ...aws, id: "aws-other" })
        .pipe(as(service));
      const started = yield* call(deviceStart, begin);
      const unknown = yield* call(deviceState, { service, attempt: "unknown" });
      const other = yield* call(deviceState, {
        service: "aws-other",
        attempt: started.attempt,
      });
      return {
        started,
        unknown,
        other,
        declined: yield* settled(started.attempt),
      };
    }).pipe(Effect.provide(layer))
  );
  const { started, unknown, other, declined } = outcome;
  assert.equal(started.account, "main");
  assert.equal(unknown.state, "over");
  assert.deepEqual(other, unknown);
  assert.equal(declined.state, "failed");
  assert.match(declined.reason ?? "", /declined at AWS/u);
});

test("the owner's attempt is over when AWS's code expires", async () => {
  const { layer, register } = await setup(service);
  const outcome = await Effect.runPromise(
    Effect.gen(function* expire() {
      yield* register;
      const { attempt } = yield* call(deviceStart, begin);
      yield* TestClock.adjust("10 minutes");
      return yield* call(deviceState, { service, attempt });
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer()))))
  );
  assert.equal(outcome.state, "over");
});

test("a sign-in needing the person renews under its name, and the next new one gets a free name", async () => {
  const { layer, register, world } = await setup(service);
  const outcome = await Effect.runPromise(
    Effect.gen(function* renew() {
      yield* register;
      const initial = yield* call(deviceStart, begin);
      yield* settled(initial.attempt);
      const name = { account: initial.account, service };
      const original = yield* getAccountLive.handler(name);
      world.changeAccount(service, initial.account, (record) => ({
        ...record,
        status: "needs_sign_in",
      }));
      const renewed = yield* call(deviceStart, { ...name, site });
      yield* settled(renewed.attempt);
      const after = yield* getAccountLive.handler(name);
      const next = yield* call(deviceStart, {
        service,
        site: classic,
        region: "eu-west-1",
      });
      return { original, after, next: yield* settled(next.attempt) };
    }).pipe(Effect.provide(layer))
  );
  assert.equal(outcome.original.account, "main");
  assert.equal(outcome.after.account_id, outcome.original.account_id);
  assert.equal(outcome.after.status, "connected");
  assert.equal(outcome.after.named, false);
  assert.deepEqual(outcome.next, { state: "connected", account: "main-2" });
});
