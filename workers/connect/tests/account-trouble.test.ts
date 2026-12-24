// What connect says by name of an account's trouble (`trouble`), and when: an app whose client secret
// is gone, a store that lets connect read nothing, an access the service doesn't allow. When an open
// page is told of what a request found. And what an account from before connect kept the time of its
// last proof keeps of it, whatever goes wrong first.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { checkFirst, checkNow, retryChecks } from "../src/check.ts";
import { checksFinished } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { nextFirstCheck } from "../src/first-checks.ts";
import { requestLive } from "../src/functions.ts";
import {
  keepClientSecretLive,
  updateClientLive,
} from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { SignIns } from "../src/sign-in.ts";
import { keyName, tokenName } from "../src/token-store.ts";
import { clientId } from "./id-token-provider.ts";
import { paste, row, search, signIn, signsIn, stage } from "./proof-stage.ts";
import type { Reply } from "./proof-stage.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A stage that counts how often an open page is told to read its rows again. */
const counted = () => {
  const told = { times: 0 };
  const made = stage(({ functionId }, proceed) => {
    if (functionId !== checksFinished.id) {
      return proceed;
    }
    told.times += 1;
    return Effect.succeed({});
  });
  return { ...made, told };
};

const use = (service = signsIn) =>
  requestLive
    .handler({ method: "GET", path: "/v1/thing", service: service.id })
    .pipe(
      Effect.match({
        onFailure: ({ _tag }) => _tag,
        onSuccess: ({ status }) => String(status),
      })
    );

const giveSecret = keepClientSecretLive.handler({
  client_id: clientId,
  secret: "made-up-client-secret",
  service: signsIn.id,
});

/** Signs in with an app that has a client secret. */
const signInWithApp = Effect.gen(function* signsInWithApp() {
  yield* services.set(signsIn.id, signsIn);
  yield* giveSecret;
  const signIns = yield* SignIns;
  const url = yield* signIns.begin(signsIn, "main");
  const state = new URL(url).searchParams.get("state") ?? "";
  return (yield* signIns.finish({ code: "example", state })).record;
});

const stands = row.pipe(
  Effect.map(({ proof, status, trouble }) => [status, proof, trouble])
);

/** The name the app's client secret is kept under. */
const secretName = ({ world }: ReturnType<typeof counted>): string => {
  const [name] =
    [...world.secrets].find(([, value]) => value === "made-up-client-secret") ??
    assert.fail("no client secret is kept");
  return name;
};

const deleteSecret = (made: ReturnType<typeof counted>) =>
  Effect.sync(() => {
    made.world.secrets.delete(secretName(made));
  });
const keptForAnother = (made: ReturnType<typeof counted>) =>
  call(stateSet, {
    key: secretName(made),
    scope: "connect.key-bindings",
    value: {
      origins: ["https://accounts.example.net"],
      purpose: "client",
      service: signsIn.id,
    },
  }).pipe(Effect.asVoid);
const LOSES = {
  "is not in the store any more": deleteSecret,
  "was not kept for this app": keptForAnother,
} satisfies Readonly<
  Record<string, typeof deleteSecret | typeof keptForAnother>
>;

test.each(Object.entries(LOSES))(
  "an app's client secret that %s: the account works until its token ends, then is an error until the secret is given again",
  async (_name, lose) => {
    const made = counted();
    const { answers, asked, run, told, tokensAsked } = made;
    answers.tokenLasts = 3600;
    await run(
      Effect.gen(function* lost() {
        yield* checkFirst(yield* signInWithApp);
        yield* lose(made);
        // A minute before its token ends, when a request wants a new one.
        yield* TestClock.adjust("59 minutes");
        const before = tokensAsked();
        told.times = 0;
        assert.equal(yield* use(), "200");
        const works = ["connected", "proved", "app_secret_missing"];
        assert.deepEqual(yield* stands, works);
        assert.equal(told.times, 1, "an open page is told");
        const stored = findAccount(signsIn.id, "main");
        const noted = yield* stored;
        yield* TestClock.adjust("10 seconds");
        assert.equal(yield* use(), "200");
        assert.deepEqual(yield* stored, noted, "nothing is written anew");
        yield* checkNow(noted);
        assert.deepEqual(yield* stands, works);
        assert.equal(told.times, 1, "once, not for each request");
        // By itself, as soon as the token has ended.
        yield* TestClock.adjust("50 seconds");
        yield* retryChecks("timer");
        const over = ["connected", "refused", "app_secret_missing"];
        assert.deepEqual(yield* stands, over);
        // By then its token had gone through less than a minute before.
        assert.equal(
          (yield* row).proved_at,
          new Date((59 * 60 + 10) * 1000).toISOString()
        );
        assert.equal(yield* use(), "ServiceUnavailable");
        const red = yield* stored;
        yield* TestClock.adjust("30 minutes");
        yield* retryChecks("timer");
        assert.equal(yield* use(), "ServiceUnavailable");
        assert.deepEqual(yield* stored, red, "looked at again in an hour");
        assert.equal(tokensAsked(), before, "nobody was asked for a token");
        // Given again, it is checked at once, though its next look is an hour away.
        yield* giveSecret;
        asked.length = 0;
        yield* checkFirst(yield* nextFirstCheck);
        assert.equal(asked.length, 1);
        assert.deepEqual(yield* stands, ["connected", "proved", undefined]);
        assert.equal((yield* row).last_error, undefined);
        assert.equal(yield* use(), "200");
      })
    );
  }
);

