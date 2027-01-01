// The sign-in for tools of an account as connect::call-tool gets it: the account's own one for
// agents, for what it was made for alone, and no word of it that ends the account's own sign-in.
import assert from "node:assert/strict";

import type { Layer } from "effect";
import { Clock, Effect, Exit, Redacted } from "effect";
import { afterEach, onTestFinished, test } from "vitest";

import { findAccount, onOf, services, updateAccount } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { agentToolSignIns } from "../src/agent-tool-sign-ins.ts";
import { agentsSignInOf } from "../src/agents-account.ts";
import type { OAuthService } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { removeAccountLive } from "../src/functions.ts";
import {
  addClientLive,
  updateClientLive,
} from "../src/oauth-client-functions.ts";
import { SignIns } from "../src/sign-in.ts";
import { ToolSignIns } from "../src/tool-sign-in.ts";
import { makeWaiting, ToolWaiting } from "../src/tool-waiting.ts";
import { standingForGoogle } from "./google-stand-in.ts";
import { makeWorld, open } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
provider.person = { email: "ada@example.com", id: "u-1" };
afterEach(() => {
  provider.revoked = false;
});

const OWN = "google-agent-tools";
const SUITE = "google-agents";
const { base_url } = provider.service.api;
const { origin } = new URL(base_url);
const MAIL_TOOLS = `${origin}/mail/mcp`;

const mail: OAuthService = {
  ...provider.service,
  api: {
    base_url,
    tools: {
      names: ["list"],
      scopes: ["mail.tools"],
      url: MAIL_TOOLS,
    },
  },
  auth: {
    ...provider.service.auth,
    client: { type: "operator" },
    scopes: ["openid", "mail.read"],
  },
  id: "mail",
  name: "Mail",
  suite: { id: "google", name: "Google" },
};
const dates: OAuthService = { ...mail, id: "dates", name: "Dates" };

type Env = Layer.Success<World["layer"]>;

