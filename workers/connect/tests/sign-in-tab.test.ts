import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import { call, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { accountsOf, services } from "../src/accounts.ts";
import { signInTab } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { addClientLive } from "../src/oauth-client-functions.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { SignIns } from "../src/sign-in.ts";
import { expectEnded, expectWaiting } from "./attempt-checks.ts";
import { makeWorld, open, PUBLIC_URL } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const desk: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
};

const prepare = Effect.fnUntraced(function* prepare(
  input: typeof signInTab.input.Type
) {
  const review = yield* signInTabLive.handler(input);
  assert.ok("confirm" in review);
  return review;
});

const start = Effect.fnUntraced(function* start(
  input: typeof signInTab.input.Type
) {
  const review = yield* prepare(input);
  const answer = yield* signInTabLive.handler({
    ...input,
    confirm: review.confirm,
  });
  assert.ok("url" in answer);
  assert.equal(new URL(answer.url).origin, review.address);
  assert.equal(new URL(answer.url).pathname, "/authorize");
  yield* expectWaiting(answer.attempt, input.service);
  return answer;
});

const world = () => {
  const { run, close } = open(makeWorld());
  onTestFinished(close);
  return run;
};

const add = (name: string, site?: string, makeDefault = false) => {
  const input = {
    name,
    client_id: name.toLowerCase(),
    suite: desk.id,
    make_default: makeDefault,
  };
  return addClientLive.handler(site === undefined ? input : { ...input, site });
};

test("Connections starts the chosen app directly, and the callback binds it to the named account", async () => {
  const exit = await world()(
    Effect.gen(function* named() {
      yield* services.set(desk.id, desk);
      yield* add("Default");
      const work = yield* add("Office");
      const input = { service: desk.id, account: "work" };
      const answer = yield* start({ ...input, client_ref: work.client_ref });
      const url = new URL(answer.url);
      assert.equal(url.searchParams.get("client_id"), "office");
      assert.equal(
        url.searchParams.get("redirect_uri"),
        `${PUBLIC_URL}/connect/callback`
      );
      assert.equal(url.searchParams.get("code_challenge_method"), "S256");
      assert.equal(url.searchParams.get("scope"), "read write");
      const signIns = yield* SignIns;
      const refused = yield* signIns
        .finish({ state: "wrong", error: "access_denied" })
        .pipe(Effect.flip);
      assert.equal(refused.kind, "expired");
      yield* expectWaiting(answer.attempt, desk.id);
      const { record } = yield* signIns.finish(provider.consent(answer.url));
      assert.equal(record.account, "work");
      assert.equal(record.client_ref, work.client_ref);
      assert.equal(record.named, true);
      yield* expectEnded(answer.attempt, desk.id, { account: "work" });
      assert.equal(
        (yield* prepare({ ...input, again: true })).client,
        "Office"
      );
      yield* services.set(desk.id, {
        ...desk,
        api: { base_url: "https://changed.example.com" },
      });
      const moved = yield* prepare(input);
      assert.ok(
        moved.moves.some(({ to }) => to === "https://changed.example.com")
      );
      yield* services.set(desk.id, desk);
      yield* signInTabLive
        .handler({ ...input, confirm: moved.confirm })
        .pipe(Effect.flip);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("automatic selection checks a changed default, and declining ends only the matching attempt", async () => {
  const exit = await world()(
    Effect.gen(function* declined() {
      yield* services.set(desk.id, desk);
      yield* add("First");
      const input = { service: desk.id };
      const review = yield* prepare(input);
      assert.equal(review.account, "main");
      assert.equal(review.client, "First");
      yield* add("Second", undefined, true);
      yield* signInTabLive
        .handler({ ...input, confirm: review.confirm })
        .pipe(Effect.flip);
      const answer = yield* start(input);
      const url = new URL(answer.url);
      assert.equal(url.searchParams.get("client_id"), "second");
      const state = url.searchParams.get("state");
      assert.ok(state !== null && state.length > 0);
      const signIns = yield* SignIns;
      yield* signIns
        .finish({ error: "access_denied", state })
        .pipe(Effect.flip);
      yield* expectEnded(answer.attempt, desk.id, { key: "sign-in.declined" });
      yield* signIns.finish(provider.consent(answer.url)).pipe(Effect.flip);
      assert.deepEqual(yield* accountsOf(desk.id), []);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a site's client cannot be used at another site and a renewal cannot widen a grant", async () => {
  const { port } = new URL(desk.api.base_url);
  const address = "http://localhost:{site}";
  const exit = await world()(
    Effect.gen(function* siteChoice() {
      yield* services.set(desk.id, {
        ...desk,
        api: { base_url: address },
        auth: { ...desk.auth, issuer: address },
        site: { example: port, kind: "label", name: "Port" },
      });
      const app = yield* add("Site", port);
      const input = {
        service: desk.id,
        site: port,
        client_ref: app.client_ref,
      };
      yield* prepare({ ...input, site: "1234" }).pipe(Effect.flip);
      yield* prepare({ ...input, again: true }).pipe(Effect.flip);
      const started = yield* start(input);
      assert.equal(new URL(started.url).origin, `http://localhost:${port}`);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("only a console caller may request a provider address", async () => {
  await Promise.all(
    ["gateway", "harness", "browser:console-1"].map(async (worker) => {
      const live = serve(signInTabLive).pipe(
        Layer.provideMerge(makeWorld({ caller: { worker } }).layer)
      );
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* asCaller() {
          yield* services.set(desk.id, desk);
          yield* add("Personal");
          return yield* call(signInTab, { service: desk.id });
        }).pipe(Effect.provide(live))
      );
      if (worker === "browser:console-1") {
        assert.ok(Exit.isSuccess(exit), String(exit));
        assert.ok("confirm" in exit.value);
      } else {
        assert.ok(Exit.isFailure(exit));
        const [reason] = exit.cause.reasons;
        assert.ok(
          reason?._tag === "Fail" &&
            reason.error._tag === "CallFailed" &&
            reason.error.code === "denied"
        );
      }
    })
  );
});