test("a client secret given again renews an account also while its service can't be connected yet", async () => {
  const made = counted();
  made.answers.tokenLasts = 3600;
  await made.run(
    Effect.gen(function* notYet() {
      yield* checkFirst(yield* signInWithApp);
      yield* deleteSecret(made);
      yield* services.set(signsIn.id, {
        ...signsIn,
        connecting: { not_yet: "It takes no new sign-ins now." },
      });
      yield* TestClock.adjust("61 minutes");
      assert.equal(yield* use(), "ServiceUnavailable");
      const over = ["connected", "refused", "app_secret_missing"];
      assert.deepEqual(yield* stands, over);
      const { clients } = yield* listClientsLive.handler({});
      const ref = clients.find(
        (client) => client.client_id === clientId
      )?.client_ref;
      assert.ok(ref !== undefined);
      // As the form of the app on the page sends it.
      yield* updateClientLive.handler({
        client_ref: ref,
        secret: { pasted: "made-up-client-secret" },
        suite: signsIn.id,
      });
      yield* checkFirst(yield* nextFirstCheck);
      assert.deepEqual(yield* stands, ["connected", "proved", undefined]);
      assert.equal(yield* use(), "200");
    })
  );
});

test("a missing client secret is what is said of an account its service refused, once no token is left", async () => {
  const made = counted();
  const { answers, run } = made;
  answers.tokenLasts = 3600;
  await run(
    Effect.gen(function* both() {
      const record = yield* signInWithApp;
      answers.reply = { status: 403 };
      yield* checkFirst(record);
      yield* TestClock.adjust("5 minutes");
      yield* retryChecks("timer");
      yield* deleteSecret(made);
      yield* TestClock.adjust("54 minutes");
      yield* use();
      const refused = ["connected", "refused", "access_missing"];
      assert.deepEqual(yield* stands, refused);
      yield* TestClock.adjust("1 minute");
      yield* use();
      assert.deepEqual(yield* stands, [
        "connected",
        "refused",
        "app_secret_missing",
      ]);
    })
  );
});

test("requests write nothing anew while the secret is missing, also for an account whose check they once outweighed", async () => {
  const made = counted();
  const { answers, run } = made;
  answers.tokenLasts = 3600;
  await run(
    Effect.gen(function* outweighed() {
      yield* checkFirst(yield* signInWithApp);
      const stored = findAccount(signsIn.id, "main");
      answers.checks = { status: 403 };
      yield* checkNow(yield* stored);
      yield* use();
      assert.notEqual((yield* stored).overruled_at, undefined);
      yield* deleteSecret(made);
      yield* TestClock.adjust("59 minutes");
      yield* use();
      const noted = yield* stored;
      assert.equal((yield* row).trouble, "app_secret_missing");
      yield* TestClock.adjust("10 seconds");
      assert.equal(yield* use(), "200");
      assert.deepEqual(yield* stored, noted);
    })
  );
});

test("an account whose token lasts for days without its app's secret is not looked at every minute", async () => {
  const made = counted();
  const { answers, asked, run } = made;
  answers.tokenLasts = 10 * 24 * 3600;
  await run(
    Effect.gen(function* rested() {
      yield* checkFirst(yield* signInWithApp);
      yield* deleteSecret(made);
      // Its refresh token has rested for a week, so a check wants to use it.
      yield* TestClock.adjust("169 hours");
      yield* checkNow(yield* findAccount(signsIn.id, "main"));
      const works = ["connected", "proved", "app_secret_missing"];
      assert.deepEqual(yield* stands, works);
      asked.length = 0;
      yield* TestClock.adjust("1 minute");
      yield* retryChecks("timer");
      assert.deepEqual(asked, []);
      assert.deepEqual(yield* stands, works);
    })
  );
});

test("a client secret given again before the token ends takes the trouble back at once", async () => {
  const made = counted();
  made.answers.tokenLasts = 3600;
  await made.run(
    Effect.gen(function* inTime() {
      yield* checkFirst(yield* signInWithApp);
      yield* deleteSecret(made);
      yield* TestClock.adjust("59 minutes");
      yield* use();
      assert.equal((yield* row).trouble, "app_secret_missing");
      yield* giveSecret;
      yield* nextFirstCheck;
      assert.deepEqual(yield* stands, ["connected", "proved", undefined]);
    })
  );
});

