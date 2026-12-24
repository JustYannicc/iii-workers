// An Amazon device sign-in against a stand-in Amazon on loopback: the code, waiting, the
// registration; the device's secrets kept in the token store and in no answer; renewal at
// /auth/token; a device removed elsewhere asking the person once; removal at Amazon, this device
// only; requests only to the listed stores; and the device facts for the service's own worker.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Exit, Option, Redacted, Schema } from "effect";
import { createLogger } from "evlog";
import { EvlogLogger, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { accountDeviceLive } from "../src/account-device.ts";
import {
  accountsOf,
  deleteAccount,
  storedAccount,
  updateAccount,
} from "../src/accounts.ts";
import { AmazonSignIns } from "../src/amazon-sign-in.ts";
import type { Service } from "../src/contracts.ts";
import {
  checkAccountLive,
  getAccountLive,
  labelAccountLive,
  listAccountsLive,
  removeAccountLive,
  requestLive,
} from "../src/functions.ts";
import { DISCARDED, Grant } from "../src/grant.ts";
import { defineService } from "../src/kit.ts";
import { startPageLive } from "../src/routes.ts";
import {
  listServicesLive,
  registerServiceLive,
  whyNot as whyNotSaid,
} from "../src/services.ts";
import { tokenName, TokenStore } from "../src/token-store.ts";
import { narrowedAtTokenWrite, removedAtTokenWrite } from "./account-races.ts";
import {
  ADP_TOKEN,
  CUSTOMER_ID,
  CUSTOMER_NAME,
  PRIVATE_CODE,
  PRIVATE_KEY,
  PUBLIC_CODE,
  REFRESH_TOKEN,
  startAmazonStandIn,
} from "./amazon-stand-in.ts";
import {
  as,
  describe,
  failure,
  inStandInMode,
  OWNER,
  read,
  SERVICE,
  settled,
  setUp,
  signIn,
} from "./amazon-world.ts";
import { expectEnded, posted, expectWaiting } from "./attempt-checks.ts";
import { POSTED } from "./harness.ts";
import type { World } from "./harness.ts";
import { firstSaveHeld } from "./held-save.ts";

/** Why connect refuses a description, as the words it says. */
const whyNot = (service: Parameters<typeof whyNotSaid>[0]) =>
  whyNotSaid(service)?.text;

test("the description is taken, and refuses stores, a base and a header it cannot hold to", async () => {
  const stand = await startAmazonStandIn();
  onTestFinished(stand.close);
  const service = describe(stand);
  // Outside the operator's stand-in mode, a store on this machine is refused.
  assert.match(whyNot(service) ?? "", /auth\.sites/u);
  inStandInMode(stand);
  assert.equal(whyNot(service), undefined);
  assert.equal(service.auth.type, "amazon_device");
  const { auth } = service;
  const withAuth = (change: Partial<typeof auth>) =>
    whyNot({ ...service, auth: { ...auth, ...change } });
  for (const site of [
    // check-public: allow-next-line an address the test proves is refused
    "10.0.0.1",
    // check-public: allow-next-line a name the test proves is refused
    "printer.local",
    "API.AUDIBLE.COM",
    "https://api.audible.com",
    "api.audible.com/x",
  ]) {
    assert.match(withAuth({ sites: [site] }) ?? "", /auth\.sites/u, site);
  }
  assert.match(withAuth({ sites: [] }) ?? "", /auth\.sites/u);
  // Beside a good store too: addresses written in hex, which the URL parser reads as this machine
  // and as one in the shared address space, and names kept for near hosts.
  for (const near of [
    "0x7f.0.0.1",
    "0x64.0x40.0.1",
    // check-public: allow-next-line a name the test proves is refused
    "api.example.ts.net",
    // check-public: allow-next-line a name the test proves is refused
    "nas.lan",
    // check-public: allow-next-line a name the test proves is refused
    "router.home.arpa",
    // check-public: allow-next-line a name the test proves is refused
    "api.audible.internal",
  ]) {
    assert.match(
      withAuth({ sites: [...auth.sites, near] }) ?? "",
      /auth\.sites/u,
      near
    );
  }
  assert.match(
    withAuth({ sites: ["api.audible.com", "api.audible.de"] }) ?? "",
    /api\.base_url is the store/u
  );
  assert.match(withAuth({ header: "cookie" }) ?? "", /cannot carry/u);
  assert.match(
    whyNot({
      ...service,
      api: { ...service.api, headers: { "x-amz-access-token": "mine" } },
    }) ?? "",
    /api\.headers may not set/u
  );
  assert.match(
    whyNot({ ...service, identity: { id: "id", path: "/me" } }) ?? "",
    /takes no identity/u
  );
  assert.match(
    whyNot({ ...service, suite: { id: "amazon", name: "Amazon" } }) ?? "",
    /suite of its own/u
  );
  // The refresh token goes only to one of Amazon's own marketplaces.
  for (const domain of ["amazon.evil", "amazon.co.zz"]) {
    assert.match(
      withAuth({ domain }) ?? "",
      /not one of Amazon's marketplaces/u,
      domain
    );
  }
  assert.equal(withAuth({ domain: "amazon.de" }), undefined);
  // An input is bound to no store's path, so the kind takes none.
  assert.match(
    whyNot({
      ...service,
      api: {
        ...service.api,
        inputs: [
          {
            fills: [{ path: "/x", pointers: ["/note"] }],
            kind: "text",
            label: "Note",
            name: "note",
          },
        ],
      },
    }) ?? "",
    /takes no api\.inputs/u
  );
  // The real stores take the description as written.
  assert.equal(
    whyNot({
      ...service,
      api: { base_url: "https://api.audible.com" },
      auth: { ...auth, sites: ["api.audible.com", "api.audible.de"] },
    }),
    undefined
  );
});

test("a sign-in shows Amazon's code and page, waits, and saves the account Amazon registered", async () => {
  const { run, service, stand, world } = await setUp();
  stand.pending = 1;
  const exit = await run(
    Effect.gen(function* signingIn() {
      const { first, last } = yield* signIn(service);
      const record = yield* storedAccount({ account: "us", service: SERVICE });
      const stored = yield* (yield* TokenStore).read(tokenName(SERVICE, "us"));
      return { first, last, record, stored };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, last, record, stored } = exit.value;
  assert.ok(first?._tag === "Waiting");
  assert.equal(first.code, PUBLIC_CODE);
  assert.equal(first.link, "https://www.amazon.com/a/code");
  assert.equal(last?._tag, "Done", JSON.stringify(last));
  // Asked once while waiting, then registered: the same pair both times.
  assert.equal(stand.registrations.length, 2);
  // The code pair and the registration name the same new device: 40 letters and digits.
  assert.deepEqual(
    stand.codePairs.map(({ code_data: data, code_properties: lasting }) => ({
      data: { ...data, device_serial: data.device_serial.length },
      lasting,
    })),
    [
      {
        data: {
          device_serial: 40,
          device_type: "A2CZJZGLK2JJVM",
          domain: "Device",
        },
        lasting: { code_duration: "600", code_length: "5" },
      },
    ]
  );
  const paired = stand.codePairs[0]?.code_data.device_serial;
  assert.match(paired ?? "", /^[A-Za-z0-9]{40}$/u);
  assert.deepEqual(
    stand.registrations.map((ask) => ask.registration_data.device_serial),
    [paired, paired]
  );
  assert.ok(JSON.stringify(stand.registrations[0]).includes(PRIVATE_CODE));
  assert.ok(Option.isSome(record));
  assert.equal(record.value.status, "connected");
  // The customer id stays in the grant: the record keeps its opaque id, marked, and the name is
  // never Amazon's: the account was given none, so it is "Amazon account".
  assert.deepEqual(record.value.identity, {
    id: createHash("sha256")
      .update(`connect/account-identity/v1\u0000${CUSTOMER_ID}`)
      .digest("hex"),
    name: "Amazon account",
  });
  assert.equal(record.value.identity_hashed, true);
  assert.deepEqual(
    record.value.sites,
    service.auth.type === "amazon_device" ? service.auth.sites : []
  );
  assert.equal(record.value.signed_in_at, "https://api.amazon.com");
  // The device's secrets are in the token store, never in the record connect keeps in state.
  assert.ok(Option.isSome(stored));
  const grant = Redacted.value(stored.value);
  for (const secret of [REFRESH_TOKEN, ADP_TOKEN, PRIVATE_KEY]) {
    assert.ok(grant.includes(JSON.stringify(secret).slice(1, -1)));
  }
  const kept = JSON.stringify(world.records("connect.accounts"));
  for (const secret of [
    REFRESH_TOKEN,
    ADP_TOKEN,
    PRIVATE_KEY,
    ...stand.tokens,
  ]) {
    assert.ok(!kept.includes(secret), "a secret is in the account's record");
  }
});

test("of two sign-ins of one customer under two names, saved at once, one makes the account and the other says it is there", async () => {
  const held = firstSaveHeld(SERVICE);
  const { run, service, world } = await setUp({}, held.intercept);
  held.watch(world);
  const exit = await run(
    Effect.gen(function* bothAtOnce() {
      yield* registerServiceLive.handler(service).pipe(as(OWNER));
      const signIns = yield* AmazonSignIns;
      const one = yield* signIns.begin(service, "us");
      const two = yield* signIns.begin(service, "home");
      const ends = yield* Effect.all([settled(one), settled(two)], {
        concurrency: "unbounded",
      });
      return {
        ends: new Set(ends.map((last) => last?._tag)),
        kept: (yield* accountsOf(SERVICE)).length,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { ends: new Set(["Done", "Failed"]), kept: 1 });
});

test("the start page sends the person to the code and Amazon's page, with nothing to type", async () => {
  const { run, service, stand } = await setUp();
  stand.pending = 1;
  const exit = await run(
    Effect.gen(function* page() {
      yield* registerServiceLive.handler(service).pipe(as(OWNER));
      // A link from another site is shown first, and asks Amazon for nothing.
      const linked = yield* startPageLive.handler({
        headers: { "sec-fetch-site": "cross-site" },
        query_params: { account: "us", service: SERVICE },
      });
      // So is a POST from another site's form, and one that does not say where it came from:
      // fetch metadata alone is not connect's own page.
      const postedElsewhere = yield* startPageLive.handler({
        headers: {
          origin: "https://elsewhere.example.com",
          "sec-fetch-site": "cross-site",
        },
        method: "POST",
        query_params: { account: "us", service: SERVICE },
      });
      const postedUnsaid = yield* startPageLive.handler({
        headers: { "sec-fetch-site": "same-origin" },
        method: "POST",
        query_params: { account: "us", service: SERVICE },
      });
      const pairsAfterLink = stand.codePairs.length;
      const started = yield* startPageLive.handler({
        ...POSTED,
        query_params: { account: "us", service: SERVICE },
      });
      // Starting again while the code waits shows the same one, and asks for no new device.
      const again = yield* startPageLive.handler({
        ...POSTED,
        query_params: { account: "us", service: SERVICE },
      });
      const location = started.headers.location ?? "";
      const waiting = yield* startPageLive.handler({
        headers: {},
        query_params: Object.fromEntries(new URL(location).searchParams),
      });
      return {
        again,
        linked,
        location,
        pairsAfterLink,
        postedElsewhere,
        postedUnsaid,
        started,
        waiting,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const {
    again,
    linked,
    location,
    pairsAfterLink,
    postedElsewhere,
    postedUnsaid,
    started,
    waiting,
  } = exit.value;
  assert.equal(linked.status_code, 200);
  assert.match(postedElsewhere.body, /Continue to https:\/\/www\.amazon\.com/u);
  assert.match(postedUnsaid.body, /Continue to https:\/\/www\.amazon\.com/u);
  assert.match(linked.body, /Continue to https:\/\/www\.amazon\.com/u);
  assert.equal(pairsAfterLink, 0);
  assert.equal(started.status_code, 302);
  assert.match(location, /[?&]amazon=/u);
  assert.equal(again.headers.location, location);
  assert.equal(stand.codePairs.length, 1);
  assert.equal(waiting.status_code, 200);
  assert.ok(waiting.body.includes(PUBLIC_CODE));
  assert.ok(waiting.body.includes("https://www.amazon.com/a/code"));
  assert.match(waiting.body, /Waiting for Amazon/u);
  assert.ok(!waiting.body.includes("<input"), "nothing is typed here");
  assert.ok(!waiting.body.includes(PRIVATE_CODE));
});

test("no function answers the device's refresh token, ADP token, private key or access token", async () => {
  const { run, service, stand, world } = await setUp();
  const exit = await run(
    Effect.gen(function* answers() {
      yield* signIn(service);
      return [
        yield* listAccountsLive.handler({}),
        yield* getAccountLive.handler({ service: SERVICE }),
        yield* checkAccountLive.handler({ service: SERVICE }),
        yield* requestLive.handler(read()),
        yield* accountDeviceLive.handler({ service: SERVICE }).pipe(as(OWNER)),
      ];
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const answered = JSON.stringify([exit.value, world.events]);
  assert.ok(stand.tokens.length > 0);
  for (const secret of [
    REFRESH_TOKEN,
    ADP_TOKEN,
    PRIVATE_KEY,
    ...stand.tokens,
  ]) {
    assert.ok(!answered.includes(secret), "a secret came back");
  }
});

test("requests carry the access token in the description's header, renewed at /auth/token when near its end or refused", async () => {
  const { run, service, stand } = await setUp();
  // Shorter than renew_ahead_seconds: the first request renews before it goes.
  stand.lifetime = "60";
  const exit = await run(
    Effect.gen(function* renewing() {
      yield* signIn(service);
      const first = yield* requestLive.handler(read());
      const afterFirst = stand.renewals.length;
      const usedFirst = stand.lastToken;
      // Amazon stops taking the token: connect renews it once and asks again.
      for (const token of stand.tokens) {
        stand.deadTokens.add(token);
      }
      const second = yield* requestLive.handler(read());
      return { afterFirst, first, second, usedFirst };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { afterFirst, first, second, usedFirst } = exit.value;
  assert.equal(first.status, 200);
  assert.equal(afterFirst, 1, "renewed before the first request");
  assert.equal(usedFirst, stand.tokens[1]);
  assert.equal(second.status, 200);
  assert.equal(stand.renewals.length, 2);
  assert.equal(stand.lastToken, stand.tokens.at(-1));
  assert.deepEqual(stand.renewals[0], {
    app_name: "Audible",
    app_version: "4.60",
    requested_token_type: "access_token",
    source_token: REFRESH_TOKEN,
    source_token_type: "refresh_token",
  });
});

test("a device removed elsewhere makes the account need a sign-in, once, with no renewal loop", async () => {
  const { run, service, stand, world } = await setUp();
  const exit = await run(
    Effect.gen(function* removedElsewhere() {
      yield* signIn(service);
      // The device was removed in Amazon's device list: its tokens stop working, and Amazon
      // refuses to renew it.
      for (const token of stand.tokens) {
        stand.deadTokens.add(token);
      }
      stand.refuseRenewal = {
        body: {
          response: {
            error: { code: "InvalidToken", message: "Token is invalid" },
          },
        },
        status: 400,
      };
      const first = yield* requestLive.handler(read()).pipe(Effect.exit);
      const renewals = stand.renewals.length;
      const second = yield* requestLive.handler(read()).pipe(Effect.exit);
      const record = yield* storedAccount({ account: "us", service: SERVICE });
      return { first, record, renewals, second };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, record, renewals, second } = exit.value;
  const refusal = failure(first);
  assert.equal(refusal._tag, "SignInRequired");
  assert.match(refusal.message, /removed at Amazon/u);
  assert.equal(failure(second)._tag, "SignInRequired");
  // The second call asked Amazon nothing: the account waits for the person.
  assert.equal(stand.renewals.length, renewals);
  assert.equal(renewals, 1);
  assert.ok(Option.isSome(record));
  assert.equal(record.value.status, "needs_sign_in");
  assert.equal(
    world.events.filter((event) => event.status === "needs_sign_in").length,
    1
  );
});

test("a 403 of Amazon's that names no error leaves the account as it is, and asks Amazon no more for now", async () => {
  const { run, service, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* passing() {
      yield* signIn(service);
      for (const token of stand.tokens) {
        stand.deadTokens.add(token);
      }
      stand.refuseRenewal = { body: {}, status: 403 };
      const first = yield* requestLive.handler(read()).pipe(Effect.exit);
      const second = yield* requestLive.handler(read()).pipe(Effect.exit);
      const record = yield* storedAccount({ account: "us", service: SERVICE });
      return { first, record, second };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, record, second } = exit.value;
  assert.equal(failure(first)._tag, "ServiceUnavailable");
  assert.equal(failure(second)._tag, "ServiceUnavailable");
  assert.equal(stand.renewals.length, 1);
  assert.ok(Option.isSome(record));
  assert.equal(record.value.status, "connected");
});

const named = (code: string) => ({ response: { error: { code } } });

test.each([
  [400, {}, "connected"],
  [404, {}, "connected"],
  [408, {}, "connected"],
  [429, {}, "connected"],
  [400, named("Throttled"), "connected"],
  [400, named("InvalidValue"), "connected"],
  [401, {}, "needs_sign_in"],
  [400, named("InvalidToken"), "needs_sign_in"],
  [403, named("InvalidToken"), "needs_sign_in"],
  [400, { error: "invalid_grant" }, "needs_sign_in"],
] as const)(
  "Amazon answering a renewal with %s %j leaves the account %s: only a 401 or an error that says so ends it",
  async (status, body, stands) => {
    const { run, service, stand } = await setUp();
    const exit = await run(
      Effect.gen(function* answered() {
        yield* signIn(service);
        for (const token of stand.tokens) {
          stand.deadTokens.add(token);
        }
        stand.refuseRenewal = { body, status };
        const asked = yield* requestLive.handler(read()).pipe(Effect.exit);
        const record = yield* storedAccount({
          account: "us",
          service: SERVICE,
        });
        return { asked, record };
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    const { asked, record } = exit.value;
    assert.equal(
      failure(asked)._tag,
      stands === "connected" ? "ServiceUnavailable" : "SignInRequired"
    );
    assert.ok(Option.isSome(record));
    assert.equal(record.value.status, stands);
  }
);

test("removing the account removes this device at Amazon, and forgets it here when Amazon does not answer", async () => {
  const { run, service, stand } = await setUp();
  const removedOnce = createLogger();
  const removedFailing = createLogger();
  const exit = await run(
    Effect.gen(function* removing() {
      yield* signIn(service, "us");
      yield* removeAccountLive
        .handler({ account: "us", service: SERVICE })
        .pipe(Effect.provideService(EvlogLogger, removedOnce));
      const gone = yield* storedAccount({ account: "us", service: SERVICE });
      const stored = yield* (yield* TokenStore).read(tokenName(SERVICE, "us"));
      return { gone, stored };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isNone(exit.value.gone));
  // Its own grant is taken back: what is left under the name is no grant.
  assert.equal(
    exit.value.stored.pipe(Option.map(Redacted.value), Option.getOrUndefined),
    DISCARDED
  );
  assert.equal(stand.deregisters.length, 1);
  assert.deepEqual(stand.deregisters[0]?.body, {
    deregister_all_existing_accounts: false,
  });
  assert.ok(stand.tokens.includes(stand.deregisters[0]?.token ?? ""));
  assert.deepEqual(removedOnce.getContext().connect, {
    account: "us",
    deregistered: "deregistered",
    service: SERVICE,
  });

  // Amazon does not answer: the account goes all the same, and the wide event says so.
  const again = await setUp();
  again.stand.deregisterFails = true;
  const failing = await again.run(
    Effect.gen(function* removingAnyway() {
      yield* signIn(again.service, "us");
      yield* removeAccountLive
        .handler({ account: "us", service: SERVICE })
        .pipe(Effect.provideService(EvlogLogger, removedFailing));
      return yield* storedAccount({ account: "us", service: SERVICE });
    })
  );
  assert.ok(Exit.isSuccess(failing), String(failing));
  assert.ok(Option.isNone(failing.value));
  assert.equal(again.stand.deregisters.length, 1);
  assert.deepEqual(removedFailing.getContext().connect, {
    account: "us",
    deregistered: "failed",
    service: SERVICE,
  });
});

test("removing an account whose renewal Amazon refuses forgets it without announcing a sign-in first", async () => {
  const { run, service, stand, world } = await setUp();
  // Due for renewal at once, and Amazon refuses to renew it.
  stand.lifetime = "60";
  const exit = await run(
    Effect.gen(function* removing() {
      yield* signIn(service);
      stand.refuseRenewal = { body: { error: "invalid_grant" }, status: 400 };
      yield* removeAccountLive.handler({ account: "us", service: SERVICE });
      return yield* storedAccount({ account: "us", service: SERVICE });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isNone(exit.value));
  // No working token, so nothing was sent to deregister, and nobody was told to sign in.
  assert.equal(stand.deregisters.length, 0);
  assert.deepEqual(
    world.events.map((event) => event.status),
    ["connected", "removed"]
  );
});

test("a request goes only to a listed store, and any other site is refused before a token is added", async () => {
  const { run, service, stand } = await setUp();
  const other = stand.host.replace("127.0.0.1", "localhost");
  const exit = await run(
    Effect.gen(function* stores() {
      yield* signIn(service);
      const listed = yield* requestLive.handler({ ...read(), site: other });
      const before = stand.seen.length;
      const renewals = stand.renewals.length;
      const refused = yield* Effect.all(
        [
          "api.audible.de",
          "evil.example.com",
          `${stand.host}@evil.example.com`,
        ].map((site) =>
          requestLive.handler({ ...read(), site }).pipe(Effect.exit)
        )
      );
      return { before, listed, refused, renewals };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { before, listed, refused, renewals } = exit.value;
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body, { host: other, items: [] });
  for (const each of refused) {
    const why = failure(each);
    assert.equal(why._tag, "RequestRefused");
    assert.match(why.message, /sends requests only to/u);
  }
  // Nothing went anywhere for the refused ones, and no token was renewed for them.
  assert.equal(stand.seen.length, before);
  assert.equal(stand.renewals.length, renewals);
});

test("a site is refused for a service that does not sign in as an Amazon device", async () => {
  const { run } = await setUp();
  const notes: Service = {
    api: { base_url: "https://api.notes.example.com" },
    auth: { in: "header", name: "x-api-key", type: "api_key" },
    id: "notes",
    name: "Notes",
  };
  const exit = await run(
    Effect.gen(function* keyed() {
      yield* registerServiceLive.handler(notes).pipe(as("notes"));
      return yield* requestLive
        .handler({
          method: "GET",
          path: "/v1/notes",
          service: "notes",
          site: "api.notes.example.com",
        })
        .pipe(Effect.exit);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(failure(exit.value).message, /takes no site/u);
});

test("Amazon's customer id leaves connect only through the owner's device read: every other answer has its opaque id", async () => {
  const { run, service, world } = await setUp();
  const opaque = createHash("sha256")
    .update(`connect/account-identity/v1\u0000${CUSTOMER_ID}`)
    .digest("hex");
  const exit = await run(
    Effect.gen(function* answers() {
      yield* signIn(service);
      /** Everything an account leaves connect in: its functions, the kit, the page's data. */
      const everyAnswer = Effect.gen(function* everyAnswer() {
        return {
          checked: yield* checkAccountLive.handler({ service: SERVICE }),
          got: yield* getAccountLive.handler({ service: SERVICE }),
          kit: yield* defineService(service)
            .find()
            .pipe(Effect.provide(serve(getAccountLive))),
          labelled: yield* labelAccountLive.handler({
            account: "us",
            labels: ["books"],
            service: SERVICE,
          }),
          listed: yield* listAccountsLive.handler({}),
          services: yield* listServicesLive.handler({}),
        };
      });
      const signedIn = yield* everyAnswer;
      // As a connect from before might write it back: Amazon's name in the stored record.
      const record = yield* storedAccount({ account: "us", service: SERVICE });
      if (Option.isSome(record)) {
        yield* updateAccount(record.value, (current) => ({
          ...current,
          identity: { id: opaque, name: CUSTOMER_NAME },
        }));
      }
      const writtenBack = yield* everyAnswer;
      const device = yield* accountDeviceLive
        .handler({ service: SERVICE })
        .pipe(as(OWNER));
      const kept = yield* storedAccount({ account: "us", service: SERVICE });
      return { device, kept, signedIn, writtenBack };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { device, kept, signedIn, writtenBack } = exit.value;
  for (const answers of [signedIn, writtenBack]) {
    const said = JSON.stringify([answers, world.events]);
    assert.ok(!said.includes(CUSTOMER_ID), "the customer id left connect");
    assert.ok(!said.includes(CUSTOMER_NAME), "Amazon's name left connect");
    // The name is the account's own, worked out every time, never the one stored.
    assert.equal(answers.got.identity?.name, "Amazon account");
    assert.equal(answers.kit.identity.name, "Amazon account");
    assert.equal(answers.got.identity?.id, opaque);
    assert.equal(answers.kit.identity.id, opaque);
    assert.ok(
      answers.listed.accounts.every((one) => one.identity?.id === opaque)
    );
  }
  // What is stored is the opaque id too; the owner's device read answers the customer id from
  // the grant.
  assert.ok(Option.isSome(kept));
  assert.equal(kept.value.identity.id, opaque);
  // Amazon's name written back is gone from state once the account was used.
  assert.equal(kept.value.identity.name, "Amazon account");
  assert.equal(device.customer_id, CUSTOMER_ID);
});

test("connect::accounts::device answers the service's own worker the device facts, and refuses anyone else", async () => {
  const { run, service } = await setUp();
  const exit = await run(
    Effect.gen(function* device() {
      yield* signIn(service);
      const owner = yield* accountDeviceLive
        .handler({ service: SERVICE })
        .pipe(as(OWNER));
      const other = yield* accountDeviceLive
        .handler({ service: SERVICE })
        .pipe(as("someone-else"), Effect.exit);
      const unnamed = yield* accountDeviceLive
        .handler({ service: SERVICE })
        .pipe(Effect.exit);
      const record = yield* storedAccount({ account: "us", service: SERVICE });
      return { other, owner, record, unnamed };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { other, owner, record, unnamed } = exit.value;
  assert.deepEqual(Object.keys(owner).toSorted(), [
    "customer_id",
    "device_serial_number",
    "device_type",
  ]);
  assert.equal(owner.customer_id, CUSTOMER_ID);
  assert.equal(owner.device_type, "A2CZJZGLK2JJVM");
  assert.match(owner.device_serial_number, /^[A-Za-z0-9]{40}$/u);
  // The facts come from the grant: the record keeps no client_id, the hex of the serial and type.
  assert.ok(Option.isSome(record));
  assert.equal(record.value.client_id, undefined);
  assert.equal(failure(other)._tag, "NotOwner");
  assert.equal(failure(unnamed)._tag, "NotOwner");
});

test("a renewal link of a device sign-in for an account that does not have it is refused before Amazon is asked", async () => {
  const { run, service, stand } = await setUp();
  stand.pending = 1;
  const exit = await run(
    Effect.gen(function* renewal() {
      yield* registerServiceLive.handler(service).pipe(as(OWNER));
      return yield* startPageLive.handler({
        ...POSTED,
        query_params: { account: "nobody", again: "1", service: SERVICE },
      });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status_code, 400);
  assert.ok(exit.value.body.includes("renews only what"), exit.value.body);
  // Amazon was asked for no code.
  assert.equal(stand.codePairs.length, 0);
});

test("a renewal whose account was removed while its code waited makes no account again", async () => {
  const { run, service, stand } = await setUp();
  stand.pending = 1;
  const exit = await run(
    Effect.gen(function* removedMeanwhile() {
      yield* signIn(service);
      const record = yield* storedAccount({ account: "us", service: SERVICE });
      assert.ok(Option.isSome(record));
      // Signed in again; the account is removed before Amazon answers.
      stand.pending = 1;
      const signIns = yield* AmazonSignIns;
      const id = yield* signIns.begin(service, "us", false, true);
      yield* deleteAccount(record.value);
      const last = yield* settled(id);
      const after = yield* storedAccount({ account: "us", service: SERVICE });
      return { after, last };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(
    exit.value.last?._tag,
    "Failed",
    JSON.stringify(exit.value.last)
  );
  assert.ok(Option.isNone(exit.value.after), "the account is not made again");
});

test("a renewal and a sign-in that may make the account never share a waiting code", async () => {
  const { run, service, stand } = await setUp();
  stand.pending = 1;
  const exit = await run(
    Effect.gen(function* separate() {
      yield* signIn(service);
      // Both wait at Amazon for the person.
      stand.pending = 100;
      const signIns = yield* AmazonSignIns;
      const plain = yield* signIns.begin(service, "us");
      const plainAgain = yield* signIns.begin(service, "us");
      const renewal = yield* signIns.begin(service, "us", false, true);
      return { plain, plainAgain, renewal };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { plain, plainAgain, renewal } = exit.value;
  assert.equal(
    plainAgain,
    plain,
    "starting again shows the code already waiting"
  );
  assert.notEqual(renewal, plain);
});

/** Connect `us`, then sign it in again with `race` set before Amazon registers the device again. */
const renewedWhile = async (
  race: (world: World) => void,
  { run, service, stand, world }: Awaited<ReturnType<typeof setUp>>
) => {
  stand.pending = 1;
  return await run(
    Effect.gen(function* renewal() {
      yield* signIn(service);
      stand.pending = 1;
      const signIns = yield* AmazonSignIns;
      const id = yield* signIns.begin(service, "us", false, true);
      // After the membership check, between the token's write and the record's.
      race(world);
      const last = yield* settled(id);
      const after = yield* storedAccount({ account: "us", service: SERVICE });
      return { after, last };
    })
  );
};

test("a renewal whose account is removed while its device is saved makes none again, and keeps no token", async () => {
  const set = await setUp();
  const exit = await renewedWhile((world) => {
    removedAtTokenWrite(world, SERVICE, "us");
  }, set);
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, last } = exit.value;
  assert.ok(last?._tag === "Failed", JSON.stringify(last));
  assert.match(
    last.reason,
    /changed while this account was being signed in again/u
  );
  assert.ok(Option.isNone(after), "the account is not made again");
  // Its write was taken back, and only that: no grant is left under the name.
  assert.equal(set.world.secrets.get(tokenName(SERVICE, "us")), DISCARDED);
});

test("a renewal whose account's service is turned off while its device is saved puts nothing back, and asks for a sign-in", async () => {
  const set = await setUp();
  const exit = await renewedWhile((world) => {
    narrowedAtTokenWrite(world, SERVICE, "us", SERVICE);
  }, set);
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, last } = exit.value;
  assert.ok(last?._tag === "Failed", JSON.stringify(last));
  assert.match(
    last.reason,
    /changed while this account was being signed in again/u
  );
  assert.ok(Option.isSome(after));
  assert.deepEqual(after.value.on, {});
  assert.equal(after.value.status, "needs_sign_in");
  // Its write was taken back, and only that: no grant is left under the name.
  assert.equal(set.world.secrets.get(tokenName(SERVICE, "us")), DISCARDED);
});

test("a renewal of an Amazon account none of whose stores is offered any more is refused before Amazon is asked", async () => {
  const { run, service, stand } = await setUp();
  stand.pending = 1;
  // The description offers stores now that the account was never connected for.
  const { auth } = service;
  assert.ok(auth.type === "amazon_device");
  const moved: Service = {
    ...service,
    auth: { ...auth, sites: ["elsewhere.example"] },
  };
  const exit = await run(
    Effect.gen(function* noStoreLeft() {
      yield* signIn(service);
      const asked = stand.seen.length;
      const refused = yield* Effect.flip(
        (yield* AmazonSignIns).begin(moved, "us", false, true)
      );
      return { asked, refused };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { asked, refused } = exit.value;
  assert.equal(refused._tag, "SignInFailed");
  assert.equal(refused.said?.id, "sign-in.renew-no-store");
  assert.equal(stand.seen.length, asked, "Amazon was asked nothing");
});

test("an Amazon renewal whose account's stores are no longer offered when it saves keeps nothing", async () => {
  const set = await setUp();
  const exit = await renewedWhile((world) => {
    world.changeAccount(SERVICE, "us", (record) => ({
      ...record,
      sites: ["elsewhere.example"],
    }));
  }, set);
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { last } = exit.value;
  assert.ok(last?._tag === "Failed", JSON.stringify(last));
  assert.match(last.reason, /None of the stores this/u);
});

/** The account removed and made again under its name by another sign-in, with its own grant. */
const madeAgainUnder = (world: World, service: string, account: string) => {
  world.changeAccount(service, account, (record) => ({
    ...record,
    account_id: "made-again",
    connected_at: "2026-01-01T00:00:00.000Z",
  }));
  const name = tokenName(service, account);
  const GrantJson = Schema.fromJsonString(Grant);
  const grant = Schema.decodeUnknownSync(GrantJson)(world.secrets.get(name));
  world.secrets.set(
    name,
    Schema.encodeSync(GrantJson)({ ...grant, account_id: "made-again" })
  );
};

test("an Amazon renewal whose account is made again while its code waits renews none", async () => {
  const set = await setUp();
  const exit = await renewedWhile((world) => {
    madeAgainUnder(world, SERVICE, "us");
  }, set);
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, last } = exit.value;
  assert.ok(last?._tag === "Failed", JSON.stringify(last));
  assert.match(
    last.reason,
    /changed while this account was being signed in again/u
  );
  assert.ok(Option.isSome(after));
  assert.equal(after.value.account_id, "made-again");
});

test("an Amazon renewal whose stores go between its grant and its record keeps nothing", async () => {
  const set = await setUp();
  const exit = await renewedWhile((world) => {
    world.afterWrite = (written) => {
      if (written === tokenName(SERVICE, "us")) {
        world.afterWrite = undefined;
        world.changeAccount(SERVICE, "us", (record) => ({
          ...record,
          sites: ["elsewhere.example"],
        }));
      }
    };
  }, set);
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, last } = exit.value;
  assert.ok(last?._tag === "Failed", JSON.stringify(last));
  assert.ok(Option.isSome(after));
  assert.deepEqual(after.value.sites, ["elsewhere.example"]);
});

test("an Amazon account from before ids is given its id when a renewal of it begins", async () => {
  const { run, service, stand, world } = await setUp();
  stand.pending = 1;
  const exit = await run(
    Effect.gen(function* olderAccount() {
      yield* signIn(service);
      world.changeAccount(SERVICE, "us", (record) => {
        const { account_id: _id, ...older } = record;
        return older;
      });
      stand.pending = 100;
      yield* (yield* AmazonSignIns).begin(service, "us", false, true);
      return yield* storedAccount({ account: "us", service: SERVICE });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isSome(exit.value));
  assert.ok(exit.value.value.account_id !== undefined);
});

for (const duplicate of [false, true]) {
  test(`the Amazon registration reports ${duplicate ? "a duplicate account" : "success"} to the original link`, async () => {
    const { run, service, stand } = await setUp();
    stand.pending = 0;
    const result = await run(
      Effect.gen(function* registrationStatus() {
        yield* registerServiceLive.handler(service).pipe(as(OWNER));
        if (duplicate) {
          yield* signIn(service, "first");
        }
        const { attempt, page } = yield* posted({
          service: service.id,
          account: "us",
        });
        yield* expectWaiting(attempt, service.id);
        const amazon = new URL(page.headers?.location ?? "").searchParams.get(
          "amazon"
        );
        assert.ok(amazon !== null);
        yield* settled(amazon);
        yield* expectEnded(
          attempt,
          service.id,
          duplicate
            ? { key: "amazon-sign-in.already-connected" }
            : { account: "us" }
        );
      })
    );
    assert.ok(Exit.isSuccess(result), String(result));
  });
}
