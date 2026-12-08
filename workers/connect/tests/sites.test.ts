// A service whose address is each account's own, as a Zendesk subdomain or a self-hosted GitLab
// is. Here two stand-in services on two ports of this machine are two sites: the port is the site.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit } from "effect";

import { findAccount, onOf, services } from "../src/accounts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { whyNot } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { isSite } from "../src/sites.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const [first, second] = await Promise.all([startProvider(), startProvider()]);
const portOf = (provider: typeof first) =>
  new URL(provider.service.api.base_url).port;
const AT = "http://localhost:{site}";

const SITE = {
  example: portOf(first),
  kind: "label",
  name: "Your desk's port",
} as const;

const desk: OAuthService = {
  ...first.service,
  api: { base_url: AT },
  auth: { ...first.service.auth, issuer: AT },
  id: "desk",
  name: "Desk",
  site: SITE,
};

const hostedLike = (): OAuthService => ({
  ...desk,
  api: { base_url: "https://{site}" },
  auth: { ...desk.auth, issuer: "https://{site}" },
});

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

// A browser: start, consent at whichever stand-in the link went to, come back.
const signIn = (account: string, site?: string) =>
  Effect.gen(function* signInAt() {
    const signIns = yield* SignIns;
    const url = yield* signIns.begin(desk, account, [], site);
    const at = new URL(url).port === portOf(first) ? first : second;
    return yield* signIns.finish(at.consent(url));
  });

await test("a description with {site} needs a site description, and every address it fills in must be safe", () => {
  assert.equal(whyNot(desk), undefined);
  const { site: _site, ...siteless } = desk;
  assert.match(whyNot(siteless) ?? "", /go together/u);
  // Plain HTTP to wherever a person points it is refused; to this machine only it is fine.
  const anywhere: OAuthService = {
    ...desk,
    api: { base_url: "http://{site}" },
    auth: { ...desk.auth, issuer: "http://{site}" },
    site: { example: "localhost", kind: "label", name: "host" },
  };
  assert.equal(isSite(anywhere, "localhost"), true);
  assert.equal(isSite(anywhere, "evil"), false);
  // A label filled in as a whole host is judged as a host: no IP numbers, no bare names.
  const whole: OAuthService = {
    ...hostedLike(),
    site: { example: "git", kind: "label", name: "host" },
  };
  for (const inside of ["localhost", "2130706433", "intranet"]) {
    assert.equal(isSite(whole, inside), false, inside);
  }
  assert.match(
    whyNot({
      ...desk,
      auth: {
        ...desk.auth,
        issuer: "https://login.example.com",
        token_endpoint: "https://{site}.example.com/token",
      },
      site: { example: "acme", kind: "label", name: "subdomain" },
      api: { base_url: "https://{site}.example.com" },
    }) ?? "",
    /issuer must hold \{site\}/u
  );
  const hosted: OAuthService = {
    ...desk,
    api: { base_url: "https://{site}" },
    auth: { ...desk.auth, issuer: "https://{site}" },
    site: { example: "git.example.com", kind: "host", name: "host" },
  };
  assert.equal(isSite(hosted, "git.example.com"), true);
  for (const inside of [
    // check-public: allow-next-line an address the test proves is refused
    "10.0.0.5",
    "localhost",
    "intranet",
    // check-public: allow-next-line a name the test proves is refused
    "printer.local",
    "Git.Example.com",
    "0x7f.1",
    "1.0x7f",
  ]) {
    assert.equal(isSite(hosted, inside), false, inside);
  }
});

await test("each account signs in at its own site and is served there", async () => {
  first.person = { email: "ada@example.com", id: "u-1" };
  second.person = { email: "bo@example.com", id: "u-2" };
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* twoSites() {
      yield* services.set(desk.id, desk);
      const one = yield* signIn("main", portOf(first));
      const two = yield* signIn("other", portOf(second));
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
      return { answers, one: one.record, two: two.record };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { answers, one, two } = exit.value;
  assert.equal(one.site, portOf(first));
  assert.equal(onOf(one).desk, `http://localhost:${portOf(first)}`);
  assert.equal(two.site, portOf(second));
  assert.equal(onOf(two).desk, `http://localhost:${portOf(second)}`);
  assert.deepEqual(
    answers.map((answer) => answer.status),
    [200, 200]
  );
});

await test("the same person at two sites is two accounts", async () => {
  first.person = { email: "ada@example.com", id: "u-1" };
  second.person = { email: "ada@example.com", id: "u-1" };
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* samePerson() {
      yield* services.set(desk.id, desk);
      yield* signIn("main", portOf(first));
      return yield* signIn("other", portOf(second));
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
});

await test("a sign-in names a site that fits, and an account keeps the one it has", async () => {
  first.person = { email: "ada@example.com", id: "u-1" };
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* refusals() {
      yield* services.set(desk.id, desk);
      const none = yield* Effect.exit(signIn("main"));
      const elsewhere = yield* Effect.exit(signIn("main", "evil.example.com"));
      yield* signIn("main", portOf(first));
      const moved = yield* Effect.exit(signIn("main", portOf(second)));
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
  assert.match(failure(elsewhere).reason, /is not a Your desk's port/u);
  assert.match(failure(moved).reason, /is connected to/u);
  assert.equal(kept.site, portOf(first));
});