test.each(["sign-in", "key"] as const)(
  "a store that doesn't let connect read a %s is said by name, and never makes it an error",
  async (kind) => {
    const { asked, run, world } = counted();
    const { account, service } = await run(
      Effect.gen(function* connected() {
        yield* kind === "key" ? paste(search) : signIn();
        const shown = yield* row;
        const record = yield* findAccount(shown.service, shown.account);
        yield* checkFirst(record);
        const name =
          record.secret === undefined
            ? tokenName(record.service, record.account)
            : keyName(record.secret);
        world.forbidden.add(name ?? assert.fail("no name"));
        return record;
      })
    );
    asked.length = 0;
    // After a restart, so that nothing read before is remembered.
    await run(
      Effect.gen(function* denied() {
        for (let day = 0; day < 4; day += 1) {
          yield* TestClock.adjust("1 day");
          yield* checkNow(yield* findAccount(service, account));
          const now = yield* row;
          assert.deepEqual(
            [now.status, now.proof, now.trouble],
            ["connected", "unreachable", "saved_unreadable"]
          );
          assert.equal(now.proved_at, new Date(0).toISOString());
        }
        assert.deepEqual(asked, []);
      })
    );
  }
);

test("an access its service doesn't allow is said by name once it counts", async () => {
  const { answers, run } = counted();
  await run(
    Effect.gen(function* notAllowed() {
      const record = yield* signIn();
      answers.reply = { status: 403 };
      yield* checkFirst(record);
      assert.equal((yield* row).trouble, undefined);
      yield* TestClock.adjust("5 minutes");
      yield* retryChecks("timer");
      assert.deepEqual(yield* stands, [
        "connected",
        "refused",
        "access_missing",
      ]);
    })
  );
});

test("an open page is told once when a request finds that a sign-in's renewals keep failing, and once when they go through again", async () => {
  const { answers, run, told } = counted();
  answers.tokenLasts = 3600;
  await run(
    Effect.gen(function* byRequests() {
      yield* checkFirst(yield* signIn());
      yield* TestClock.adjust("2 hours");
      answers.tokenRefusal = { status: 403 };
      told.times = 0;
      yield* use();
      yield* use();
      assert.equal(told.times, 0, "a first refusal changes nothing it shows");
      yield* TestClock.adjust("5 minutes");
      yield* use();
      assert.deepEqual(yield* stands, [
        "connected",
        "refused",
        "renewal_refused",
      ]);
      assert.equal(told.times, 1);
      for (let each = 0; each < 5; each += 1) {
        yield* TestClock.adjust("5 minutes");
        yield* use();
      }
      assert.equal(told.times, 1);
      answers.tokenRefusal = undefined;
      yield* TestClock.adjust("5 minutes");
      yield* use();
      assert.equal((yield* row).trouble, undefined);
      assert.equal(told.times, 2);
    })
  );
});

/** A sign-in whose service says who is signed in: its check has always been that. */
const { check: _check, ...api } = signsIn.api;
const asksWho: OAuthService = {
  ...signsIn,
  api,
  identity: { id: "sub", name: "email", path: "/v1/me" },
};

/** An account as connect wrote it before it kept proved_at, last checked at a time. */
const fromBefore = (at: number) => (stored: AccountRecord) => {
  const { proved_at: _proved, used_at: _used, ...rest } = stored;
  return { ...rest, checked_at: new Date(at).toISOString() };
};

test.each<[string, { readonly check?: Reply; readonly token?: Reply }]>([
  ["a check its service has no answer for", { check: { status: 503 } }],
  ["a first refusal of a check", { check: { status: 403 } }],
  ["a renewal refused with a bare 403", { token: { status: 403 } }],
  [
    "a renewal refused with a 400 connect doesn't know",
    { token: { status: 400 } },
  ],
  ["a renewal nobody answers", { token: { thrown: "silent" } }],
])(
  "an account from before proved_at was kept says when it last worked after %s",
  async (_name, { check, token }) => {
    const { answers, run, world } = counted();
    answers.tokenLasts = 3600;
    answers.idToken = false;
    const person = { email: "person@example.com", sub: "user-42" };
    answers.reply = { body: person };
    await run(
      Effect.gen(function* updated() {
        yield* signIn(asksWho);
        yield* TestClock.adjust("61 days");
        world.changeAccount(asksWho.id, "main", fromBefore(60 * DAY));
        const day60 = new Date(60 * DAY).toISOString();
        assert.equal((yield* row).proved_at, day60);
        answers.tokenRefusal = token;
        answers.checks = check;
        for (let again = 0; again < 2; again += 1) {
          yield* token === undefined
            ? checkNow(yield* findAccount(asksWho.id, "main"))
            : use(asksWho);
          const after = yield* row;
          assert.equal(after.proof, "unreachable");
          assert.equal(after.proved_at, day60);
          yield* TestClock.adjust("1 minute");
        }
      })
    );
  }
);
