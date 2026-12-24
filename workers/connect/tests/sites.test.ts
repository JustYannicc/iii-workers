// A service whose address is each account's own, as a Zendesk subdomain or a self-hosted GitLab
// is. Here two stand-in services on two ports of this machine are two sites: the port is the site.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { test } from "vitest";

import { findAccount, onOf, services, PublicUrl } from "../src/accounts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import {
  checkAccountLive,
  listAccountsLive,
  requestLive,
} from "../src/functions.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import { listServicesLive, whyNot as whyNotSaid } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { atSite, isSite, placeOf, siteOf } from "../src/sites.ts";
import { needsAttention, noteOf } from "../ui/src/look.ts";
import { statusFrom } from "../ui/src/one-flow/account-status.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

/** Why connect refuses a description, as the words it says. */
const whyNot = (service: Parameters<typeof whyNotSaid>[0]) =>
  whyNotSaid(service)?.text;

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

test("the services list gives the page the site rule and a valid example", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* listed() {
      yield* services.set(desk.id, desk);
      return yield* listServicesLive.handler({});
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const listed = exit.value.services.find((entry) => entry.id === desk.id);
  assert.equal(listed?.site, SITE.name);
  assert.equal(listed?.site_kind, SITE.kind);
  assert.equal(listed?.site_example, SITE.example);
});

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

// A browser: start, consent at whichever stand-in the link went to, come back.
const signIn = (account: string, site?: string, service = desk) =>
  Effect.gen(function* signInAt() {
    const signIns = yield* SignIns;
    const url = yield* signIns.begin(service, account, [], site);
    const at = new URL(url).port === portOf(first) ? first : second;
    return yield* signIns.finish(at.consent(url));
  });

