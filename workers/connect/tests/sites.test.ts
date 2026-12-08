// A service whose address is each account's own, as a Zendesk subdomain or a self-hosted GitLab
// is. Here the stand-in answers at 127.0.0.1 and at localhost: two sites, two origins.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit } from "effect";

import { findAccount, onOf, services } from "../src/accounts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { whyNot } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const { port } = new URL(provider.service.api.base_url);
const AT = `http://{site}:${port}`;

const SITE = {
  example: "localhost",
  name: "Your desk's host",
  pattern: "^(localhost|127\\.0\\.0\\.1)$",
};

const desk: OAuthService = {
  ...provider.service,
  api: { base_url: AT },
  auth: { ...provider.service.auth, issuer: AT },
  id: "desk",
  name: "Desk",
  site: SITE,
};

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

const signIn = (account: string, site?: string) =>
  Effect.gen(function* signInAt() {
    const signIns = yield* SignIns;
    const url = yield* signIns.begin(desk, account, [], site);
    return yield* signIns.finish(provider.consent(url));
  });

await test("a description with {site} needs a site, anchored, whose example fits", () => {
  assert.equal(whyNot(desk), undefined);
  const { site: _site, ...siteless } = desk;
  assert.match(whyNot(siteless) ?? "", /go together/u);
  assert.match(
    whyNot({ ...desk, site: { ...SITE, pattern: "localhost" } }) ?? "",
    /anchored/u
  );
  assert.match(
    whyNot({ ...desk, site: { ...SITE, example: "evil.example.com" } }) ?? "",
    /does not match/u
  );
});

await test("each account signs in at its own site and is served there", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* twoSites() {
      yield* services.set(desk.id, desk);
      provider.person = { email: "ada@example.com", id: "u-1" };
      const first = yield* signIn("main", "127.0.0.1");
      provider.person = { email: "bo@example.com", id: "u-2" };
      const second = yield* signIn("other", "localhost");
      const answers = yield* Effect.all([
        requestLive.handler({
          account: "main",
          method: "GET",
          path: "/api/items",
          service: "desk",
        }),
        requestLive.handler({
          account: "other",
          method: "GET",
          path: "/api/items",
          service: "desk",
        }),
      ]);
      return { answers, first: first.record, second: second.record };
    })
  );
  await close();
  if (Exit.isFailure(exit)) {
    console.log("DEBUG", JSON.stringify(exit.cause, null, 1).slice(0, 1500));
  }
  assert.ok(Exit.isSuccess(exit));
  const { answers, first, second } = exit.value;
  assert.equal(first.site, "127.0.0.1");
  assert.equal(onOf(first).desk, `http://127.0.0.1:${port}`);
  assert.equal(second.site, "localhost");
  assert.equal(onOf(second).desk, `http://localhost:${port}`);
  assert.deepEqual(
    answers.map((answer) => answer.status),
    [200, 200]
  );
});

await test("a sign-in names a site that fits, and an account keeps the one it has", async () => {
  provider.person = { email: "ada@example.com", id: "u-1" };
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* refusals() {
      yield* services.set(desk.id, desk);
      const none = yield* Effect.exit(signIn("main"));
      const elsewhere = yield* Effect.exit(signIn("main", "evil.example.com"));
      yield* signIn("main", "127.0.0.1");
      const moved = yield* Effect.exit(signIn("main", "localhost"));
      // Signing in again without naming the site keeps the account's.
      yield* signIn("main");
      return {
        elsewhere,
        kept: yield* findAccount("desk", "main"),
        moved,
        none,
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { elsewhere, kept, moved, none } = exit.value;
  assert.equal(failure(none).kind, "site");
  assert.match(failure(elsewhere).reason, /is not a Your desk's host/u);
  assert.match(failure(moved).reason, /is connected to 127\.0\.0\.1/u);
  assert.equal(kept.site, "127.0.0.1");
});