/** Runs with an account that has both sign-ins. */
const signedIn = async <A, E>(
  what: Effect.Effect<A, E, Env | ToolSignIns>,
  on = true
) => {
  const { close, run } = open(makeWorld({ agent_sign_in: on }));
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* ready() {
      yield* services.set(mail.id, mail);
      yield* services.set(dates.id, dates);
      const { client_ref: ref } = yield* addClientLive.handler({
        client_id: "the-app",
        name: "The app",
        suite: "google",
      });
      if (on) {
        yield* updateClientLive.handler({
          agents: { client_id: "agents-app" },
          client_ref: ref,
          suite: "google",
        });
      }
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(mail, "main", ["mail", OWN]);
      const { next } = yield* signIns.finish(provider.consent(url));
      if (next !== undefined) {
        yield* signIns.finish(provider.consent(next.url));
      }
      return yield* what.pipe(Effect.provide(agentToolSignIns));
    }).pipe(
      standingForGoogle(provider, [
        { scopes: ["mail.tools"], service: "mail", url: MAIL_TOOLS },
      ])
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const account = findAccount("google", "main");
const agentsNow = Effect.gen(function* agentsNow() {
  const agents = yield* agentsSignInOf(yield* account);
  assert.ok(agents !== undefined);
  return agents;
});
const current = (service = mail) =>
  Effect.gen(function* asked() {
    return yield* (yield* ToolSignIns).current(service, yield* account);
  });
/** Why it was not given, and the link the person gets. */
const refusal = (service = mail, leadsTo = OWN) =>
  current(service).pipe(
    Effect.flip,
    Effect.map((failure) => {
      assert.ok(failure._tag === "SignInRequired", String(failure));
      // The caller hears of the account it called as, and of no other.
      assert.equal(failure.service, "google");
      assert.equal(failure.account, "main");
      const link = new URL(failure.sign_in_url);
      assert.equal(link.searchParams.get("service"), leadsTo);
      assert.equal(link.searchParams.get("account"), "main");
      return failure.message;
    })
  );
const changeAgents = (change: (current: AccountRecord) => AccountRecord) =>
  Effect.gen(function* changing() {
    yield* updateAccount(yield* agentsNow, change);
  });

test("it is the agents' token, for the service and the address it was made for", async () => {
  await signedIn(
    Effect.gen(function* given() {
      const signIn = yield* current();
      assert.deepEqual(signIn.madeFor, { service: "mail", url: MAIL_TOOLS });
      assert.equal(Redacted.value(signIn.token), provider.accessToken);
      const own = yield* (yield* Credentials).token(mail, yield* account);
      assert.notEqual(Redacted.value(own), Redacted.value(signIn.token));
    })
  );
});

test("a service it was not made for, or whose tools moved, gets none", async () => {
  await signedIn(
    Effect.gen(function* others() {
      assert.match(yield* refusal(dates), /before Dates's tools/u);
      const { tools } = mail.api;
      assert.ok(tools !== undefined);
      const elsewhere = { ...tools, url: `${MAIL_TOOLS}/v2` };
      const moved = { ...mail, api: { ...mail.api, tools: elsewhere } };
      assert.match(yield* refusal(moved), /before Mail's tools/u);
      // Stored with a sign-in of its own somewhere else, its tools are not Google's to call.
      const issuer = "https://example.org";
      const theirs = { ...mail, auth: { ...mail.auth, issuer } };
      assert.match(yield* refusal(theirs), /before Mail's tools/u);
    })
  );
});

test("one of another account, or one a removal was ending, is none", async () => {
  await signedIn(
    Effect.gen(function* notTheirs() {
      const agents = yield* agentsNow;
      yield* changeAgents((stored) => ({
        ...stored,
        with_account: "00000000-0000-4000-8000-000000000009",
      }));
      assert.match(yield* refusal(), /has no sign-in for agents/u);
      yield* updateAccount(agents, () => agents);
      yield* changeAgents(({ tools_for: _none, ...stored }) => ({
        ...stored,
        on: {},
      }));
      assert.match(yield* refusal(), /was made before/u);
    })
  );
});

test("a renewed one is the same sign-in with another token, and made again it is another", async () => {
  await signedIn(
    Effect.gen(function* renewing() {
      const signIns = yield* ToolSignIns;
      const first = yield* current();
      const second = yield* signIns.renewed(mail, yield* account, first);
      assert.equal(second.id, first.id);
      assert.notEqual(
        Redacted.value(second.token),
        Redacted.value(first.token)
      );
      yield* changeAgents((stored) => ({
        ...stored,
        began_at: "2027-01-01T00:00:00.000Z",
      }));
      assert.notEqual((yield* current()).id, first.id);
    })
  );
});

test("over, it waits for its person, and the account's own sign-in stays connected", async () => {
  await signedIn(
    Effect.gen(function* ending() {
      const signIns = yield* ToolSignIns;
      const record = yield* account;
      const first = yield* current();
      const second = yield* signIns.renewed(mail, record, first);
      // Refused with a token that is not held any more: somebody renewed it since.
      yield* signIns.ended(mail, record, first);
      assert.equal((yield* agentsNow).status, "connected");
      // And as a sign-in made again meanwhile.
      yield* signIns.ended(mail, record, { ...second, id: "another" });
      assert.equal((yield* agentsNow).status, "connected");

      const failure = yield* signIns.ended(mail, record, second);
      assert.equal(failure.service, "google");
      assert.equal((yield* agentsNow).status, "needs_sign_in");
      assert.match(yield* refusal(), /has ended/u);
      const after = yield* account;
      assert.equal(after.status, "connected");
      assert.deepEqual(Object.keys(onOf(after)), ["mail"]);
    })
  );
});

test("its own renewal refused says so of the account asked for, never of the hidden one", async () => {
  await signedIn(
    Effect.gen(function* revoked() {
      const signIns = yield* ToolSignIns;
      const first = yield* current();
      provider.revoked = true;
      const failure = yield* signIns
        .renewed(mail, yield* account, first)
        .pipe(Effect.flip);
      assert.ok(failure._tag === "SignInRequired", String(failure));
      assert.ok(!JSON.stringify(failure).includes(SUITE));
      assert.equal((yield* agentsNow).status, "needs_sign_in");
      assert.equal((yield* account).status, "connected");
    })
  );
});

test("switched off, no account has one", async () => {
  await signedIn(
    Effect.gen(function* off() {
      // As before there was one: the link is the account's own, since no other leads anywhere.
      assert.match(yield* refusal(mail, "mail"), /cannot make one yet/u);
    }),
    false
  );
});

/** A question that waits for the account, and whether it still does after `what`. */
const stillWaits = <E, R>(what: Effect.Effect<unknown, E, R>) =>
  Effect.gen(function* waitsAfter() {
    const waiting = yield* ToolWaiting;
    const { account_id: accountId = "" } = yield* account;
    const asking = {
      accountId,
      digest: "a call",
      fresh: false,
      function: "mail::messages::send",
      invocation: "before",
      reads: false,
      service: "mail",
      signIn: "one",
    };
    const now = yield* Clock.currentTimeMillis;
    yield* waiting.asked(
      asking,
      {
        choices: [{ allows: true, label: "Allow", value: "yes" }],
        field: "choice",
        key: "choice",
        preview: "",
        state: "opaque",
        title: "Allow this?",
      },
      { askedAt: now, number: "q_1", askedDigest: "form", until: now + 60_000 },
      waiting.snapshot(asking),
      now
    );
    yield* what;
    const { _tag } = yield* waiting.next(
      { ...asking, invocation: "after" },
      () => Effect.succeed({ _tag: "chose", value: "yes", until: now + 60_000 })
    );
    return _tag === "answer";
  }).pipe(Effect.provideService(ToolWaiting, makeWaiting()));

test("a question that waits goes with the account, with its sign-in for agents and with a new one", async () => {
  const signsInAgain = Effect.gen(function* signsInAgain() {
    const signIns = yield* SignIns;
    const url = yield* signIns.begin(mail, "main", ["mail", OWN]);
    const { next } = yield* signIns.finish(provider.consent(url));
    assert.ok(next !== undefined);
    yield* signIns.finish(provider.consent(next.url));
  });
  const refused = Effect.gen(function* refused() {
    const signIn = yield* current();
    yield* (yield* ToolSignIns).ended(mail, yield* account, signIn);
  });
  assert.equal(await signedIn(stillWaits(Effect.void)), true);
  assert.equal(await signedIn(stillWaits(signsInAgain)), false);
  assert.equal(await signedIn(stillWaits(refused)), false);
  assert.equal(
    await signedIn(
      stillWaits(
        removeAccountLive.handler({ account: "main", service: "google" })
      )
    ),
    false
  );
});