test("a description with {site} needs a site description, and every address it fills in must be safe", () => {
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

test("each account signs in at its own site and is served there", async () => {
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

test("the same person at two sites is two accounts", async () => {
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

test("what someone takes out at one site says nothing of the person with the same id at another", async () => {
  first.person = { email: "ada@example.com", id: "u-1" };
  second.person = { email: "bo@example.com", id: "u-1" };
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* sameId() {
      const suite = { id: "desks", name: "Desks" };
      const chat = { ...desk, id: "chat", name: "Chat", suite };
      const inSuite = { ...desk, suite };
      yield* services.set(desk.id, inSuite);
      yield* services.set(chat.id, chat);
      yield* signIn("ada", portOf(first), inSuite);
      yield* signIn("bo", portOf(second), inSuite);
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(chat, "ada", []);
      yield* leaveOutServicesLive.handler({
        account: "bo",
        left_out: ["chat"],
        service: "desk",
      });
      yield* signIns.finish(first.consent(late));
      return Object.keys(onOf(yield* findAccount("desks", "ada"))).toSorted();
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, ["chat", "desk"]);
});

test("a sign-in names a site that fits, and an account keeps the one it has", async () => {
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
  assert.equal(failure(elsewhere).reason, "Desk does not know that site.");
  // The site given is the person's words: never said back.
  assert.doesNotMatch(failure(elsewhere).reason, /evil/u);
  assert.match(failure(moved).reason, /is connected to/u);
  assert.equal(kept.site, portOf(first));
});

test("a device of connect's own tailnet may be given with a port, and nothing else may", async () => {
  const server: Service = {
    api: { base_url: "https://{site}" },
    auth: { in: "header", name: "X-Plex-Token", type: "api_key" },
    id: "media",
    identity: { id: "id", path: "/me" },
    name: "Media server",
    site: {
      example: "media.example.com",
      kind: "host",
      name: "Server address",
    },
  };
  // check-public: allow-next-line a made-up tailnet the test needs
  const tailnet = placeOf("https://hub.tail1234.ts.net:3111", "");
  assert.deepEqual(tailnet, {
    // check-public: allow-next-line a made-up tailnet the test needs
    host: "hub.tail1234.ts.net",
    // check-public: allow-next-line a made-up tailnet the test needs
    tailnet: "tail1234.ts.net",
  });
  assert.deepEqual(placeOf("https://engine.example.com:3111", ""), {
    host: "engine.example.com",
  });
  // Connect's own host is never a site, on any port or none.
  // check-public: allow-next-line a made-up tailnet the test needs
  assert.equal(isSite(server, "hub.tail1234.ts.net:8443", tailnet), false);
  // check-public: allow-next-line a made-up tailnet the test needs
  assert.equal(isSite(server, "hub.tail1234.ts.net", tailnet), false);
  assert.equal(
    isSite(
      server,
      "engine.example.com",
      placeOf("https://engine.example.com:3111", "")
    ),
    false
  );
  // check-public: allow-next-line a made-up tailnet the test needs
  assert.equal(isSite(server, "media.tail1234.ts.net:8443", tailnet), true);
  // Without connect's own tailnet, or for anything but one of its devices, a port is refused.
  for (const refused of [
    // check-public: allow-next-line a made-up tailnet the test needs
    "media.tail9999.ts.net:8443",
    // check-public: allow-next-line a made-up tailnet the test needs
    "a.media.tail1234.ts.net:8443",
    // check-public: allow-next-line a made-up tailnet the test needs
    "media.tail1234.ts.net:0",
    // check-public: allow-next-line a made-up tailnet the test needs
    "media.tail1234.ts.net:65536",
    // check-public: allow-next-line a made-up tailnet the test needs
    "media.tail1234.ts.net:08443",
    // check-public: allow-next-line a made-up tailnet the test needs
    "media.tail1234.ts.net:8443:1",
    "media.example.com:8443",
    // check-public: allow-next-line an address the test proves is refused
    "100.64.0.1:8443",
  ]) {
    assert.equal(isSite(server, refused, tailnet), false, refused);
  }
  // check-public: allow-next-line a made-up tailnet the test needs
  assert.equal(isSite(server, "media.tail1234.ts.net:8443"), false);
  // A label site never takes a port.
  const labelled: Service = {
    ...server,
    api: { base_url: "https://{site}.example.com" },
    site: { example: "acme", kind: "label", name: "Subdomain" },
  };
  // check-public: allow-next-line a made-up label and port the test proves is refused
  assert.equal(isSite(labelled, "acme:8443", tailnet), false);
  // The account keeps the port in its address, and nothing else is reached.
  const kept = await Effect.runPromise(
    // check-public: allow-next-line a made-up tailnet the test needs
    siteOf(server, "main", undefined, "media.tail1234.ts.net:8443", tailnet)
  );
  // check-public: allow-next-line a made-up tailnet the test needs
  assert.equal(kept, "media.tail1234.ts.net:8443");
  assert.equal(
    atSite(server, kept).api.base_url,
    // check-public: allow-next-line a made-up tailnet the test needs
    "https://media.tail1234.ts.net:8443"
  );
  const exit = await Effect.runPromiseExit(
    // check-public: allow-next-line a made-up tailnet the test needs
    siteOf(server, "main", undefined, "media.tail1234.ts.net:8443")
  );
  assert.equal(exit._tag, "Failure");
});

test("a blocked site needs server attention on the Connections page until the address settings allow it again", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* moved() {
      yield* services.set(desk.id, desk);
      yield* signIn("main", portOf(first));
      // The server moved onto the account's own origin. No credential may go there.
      const blocked = yield* Effect.gen(function* inspect() {
        const checked = yield* checkAccountLive.handler({ service: desk.id });
        const { accounts } = yield* listAccountsLive.handler({
          needs_person: true,
        });
        const listed = yield* listServicesLive.handler({});
        return { accounts, checked, listed };
      }).pipe(
        Effect.provideService(PublicUrl, {
          get: Effect.succeed(`http://localhost:${portOf(first)}`),
          tailnet: Effect.succeed(""),
        })
      );
      const restored = yield* checkAccountLive.handler({ service: desk.id });
      return { blocked, restored };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { blocked, restored } = exit.value;
  assert.equal(blocked.checked.status, "needs_sign_in");
  assert.deepEqual(blocked.accounts, [blocked.checked]);
  const [suite] = suitesOf(blocked.listed.services, blocked.accounts);
  assert.ok(suite);
  const [row] = suite.accounts;
  assert.ok(row);
  assert.equal(needsAttention(suite), true);
  // Said as an error with nothing to press, since signing in again would not help.
  assert.deepEqual(statusFrom(suite, row), {
    said: noteOf(suite, row),
    state: "error",
  });
  assert.match(
    noteOf(suite, row) ?? "",
    /server's address settings.*Desk.*Signing in again won't help/u
  );
  assert.equal(restored.status, "connected");
  assert.equal(restored.reason, undefined);
});
