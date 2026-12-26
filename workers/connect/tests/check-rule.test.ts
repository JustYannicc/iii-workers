// When an account stops being called working. The rule: it goes red only when its service said no
// twice, some minutes apart, and nothing worked with it since. Read the tables, not the code: each
// line of STEPS is what happened to an account that worked, one thing after another, and how the
// account stands after each. Every line runs for every kind of check it names.
//
// Red is an error with a sentence. The sign-in or key is kept, connect asks again every hour where
// that is free, and the account is fine again by itself once something goes through. Only these end a
// sign-in or a key, so that the person has to give another, and each counts at once:
// - a 401 that was confirmed: by the service's own identity address, by a renewed token being refused
//   as well, or for a key by its own check, where that is free,
// - a token endpoint that answers a renewal with a 401, or names an error that ends a sign-in,
//   whatever the status: access_denied, expired_token, invalid_client, invalid_grant,
//   unauthorized_client, bad_refresh_token, bad_verification_code, invalid_code or
//   invalid_refresh_token (renewal-answer.ts's FINAL), or what a description says means the same
//   (auth.renewal_refused, as Twitch's message). AWS's invalid_request with a 400 ends one too, and
//   nothing AWS gives a KMS reason for does (identity-center.ts).
// A key whose service means it by another status (a feed's 404) ends at the second. So does one that
// worked and whose service has no check of its own to ask about a request's 401 (UNCHECKED).
// A 402 makes an account red at once: a service that says "pay" means it.
// Limits, outages, silence and a store connect may not read say nothing, however often.
import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { stateSwap } from "iii-effect/state";
import { test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { sendAs } from "../src/api.ts";
import { checkAll, checkNow, retryChecks } from "../src/check.ts";
import { isOAuth } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { tokenName } from "../src/token-store.ts";
import {
  CHECK,
  costly,
  paste,
  row,
  search,
  signIn,
  signsIn,
  stage,
} from "./proof-stage.ts";
import type { Reply } from "./proof-stage.ts";

/** How an account stands, as its row shows it. */
type Stands =
  /** Connected, checked now. */
  | "works"
  /** Still connected: "Couldn't check just now", with when it last worked. */
  | "quiet"
  /** Needs attention: its service refuses the account. */
  | "red"
  /** Needs attention: its service wants it paid for. */
  | "unpaid"
  /** Needs a new sign-in or key. */
  | "signed out";

/** What the check, or a request, is answered with. */
const ANSWERS = {
  "200": { body: { email: "person@example.com", id: "user-42", status: 0 } },
  "200 of another form": { body: { status: 601 } },
  "401": { status: 401 },
  "402": { status: 402 },
  "403": { status: 403 },
  "403, come back later": { headers: { "retry-after": "60" }, status: 403 },
  "403, none left": { headers: { "x-ratelimit-remaining": "0" }, status: 403 },
  "403 that ends it": { body: { error: "invalid_grant" }, status: 403 },
  "403 with a challenge that ends it": {
    body: { error: "invalid_grant" },
    headers: { "www-authenticate": 'Bearer realm="tokens"' },
    status: 403,
  },
  "403 whose challenge names what ends it": {
    headers: {
      "www-authenticate": 'Bearer realm="tokens", error="invalid_client"',
    },
    status: 403,
  },
  "400 of another kind": { body: { error: "Bad Request" }, status: 400 },
  "401 of another kind": { body: { error: "Unauthorized" }, status: 401 },
  "403 of another kind": { body: { error: "Forbidden" }, status: 403 },
  "404 of another kind": { body: { error: "Not Found" }, status: 404 },
  "408": { status: 408 },
  "400 that asks for patience": {
    body: { error: "temporarily_unavailable" },
    status: 400,
  },
  "400 that ends it": { body: { error: "invalid_grant" }, status: 400 },
  "404": { status: 404 },
  "429": { status: 429 },
  "503": { status: 503 },
  "no network here": { thrown: "offline" },
  "no answer": { thrown: "silent" },
} as const satisfies Record<string, Reply>;
type Answer = keyof typeof ANSWERS;

/** Minutes since the step before, what was done, what was answered, and how the account stands. */
type Step = readonly [
  after: number,
  did: "check" | "request" | "renewal",
  answer: Answer,
  stands: Stands,
];

const KINDS = {
  "a sign-in that asks who it is": {
    ...signsIn,
    api: { base_url: signsIn.api.base_url },
    identity: { id: "id", name: "email", path: "/v1/me" },
  },
  "a sign-in with a small read": signsIn,
  "a sign-in whose 401 is confirmed elsewhere": {
    ...signsIn,
    // Its check says in its body how it went, which its confirming address does not.
    api: {
      ...signsIn.api,
      check: { ...CHECK, accepted: { field: "status", values: ["0"] } },
    },
    identity: {
      from: "id_token",
      id: "sub",
      issuer: ["accounts.example.org", "accounts.example.com"],
      name: "email",
      confirm_url: "https://accounts.example.com/userinfo",
    },
  },
  "a key that asks who it is": {
    ...search,
    api: { base_url: search.api.base_url },
    identity: { id: "id", name: "email", path: "/v1/me" },
  },
  "a key with a small read": search,
  "a key whose check costs something": costly,
  "a key whose service answers failures with 200": {
    ...search,
    api: {
      ...search.api,
      check: { ...CHECK, accepted: { field: "status", values: ["0"] } },
    },
  },
  "a key whose service says 404 to one it does not know": {
    ...search,
    api: { ...search.api, check: { ...CHECK, refused: [404] } },
  },
  "a key only its owner reads": {
    ...search,
    auth: {
      in: "header",
      name: "x-api-key",
      read_by: "owner",
      type: "api_key",
    },
  },
} as const satisfies Record<string, Service>;
type Kind = keyof typeof KINDS;
const isKind = (name: string): name is Kind => Object.hasOwn(KINDS, name);
const EVERY = Object.keys(KINDS).filter(isKind);
const but = (...left: readonly Kind[]) =>
  EVERY.filter((kind) => !left.includes(kind));

const CONFIRMED = "a sign-in whose 401 is confirmed elsewhere";
const BY_STATUS = "a key whose service says 404 to one it does not know";
const IN_BODY = "a key whose service answers failures with 200";
const OWNERS = "a key only its owner reads";
const COSTLY = "a key whose check costs something";
const SIGN_INS = [
  "a sign-in that asks who it is",
  "a sign-in with a small read",
  CONFIRMED,
] as const;

interface Line {
  readonly kinds: readonly Kind[];
  readonly steps: readonly Step[];
  /** What a service's confirm_url answers. */
  readonly confirms?: Answer;
}

const STEPS = {
  "one 403 is only a first no, and the next answer clears it": {
    kinds: EVERY,
    steps: [
      [360, "check", "403", "quiet"],
      [5, "check", "200", "works"],
    ],
  },
  "a second 403, minutes later, counts": {
    kinds: but(OWNERS),
    steps: [
      [360, "check", "403", "quiet"],
      [5, "check", "403", "red"],
    ],
  },
  "a second 403 sooner is still the first": {
    kinds: but(OWNERS),
    steps: [
      [360, "check", "403", "quiet"],
      [1, "check", "403", "quiet"],
      [3, "check", "403", "quiet"],
      [1, "check", "403", "red"],
    ],
  },
  "what comes in between neither hurries nor restarts the wait": {
    kinds: but(OWNERS),
    steps: [
      [360, "check", "403", "quiet"],
      [1, "check", "no network here", "quiet"],
      [1, "check", "403", "quiet"],
      [1, "check", "503", "quiet"],
      [2, "check", "403", "red"],
    ],
  },
  "a key only its owner reads is sent once an hour, so its second no takes one":
    {
      kinds: [OWNERS],
      steps: [
        [360, "check", "403", "quiet"],
        [30, "check", "403", "quiet"],
        [30, "check", "403", "red"],
      ],
    },
  // A check that costs something is not made again within ten minutes of one that worked.
  "a request that works between two noes outweighs the check for a day, and then it starts over":
    {
      kinds: but(OWNERS, COSTLY),
      steps: [
        [360, "check", "403", "quiet"],
        [2, "request", "200", "works"],
        [3, "check", "403", "quiet"],
        [5, "check", "403", "quiet"],
        [1440, "check", "403", "quiet"],
        [5, "check", "403", "red"],
      ],
    },
  "a check that always refuses never outweighs requests that go on working": {
    kinds: but(OWNERS, COSTLY),
    steps: [
      [360, "check", "403", "quiet"],
      [5, "check", "403", "red"],
      [60, "request", "200", "works"],
      [360, "check", "403", "quiet"],
      [720, "request", "200", "works"],
      [720, "check", "403", "quiet"],
      [360, "request", "200", "works"],
      [1200, "check", "403", "quiet"],
      [5, "check", "403", "quiet"],
    ],
  },
  "a request that works takes a refusal back at once": {
    kinds: but(OWNERS),
    steps: [
      [360, "check", "403", "quiet"],
      [5, "check", "403", "red"],
      [1, "request", "200", "works"],
    ],
  },
  "a request that is refused, or not answered, takes nothing back": {
    kinds: but(OWNERS),
    steps: [
      [360, "check", "403", "quiet"],
      [5, "check", "403", "red"],
      [1, "request", "403", "red"],
      [1, "request", "503", "red"],
      [1, "request", "404", "red"],
    ],
  },
  "a check nobody answered takes no refusal back either": {
    kinds: but(OWNERS),
    steps: [
      [360, "check", "403", "quiet"],
      [5, "check", "403", "red"],
      [360, "check", "503", "red"],
      [360, "check", "no network here", "red"],
      [360, "check", "200", "works"],
    ],
  },
  "a service that limits its callers never refuses, however often": {
    kinds: EVERY,
    steps: [
      [360, "check", "403, come back later", "quiet"],
      [5, "check", "403, none left", "quiet"],
      [60, "check", "429", "quiet"],
      [60, "check", "403, come back later", "quiet"],
    ],
  },
  "a service that is away never refuses, however often": {
    kinds: EVERY,
    steps: [
      [360, "check", "503", "quiet"],
      [5, "check", "no answer", "quiet"],
      [60, "check", "no network here", "quiet"],
      [60, "check", "503", "quiet"],
    ],
  },
  "a 402 counts at once, and a request that works takes it back": {
    kinds: but(OWNERS),
    steps: [
      [360, "check", "402", "unpaid"],
      [1, "request", "200", "works"],
    ],
  },
  "a 402 stands while nobody answers": {
    kinds: EVERY,
    steps: [
      [360, "check", "402", "unpaid"],
      [360, "check", "503", "unpaid"],
      [360, "check", "200", "works"],
    ],
  },
  "a renewal that fails or works takes neither refusal back": {
    kinds: SIGN_INS,
    steps: [
      [360, "check", "402", "unpaid"],
      [360, "renewal", "503", "unpaid"],
      [360, "renewal", "200", "unpaid"],
      [360, "check", "403", "unpaid"],
      [1, "renewal", "503", "unpaid"],
      [4, "check", "403", "red"],
      [360, "renewal", "503", "red"],
      [360, "renewal", "200", "red"],
    ],
  },
  "a renewal answered with a bare 403 is only a first no, and the next one that works clears it":
    {
      kinds: SIGN_INS,
      steps: [
        [360, "renewal", "403", "quiet"],
        [5, "renewal", "200", "works"],
        [360, "renewal", "403", "quiet"],
      ],
    },
  "a second bare 403 to a renewal, five minutes from the first, counts, and the next renewal that works mends it":
    {
      kinds: SIGN_INS,
      steps: [
        [360, "renewal", "403", "quiet"],
        [1, "renewal", "403", "quiet"],
        [3, "renewal", "403 of another kind", "quiet"],
        [1, "renewal", "403", "red"],
        [60, "renewal", "403", "red"],
        [60, "renewal", "503", "red"],
        [60, "renewal", "200", "works"],
      ],
    },
  "what comes in between two bare 403s to a renewal counts for neither": {
    kinds: SIGN_INS,
    steps: [
      [360, "renewal", "403", "quiet"],
      [5, "renewal", "503", "quiet"],
      [60, "renewal", "403, come back later", "quiet"],
      [60, "renewal", "403", "red"],
    ],
  },
  "a renewal refused with a 400 connect doesn't know counts after a day of it, and the next that works mends it":
    {
      kinds: SIGN_INS,
      steps: [
        [360, "renewal", "400 of another kind", "quiet"],
        [5, "renewal", "400 of another kind", "quiet"],
        [720, "renewal", "400 of another kind", "quiet"],
        [714, "renewal", "400 of another kind", "quiet"],
        [1, "renewal", "400 of another kind", "red"],
        [360, "renewal", "400 of another kind", "red"],
        [60, "renewal", "200", "works"],
      ],
    },
  "a 404 to a renewal is one of those": {
    kinds: SIGN_INS,
    steps: [
      [360, "renewal", "404 of another kind", "quiet"],
      [720, "renewal", "404", "quiet"],
      [720, "renewal", "404 of another kind", "red"],
    ],
  },
  "a renewal nobody answers, or that asks for patience, never counts, however long":
    {
      kinds: SIGN_INS,
      steps: [
        [360, "renewal", "503", "quiet"],
        [1440, "renewal", "no answer", "quiet"],
        [1440, "renewal", "408", "quiet"],
        [1440, "renewal", "429", "quiet"],
        [1440, "renewal", "400 that asks for patience", "quiet"],
        [1440, "renewal", "400 that asks for patience", "quiet"],
        [1440, "renewal", "503", "quiet"],
      ],
    },
  "a token endpoint that limits its callers never ends a sign-in, however often":
    {
      kinds: SIGN_INS,
      steps: [
        [360, "renewal", "403, come back later", "quiet"],
        [60, "renewal", "403, none left", "quiet"],
        [60, "renewal", "429", "quiet"],
        [60, "renewal", "403, come back later", "quiet"],
      ],
    },
  "EXCEPTION: an OAuth error that ends the sign-in does so at once, with a 400":
    {
      kinds: SIGN_INS,
      steps: [[360, "renewal", "400 that ends it", "signed out"]],
    },
  "EXCEPTION: and with a 403": {
    kinds: SIGN_INS,
    steps: [[360, "renewal", "403 that ends it", "signed out"]],
  },
  "EXCEPTION: and with a 403 that carries a challenge header too": {
    kinds: SIGN_INS,
    steps: [
      [360, "renewal", "403 with a challenge that ends it", "signed out"],
    ],
  },
  "EXCEPTION: and with a 403 whose challenge header alone names it": {
    kinds: SIGN_INS,
    steps: [
      [360, "renewal", "403 whose challenge names what ends it", "signed out"],
    ],
  },
  "EXCEPTION: so does a 401 to a renewal, whatever it says": {
    kinds: SIGN_INS,
    steps: [[360, "renewal", "401 of another kind", "signed out"]],
  },
  "EXCEPTION: and with nothing said": {
    kinds: SIGN_INS,
    steps: [[360, "renewal", "401", "signed out"]],
  },
  "a 404 is no refusal where the service does not say so": {
    kinds: but(BY_STATUS),
    steps: [
      [360, "check", "404", "quiet"],
      [60, "check", "404", "quiet"],
    ],
  },
  "a 404 from a service that means the key by it ends the key at the second, five minutes from the first":
    {
      kinds: [BY_STATUS],
      steps: [
        [360, "check", "404", "quiet"],
        [1, "check", "no network here", "quiet"],
        [1, "check", "404", "quiet"],
        [2, "check", "404", "quiet"],
        [1, "check", "404", "signed out"],
      ],
    },
  "a 403 and a 404 are two different noes": {
    kinds: [BY_STATUS],
    steps: [
      [360, "check", "403", "quiet"],
      [5, "check", "404", "quiet"],
      [5, "check", "404", "signed out"],
    ],
  },
  "a passing 404 leaves nothing behind": {
    kinds: [BY_STATUS],
    steps: [
      [360, "check", "404", "quiet"],
      [2, "request", "200", "works"],
      [3, "check", "404", "quiet"],
    ],
  },
  "an answer of another form is never a refusal, and clears none": {
    kinds: [IN_BODY],
    steps: [
      [360, "check", "200 of another form", "quiet"],
      [60, "check", "200 of another form", "quiet"],
      [360, "check", "403", "quiet"],
      [5, "check", "403", "red"],
      [1, "request", "200 of another form", "red"],
      [1, "request", "200", "works"],
    ],
  },
  "EXCEPTION: a 401 the service itself confirms ends the sign-in at once": {
    kinds: but(CONFIRMED),
    steps: [[360, "check", "401", "signed out"]],
  },
  "EXCEPTION: so does one its identity address confirms": {
    confirms: "401",
    kinds: [CONFIRMED],
    steps: [[360, "check", "401", "signed out"]],
  },
  "a 401 its identity address does not answer for says nothing": {
    confirms: "503",
    kinds: [CONFIRMED],
    steps: [
      [360, "check", "401", "quiet"],
      [5, "check", "401", "quiet"],
      [360, "check", "401", "quiet"],
    ],
  },
  "nor one it gives no answer about": {
    confirms: "no answer",
    kinds: [CONFIRMED],
    steps: [
      [360, "check", "401", "quiet"],
      [5, "check", "401", "quiet"],
    ],
  },
  "a 401 while its identity address says the sign-in works is a no like a 403":
    {
      confirms: "200",
      kinds: [CONFIRMED],
      steps: [
        [360, "check", "401", "quiet"],
        [5, "check", "401", "red"],
        [1, "request", "200", "works"],
      ],
    },
} satisfies Readonly<Record<string, Line>>;

const standsOf = ({
  proof,
  proved_at: at,
  status,
}: Effect.Success<typeof row>): Stands => {
  if (status === "needs_sign_in") {
    return "signed out";
  }
  if (proof === "refused") {
    return "red";
  }
  if (proof === "unpaid") {
    return "unpaid";
  }
  assert.ok(at !== undefined, "it worked before, and still says so");
  return proof === "proved" ? "works" : "quiet";
};

for (const [name, { confirms, kinds, steps }] of Object.entries<Line>(STEPS)) {
  test.each(kinds)(`${name}: %s`, async (kind) => {
    const { answers, run } = stage();
    const service: Service = KINDS[kind];
    if (confirms !== undefined) {
      answers.confirms = confirms === "200" ? { body: {} } : ANSWERS[confirms];
    }
    answers.reply = ANSWERS["200"];
    answers.tokenLasts = 3600;
    answers.idToken = service.identity?.from === "id_token";
    await run(
      Effect.gen(function* happens() {
        yield* isOAuth(service) ? signIn(service) : paste(service);
        const { account } = yield* row;
        const check = findAccount(service.id, account).pipe(
          Effect.flatMap(checkNow)
        );
        yield* check;
        assert.equal(standsOf(yield* row), "works");
        const seen: Step[] = [];
        for (const [after, did, answer] of steps) {
          yield* TestClock.adjust(`${after} minutes`);
          answers.reply = ANSWERS[answer];
          if (did === "check") {
            yield* check;
          } else {
            answers.tokenRefusal =
              did === "renewal" && answer !== "200"
                ? ANSWERS[answer]
                : undefined;
            // What a request sends for is no evidence itself: only what it is answered.
            answers.reply =
              did === "renewal" ? ANSWERS["503"] : ANSWERS[answer];
            yield* requestLive
              .handler({
                method: "GET",
                path: "/v1/thing",
                service: service.id,
              })
              .pipe(Effect.exit);
            answers.tokenRefusal = undefined;
          }
          seen.push([after, did, answer, standsOf(yield* row)]);
        }
        assert.deepEqual(seen, steps);
      })
    );
  });
}

test("a first no is asked about again by itself, five minutes later", async () => {
  const { answers, asked, run } = stage();
  await run(
    Effect.gen(function* byItself() {
      yield* signIn();
      yield* checkAll(true);
      yield* TestClock.adjust("6 hours");
      answers.reply = ANSWERS["403"];
      yield* checkAll(false);
      const before = asked.length;
      yield* TestClock.adjust("299 seconds");
      yield* retryChecks("timer");
      assert.equal(asked.length, before);
      assert.equal(standsOf(yield* row), "quiet");
      yield* TestClock.adjust("1 second");
      yield* retryChecks("timer");
      assert.equal(asked.length, before + 1);
      assert.equal(standsOf(yield* row), "red");
    })
  );
});

/** A client that gets its own tokens: its check is asking its token endpoint for a new one. */
test.each([
  [503, "quiet"],
  [429, "quiet"],
  // Its first may be a firewall's, and the second in a row, five minutes later, counts.
  [403, "red"],
  [401, "signed out"],
] as const)(
  "a client whose token endpoint answers %s twice is %s",
  async (status, stands) => {
    const { answers, run } = stage();
    const machine: Service = {
      ...search,
      api: { base_url: search.api.base_url },
      auth: {
        token_endpoint: "https://search.example.com/token",
        type: "client_credentials",
      },
    };
    await run(
      Effect.gen(function* byClient() {
        yield* paste(machine, "made-up-secret", "made-up-client");
        const { account } = yield* row;
        answers.tokenStatus = status;
        yield* TestClock.adjust("6 hours");
        for (const wait of ["0 minutes", "5 minutes"] as const) {
          yield* TestClock.adjust(wait);
          yield* checkNow(yield* findAccount(machine.id, account));
        }
        assert.equal(standsOf(yield* row), stands);
      })
    );
  }
);

// One key, several services of a suite, checked at Places. How its two noes count depends on what
// the key was seen to do: a key that never worked at Places says nothing of the key by failing there.
const suite = { id: "maps", name: "Maps" };
const { check: _check, ...bare } = search.api;
const places: Service = { ...search, id: "maps-places", name: "Places", suite };
const routes: Service = {
  ...search,
  api: { ...bare, key_check: { paths: ["/v1/route"] } },
  id: "maps-routes",
  name: "Routes",
  suite,
};
const HOUR = 3_600_000;

const START = 1000 * HOUR;
/** When something was, `hours` from the first no, as a record keeps it. */
const when = (hours: number) => new Date(START + hours * HOUR).toISOString();
const LONG_AGO = when(-800);

/** What the record says of where the key worked, and how the account stands after two noes. */
const SHARED = {
  "a key from before connect kept where it was used": [
    { key_worked_at: LONG_AGO },
    "quiet",
  ],
  "one proved before, with nothing said of where": [
    { proved_at: LONG_AGO },
    "quiet",
  ],
  "one used at Routes a month ago, never at Places": [
    { key_worked_at: LONG_AGO, used_at: { [routes.id]: when(-720) } },
    "quiet",
  ],
  "one that worked at Places, used at Routes 23 hours ago": [
    {
      key_worked_at: LONG_AGO,
      used_at: { [places.id]: when(-30), [routes.id]: when(-23) },
    },
    "quiet",
  ],
  "one that worked at Places, used at Routes 25 hours ago (a suspended project)":
    [
      {
        key_worked_at: LONG_AGO,
        used_at: { [places.id]: when(-30), [routes.id]: when(-25) },
      },
      "red",
    ],
  "one that never worked anywhere": [{}, "red"],
} satisfies Record<string, readonly [Partial<AccountRecord>, "quiet" | "red"]>;

for (const [name, [record, stands]] of Object.entries(SHARED)) {
  test(`Places refuses twice, for ${name}: ${stands}`, async () => {
    const { answers, asked, run, world } = stage();
    await run(
      Effect.gen(function* refusesTwice() {
        yield* TestClock.adjust(START);
        yield* services.set(places.id, places);
        answers.reply = ANSWERS["503"];
        yield* paste(routes);
        const { account } = yield* row;
        const origin = search.api.base_url;
        world.changeAccount(
          suite.id,
          account,
          ({
            check_retry: _retry,
            key_worked_at: _worked,
            last_error: _error,
            proved_at: _proved,
            used_at: _used,
            ...stored
          }) => ({
            ...stored,
            on: { [places.id]: origin, [routes.id]: origin },
            ...record,
          })
        );
        answers.reply = ANSWERS["403"];
        const check = findAccount(suite.id, account).pipe(
          Effect.flatMap(checkNow)
        );
        yield* check;
        assert.equal(asked.at(-1), "/v1/check?limit=1");
        assert.equal((yield* row).proof, "unreachable");
        yield* TestClock.adjust("5 minutes");
        yield* check;
        const after = yield* row;
        assert.equal(after.proof === "refused" ? "red" : "quiet", stands);
        // Whichever it was: a request that works with the key says it does.
        answers.reply = {};
        yield* requestLive.handler({
          method: "GET",
          path: "/v1/route",
          service: routes.id,
        });
        assert.equal((yield* row).proof, "proved");
      })
    );
  });
}

test("an account shown as an error is asked about every hour where that is free, and never where it costs", async () => {
  await Promise.all(
    (
      [
        [search, 1],
        [costly, 0],
      ] as const
    ).map(async ([service, again]) => {
      const { answers, asked, run } = stage();
      await run(
        Effect.gen(function* hourly() {
          yield* paste(service);
          const { account } = yield* row;
          const check = findAccount(service.id, account).pipe(
            Effect.flatMap(checkNow)
          );
          yield* TestClock.adjust("6 hours");
          answers.reply = ANSWERS["403"];
          yield* check;
          yield* TestClock.adjust("5 minutes");
          yield* check;
          assert.equal(standsOf(yield* row), "red");
          asked.length = 0;
          yield* TestClock.adjust("59 minutes");
          yield* checkAll(false);
          assert.equal(asked.length, 0);
          answers.reply = ANSWERS["200"];
          yield* TestClock.adjust("1 minute");
          yield* checkAll(false);
          assert.equal(asked.length, again);
          assert.equal(standsOf(yield* row), again === 1 ? "works" : "red");
        })
      );
    })
  );
});

/** Routes' key, checked at `checked`, which it last went through at 30 hours ago, and at Routes 25. */
const sharedWith = (
  world: ReturnType<typeof stage>["world"],
  checked: Service
) =>
  Effect.gen(function* shares() {
    yield* TestClock.adjust(START);
    yield* services.set(checked.id, checked);
    yield* paste(routes);
    const { account } = yield* row;
    const origin = search.api.base_url;
    world.changeAccount(suite.id, account, ({ last_error: _, ...stored }) => ({
      ...stored,
      key_worked_at: LONG_AGO,
      on: { [checked.id]: origin, [routes.id]: origin },
      proved_at: when(-25),
      used_at: { [checked.id]: when(-30), [routes.id]: when(-25) },
    }));
    return account;
  });

const routeOf = (service: Service, path = "/v1/route") =>
  requestLive.handler({ method: "GET", path, service: service.id });

test("a request's 401 and a check's 403 in turn count from the first of them: refused at the second, and a 403 ends nothing", async () => {
  const { answers, run, world } = stage();
  await run(
    Effect.gen(function* inTurn() {
      yield* sharedWith(world, places);
      answers.reply = ANSWERS["401"];
      answers.checks = ANSWERS["403"];
      yield* routeOf(routes).pipe(Effect.exit);
      assert.equal(standsOf(yield* row), "quiet");
      yield* TestClock.adjust("5 minutes");
      yield* retryChecks("timer");
      assert.equal(standsOf(yield* row), "red");
      yield* TestClock.adjust("1 hour");
      yield* retryChecks("timer");
      assert.equal(standsOf(yield* row), "red");
      // Its check knows the key, so no 401 of Routes' ends it.
      yield* routeOf(routes).pipe(Effect.exit);
      assert.equal(standsOf(yield* row), "red");
    })
  );
});

test("a check's 403 and a request's 401 in turn, each often, do not start each other over", async () => {
  const { answers, run, world } = stage();
  await run(
    Effect.gen(function* inTurn() {
      const account = yield* sharedWith(world, places);
      answers.reply = ANSWERS["401"];
      answers.checks = ANSWERS["403"];
      const seen: Stands[] = [];
      for (let minute = 0; minute <= 12; minute += 3) {
        yield* checkNow(yield* findAccount(suite.id, account));
        yield* TestClock.adjust("1 minute");
        yield* routeOf(routes).pipe(Effect.exit);
        seen.push(standsOf(yield* row));
        yield* TestClock.adjust("2 minutes");
      }
      assert.deepEqual(seen, ["quiet", "quiet", "red", "red", "red"]);
    })
  );
});

test("a key that never worked is not shown to work by a public address after a 401, which stays noted", async () => {
  const { answers, run, world } = stage();
  await run(
    Effect.gen(function* publicAfter() {
      yield* paste(ALONE);
      const { account } = yield* row;
      const events = world.events.length;
      answers.reply = ANSWERS["401"];
      yield* routeOf(ALONE, "/v1/other");
      const { first_no: noted } = yield* findAccount(ALONE.id, account);
      assert.equal(noted?.of, "credential");
      yield* TestClock.adjust("1 minute");
      answers.reply = {};
      yield* routeOf(ALONE, "/v1/public");
      const after = yield* row;
      assert.equal(after.proof, "none");
      assert.equal(after.key_unchecked, true);
      assert.equal(world.events.length, events, "nobody is told it works");
      assert.deepEqual((yield* findAccount(ALONE.id, account)).first_no, noted);
      yield* routeOf(ALONE);
      assert.equal((yield* row).proof, "proved");
      assert.equal((yield* findAccount(ALONE.id, account)).first_no, undefined);
    })
  );
});

test("a new key its own check refused with a 403 is connected by a request that works elsewhere", async () => {
  const { answers, run } = stage();
  const service: Service = {
    ...search,
    api: { ...search.api, key_check: { paths: ["/v1/credits"] } },
  };
  await run(
    Effect.gen(function* refusedThenWorks() {
      yield* TestClock.adjust(START);
      answers.checks = { status: 503 };
      yield* paste(service);
      const { account } = yield* row;
      answers.checks = ANSWERS["403"];
      yield* checkNow(yield* findAccount(service.id, account));
      const refused = yield* findAccount(service.id, account);
      assert.equal(refused.first_no?.of, "account");
      yield* routeOf(service, "/v1/scrape");
      const after = yield* findAccount(service.id, account);
      assert.ok(after.proved_at !== undefined);
      assert.equal(after.first_no, undefined);
    })
  );
});

test("a new key refused with a 403 and then a 401 is not, unless the request went where the key is looked at", async () => {
  const { answers, run, world } = stage();
  await run(
    Effect.gen(function* refusedTwice() {
      yield* TestClock.adjust(START);
      yield* paste(ALONE);
      const { account } = yield* row;
      world.changeAccount(ALONE.id, account, (stored) => ({
        ...stored,
        first_no: { at: when(0), of: "account" },
      }));
      answers.reply = ANSWERS["401"];
      yield* routeOf(ALONE, "/v1/other");
      const { first_no: noted } = yield* findAccount(ALONE.id, account);
      assert.equal(noted?.of, "account");
      assert.ok(noted?.key_at !== undefined);
      answers.reply = {};
      yield* routeOf(ALONE, "/v1/public");
      const after = yield* findAccount(ALONE.id, account);
      assert.equal(after.proved_at, undefined);
      assert.deepEqual(after.first_no, noted);
      yield* routeOf(ALONE);
      assert.equal((yield* row).proof, "proved");
    })
  );
});

/** What became of a request sent when the account was still `read`, whose answer comes only now. */
const answeredLate = (read: AccountRecord, path = "/v1/route") =>
  sendAs(ALONE, read, { method: "GET", path }).pipe(Effect.exit);

test("two first uses of a new key at once: the 401 that comes after the other worked is only a first no", async () => {
  const { answers, run } = stage();
  await run(
    Effect.gen(function* atOnce() {
      yield* paste(ALONE);
      const read = yield* findAccount(ALONE.id, (yield* row).account);
      yield* routeOf(ALONE);
      assert.equal(standsOf(yield* row), "works");
      answers.reply = ANSWERS["401"];
      yield* answeredLate(read);
      assert.equal((yield* row).status, "connected");
      const { first_no: noted } = yield* findAccount(ALONE.id, read.account);
      assert.equal(noted?.of, "credential");
    })
  );
});

test.each(["/v1/route", "/v1/public"])(
  "a request sent before a 401 and answered after it takes the 401 back: %s",
  async (path) => {
    const { answers, run } = stage();
    await run(
      Effect.gen(function* late() {
        yield* paste(ALONE);
        yield* routeOf(ALONE);
        const read = yield* findAccount(ALONE.id, (yield* row).account);
        answers.reply = ANSWERS["401"];
        yield* routeOf(ALONE);
        answers.reply = {};
        yield* answeredLate(read, path);
        yield* TestClock.adjust("5 minutes");
        answers.reply = ANSWERS["401"];
        yield* routeOf(ALONE).pipe(Effect.exit);
        assert.equal((yield* row).status, "connected");
        yield* TestClock.adjust("5 minutes");
        yield* routeOf(ALONE).pipe(Effect.exit);
        assert.equal(standsOf(yield* row), "signed out");
      })
    );
  }
);

test("a request that works between the second 401 and the write that would end the key keeps it", async () => {
  /** What another request does once the 401 was judged: before the account is read a second time. */
  let works: (() => void) | undefined;
  let reads = 0;
  const { answers, asked, run, world } = stage(
    ({ functionId, payload }, proceed) => {
      if (
        works !== undefined &&
        asked.length > 0 &&
        functionId === "state::get" &&
        JSON.stringify(payload).includes('"connect.accounts"')
      ) {
        reads += 1;
        if (reads === 2) {
          works();
        }
      }
      return proceed;
    }
  );
  await run(
    Effect.gen(function* between() {
      yield* paste(ALONE);
      yield* routeOf(ALONE);
      const { account } = yield* row;
      answers.reply = ANSWERS["401"];
      yield* routeOf(ALONE);
      yield* TestClock.adjust("5 minutes");
      const read = yield* findAccount(ALONE.id, account);
      asked.length = 0;
      works = () => {
        world.changeAccount(
          ALONE.id,
          account,
          ({ first_no: _no, last_error: _error, ...stored }) => stored
        );
      };
      const exit = yield* answeredLate(read);
      works = undefined;
      assert.ok(reads >= 2, "it worked in between");
      assert.equal((yield* row).status, "connected");
      assert.equal(exit._tag, "Success", "the caller gets the 401 itself");
    })
  );
});

// Routes refuses a key every 30 seconds, and rounds run every minute: the second 401 that counts comes
// before the round in which Places' free check is due. Places is asked before the key ends.
test.each([
  { ended: 0, places: "200", stands: "works" },
  { ended: 1, places: "401", stands: "signed out" },
  { ended: 0, places: "403", stands: "red" },
  { ended: 0, places: "no answer", stands: "quiet" },
  { ended: 0, places: "429", stands: "quiet" },
] as const)(
  "a key refused at Routes every 30 seconds, while Places answers $places: $stands",
  async ({ ended, places: says, stands }) => {
    const { answers, asked, run, world } = stage();
    await run(
      Effect.gen(function* often() {
        yield* sharedWith(world, places);
        const events = world.events.length;
        answers.checks = ANSWERS[says];
        answers.reply = ANSWERS["401"];
        asked.length = 0;
        for (let half = 0; half <= 24; half += 1) {
          yield* routeOf(routes).pipe(Effect.exit);
          if (half === 10) {
            assert.equal(standsOf(yield* row), stands);
          }
          if (half % 2 === 0) {
            yield* retryChecks("timer");
          }
          yield* TestClock.adjust("30 seconds");
        }
        assert.equal((yield* row).status === "needs_sign_in", ended === 1);
        assert.equal(
          world.events
            .slice(events)
            .filter(({ status }) => status === "needs_sign_in").length,
          ended
        );
        const checks = asked.filter((path) => path.startsWith("/v1/check"));
        assert.ok(checks.length >= 1 && checks.length <= 3, `${checks.length}`);
      })
    );
  }
);

test("many requests refused at once ask the suite's check once, and not again within a minute", async () => {
  const { answers, asked, run, world } = stage();
  await run(
    Effect.gen(function* together() {
      yield* sharedWith(world, places);
      answers.checks = ANSWERS["no answer"];
      answers.reply = ANSWERS["401"];
      yield* routeOf(routes).pipe(Effect.exit);
      yield* TestClock.adjust("5 minutes");
      asked.length = 0;
      const five = Array.from({ length: 5 }, () =>
        routeOf(routes).pipe(Effect.exit)
      );
      yield* Effect.all(five, { concurrency: "unbounded" });
      yield* TestClock.adjust("50 seconds");
      yield* Effect.all(five, { concurrency: "unbounded" });
      assert.equal(
        asked.filter((path) => path.startsWith("/v1/check")).length,
        1
      );
      assert.equal((yield* row).status, "connected");
    })
  );
});

test("a refusal written after a request that worked meanwhile is still taken back by the next that does", async () => {
  const written = Promise.withResolvers<undefined>();
  const goesOn = Promise.withResolvers<undefined>();
  let holds = false;
  const { answers, run } = stage(({ functionId, payload }, proceed) => {
    if (
      !holds ||
      functionId !== stateSwap.id ||
      !JSON.stringify(payload).includes('"connect.accounts"')
    ) {
      return proceed;
    }
    holds = false;
    written.resolve(undefined);
    return Effect.promise(async () => {
      await goesOn.promise;
    }).pipe(Effect.andThen(proceed));
  });
  await run(
    Effect.gen(function* meanwhile() {
      yield* paste(ALONE);
      yield* routeOf(ALONE);
      const read = yield* findAccount(ALONE.id, (yield* row).account);
      answers.reply = ANSWERS["401"];
      holds = true;
      const refused = yield* Effect.forkChild(answeredLate(read));
      yield* Effect.promise(async () => {
        await written.promise;
      });
      answers.reply = {};
      yield* answeredLate(read);
      goesOn.resolve(undefined);
      yield* Fiber.join(refused);
      const noted = yield* findAccount(ALONE.id, read.account);
      assert.equal(noted.first_no?.of, "credential");
      yield* answeredLate(read);
      const after = yield* findAccount(ALONE.id, read.account);
      assert.equal(after.first_no, undefined);
    })
  );
});

test("a key no request can show to work is not said to be refused on its first use at its second 401", async () => {
  const { answers, run } = stage();
  const { key_check: _paths, ...api } = ALONE.api;
  const unnamed: Service = { ...ALONE, api };
  await run(
    Effect.gen(function* aMonth() {
      yield* paste(unnamed);
      yield* routeOf(unnamed);
      yield* TestClock.adjust("30 days");
      answers.reply = ANSWERS["401"];
      yield* routeOf(unnamed);
      yield* TestClock.adjust("5 minutes");
      const told = yield* routeOf(unnamed).pipe(Effect.flip);
      assert.equal((yield* row).reason, "Routes refused the key.");
      assert.ok(told._tag === "SignInRequired");
      assert.equal(told.reason, "Routes refused the key.");
    })
  );
});

const paid: Service = {
  ...places,
  api: { ...places.api, check: { ...CHECK, costs: "a tenth of a US cent" } },
};
test.each(["nothing", "only a check that costs something"] as const)(
  "where %s can check a key, a first 401 is noted and its row says nothing of it, a month later neither",
  async (checks) => {
    const { answers, run, world } = stage();
    await run(
      Effect.gen(function* aMonth() {
        const service = checks === "nothing" ? ALONE : routes;
        if (service === ALONE) {
          yield* paste(ALONE);
          yield* routeOf(ALONE);
        } else {
          yield* sharedWith(world, paid);
        }
        answers.reply = ANSWERS["401"];
        yield* routeOf(service);
        for (const wait of ["0 minutes", "1 day", "29 days"] as const) {
          yield* TestClock.adjust(wait);
          yield* checkAll(false);
          assert.equal(standsOf(yield* row), "works");
          assert.equal((yield* row).last_error, undefined);
        }
        yield* routeOf(service).pipe(Effect.exit);
        assert.equal(standsOf(yield* row), "signed out");
      })
    );
  }
);

// One request answered 401 with a key that worked, and what its own check says when it is asked.
test.each([
  { asks: 1, check: "200", service: search, stands: "works" },
  { asks: 1, check: "503", service: search, stands: "works" },
  { asks: 1, check: "no answer", service: search, stands: "works" },
  { asks: 1, check: "403", service: search, stands: "works" },
  { asks: 1, check: "401", service: search, stands: "signed out" },
  // Asking would cost, and the service has said what a 401 says.
  { asks: 0, check: "200", service: costly, stands: "signed out" },
] as const)(
  "a request answered 401 with a key: its check is asked $asks times, says $check, and the account is $stands",
  async ({ asks, check, service, stands }) => {
    const { answers, asked, run } = stage();
    await run(
      Effect.gen(function* refusedRequest() {
        yield* paste(service);
        asked.length = 0;
        answers.checks = ANSWERS[check];
        answers.reply = ANSWERS["401"];
        yield* requestLive
          .handler({ method: "GET", path: "/v1/thing", service: service.id })
          .pipe(Effect.exit);
        assert.equal(asked.length, 1 + asks);
        assert.equal(standsOf(yield* row), stands);
      })
    );
  }
);

/** A request with a key at a service without a check of its own, or a round of connect's checks. */
type Unchecked = readonly [
  after: number,
  did: "request" | "round",
  answer: Answer,
  stands: Stands,
];

const { suite: _suite, ...ALONE }: Service = { ...routes, id: "routes" };
const NOTHING_CHECKS = "a service nothing checks";
const SUITE_CHECKS = "one of a suite checked at another";
type Where = typeof NOTHING_CHECKS | typeof SUITE_CHECKS;
const BOTH = [NOTHING_CHECKS, SUITE_CHECKS] as const;

const UNCHECKED = {
  "one 401 is only a first no, and a request that works clears it": {
    steps: [
      [360, "request", "401", "quiet"],
      [2, "request", "200", "works"],
      [3, "request", "401", "quiet"],
      [5, "request", "401", "signed out"],
    ],
    where: BOTH,
  },
  "a second 401 sooner than five minutes is still the first": {
    steps: [
      [360, "request", "401", "quiet"],
      [1, "request", "401", "quiet"],
      [3, "request", "401", "quiet"],
      [1, "request", "401", "signed out"],
    ],
    where: BOTH,
  },
  "what says nothing in between neither hurries nor restarts the wait": {
    steps: [
      [360, "request", "401", "quiet"],
      [1, "request", "503", "quiet"],
      [2, "request", "403", "quiet"],
      [2, "request", "401", "signed out"],
    ],
    where: BOTH,
  },
  "a round that asks the service nothing does not take the first no back": {
    steps: [
      [360, "request", "401", "quiet"],
      [1440, "round", "200", "quiet"],
      [1, "request", "401", "signed out"],
    ],
    where: [NOTHING_CHECKS],
  },
  "the suite's check is asked by itself five minutes later, and one that works clears it":
    {
      steps: [
        [360, "request", "401", "quiet"],
        [4, "round", "200", "quiet"],
        [1, "round", "200", "works"],
        [1, "request", "401", "quiet"],
      ],
      where: [SUITE_CHECKS],
    },
  "and one that refuses the key ends it": {
    steps: [
      [360, "request", "401", "quiet"],
      [5, "round", "401", "signed out"],
    ],
    where: [SUITE_CHECKS],
  },
  "and one nobody answers leaves the key, until it is asked again and refuses it":
    {
      steps: [
        [360, "request", "401", "quiet"],
        [5, "round", "503", "quiet"],
        [1, "request", "401", "quiet"],
        [4, "request", "401", "signed out"],
      ],
      where: [SUITE_CHECKS],
    },
} as const satisfies Record<
  string,
  { readonly steps: readonly Unchecked[]; readonly where: readonly Where[] }
>;

for (const [name, { steps, where }] of Object.entries(UNCHECKED)) {
  test.each(where)(`a key that worked, at %s: ${name}`, async (at) => {
    const { answers, run, world } = stage();
    const service = at === SUITE_CHECKS ? routes : ALONE;
    const use = requestLive.handler({
      method: "GET",
      path: "/v1/route",
      service: service.id,
    });
    await run(
      Effect.gen(function* happens() {
        if (at === SUITE_CHECKS) {
          yield* services.set(places.id, places);
        }
        yield* paste(service);
        if (at === SUITE_CHECKS) {
          const origin = search.api.base_url;
          world.changeAccount(suite.id, (yield* row).account, (stored) => ({
            ...stored,
            on: { [places.id]: origin, [routes.id]: origin },
          }));
        }
        yield* use;
        assert.equal(standsOf(yield* row), "works");
        const seen: Unchecked[] = [];
        for (const [after, did, answer] of steps) {
          yield* TestClock.adjust(`${after} minutes`);
          answers.reply = ANSWERS[answer];
          yield* did === "request"
            ? use.pipe(Effect.exit)
            : retryChecks("timer").pipe(Effect.andThen(checkAll(false)));
          seen.push([after, did, answer, standsOf(yield* row)]);
        }
        // Where nothing can ask again by itself, the row does not say that connect could not check.
        const quiet = at === SUITE_CHECKS ? "quiet" : "works";
        assert.deepEqual(
          seen,
          steps.map(([after, did, answer, stands]) => [
            after,
            did,
            answer,
            stands === "quiet" ? quiet : stands,
          ])
        );
      })
    );
  });
}

test.each([search, signsIn] as const)(
  "a store connect may not read, or that does not answer, is a check that did not work, however long: $name",
  async (service) => {
    const { asked, run, world } = stage();
    await run(
      Effect.gen(function* denied() {
        yield* isOAuth(service) ? signIn(service) : paste(service);
        const { account } = yield* row;
        const check = findAccount(service.id, account).pipe(
          Effect.flatMap(checkNow)
        );
        yield* check;
        const { secret } = yield* findAccount(service.id, account);
        world.forbidden.add(
          secret === undefined
            ? tokenName(service.id, account)
            : secret.slice("secret://".length)
        );
        // A sign-in's token is held in memory until it runs out.
        yield* TestClock.adjust("500 days");
        asked.length = 0;
        for (const wait of ["0 minutes", "5 minutes", "2 days"] as const) {
          yield* TestClock.adjust(wait);
          yield* check;
          assert.equal(standsOf(yield* row), "quiet");
        }
        world.forbidden.clear();
        world.readsDown = true;
        yield* TestClock.adjust("2 days");
        yield* check;
        // A sign-in is renewed with what connect still holds of it: the store is only silent.
        const held = isOAuth(service);
        assert.equal(standsOf(yield* row), held ? "works" : "quiet");
        assert.equal(asked.length, held ? 1 : 0);
        world.readsDown = false;
        yield* check;
        assert.equal(standsOf(yield* row), "works");
      })
    );
  }
);

// A renewal made ahead of the token's end, or because its refresh token rested for a week, may fail
// without harm: while the token before works, no refusal of it is held against the account, however
// often. The first that counts is the first once that token ran out.
const EARLY = {
  "ahead of its token's end": {
    ahead: 3 * 24 * 3600,
    lasts: 10 * 24 * 3600,
    until: "170 hours",
  },
  "for its rested refresh token": {
    ahead: 300,
    lasts: 10 * 24 * 3600,
    until: "169 hours",
  },
} as const;
test.each(Object.entries(EARLY))(
  "a renewal made %s and refused is not said against the account while the token before works",
  async (_name, { ahead, lasts, until }) => {
    const { answers, run, tokensAsked } = stage(undefined, {
      renew_ahead_seconds: ahead,
    });
    answers.tokenLasts = lasts;
    await run(
      Effect.gen(function* early() {
        yield* signIn();
        const { account } = yield* row;
        const stored = findAccount(signsIn.id, account);
        const check = stored.pipe(Effect.flatMap(checkNow));
        const stands = check.pipe(Effect.andThen(row), Effect.map(standsOf));
        assert.equal(yield* stands, "works");
        answers.tokenRefusal = ANSWERS["403"];
        yield* TestClock.adjust(until);
        const before = tokensAsked();
        // Twice, minutes apart, as would count without a token.
        for (const _again of [1, 2, 3]) {
          assert.equal(yield* stands, "works");
          assert.equal((yield* stored).first_no, undefined);
          yield* TestClock.adjust("6 minutes");
        }
        assert.ok(tokensAsked() > before + 1, "it was refused more than once");
        // The token before runs out: from here on the count starts.
        yield* TestClock.setTime(lasts * 1000);
        assert.equal(yield* stands, "quiet");
        assert.equal((yield* stored).first_no?.of, "renewal_403");
        yield* TestClock.adjust("5 minutes");
        assert.equal(yield* stands, "red");
      })
    );
  }
);

// A 402 says of a suite's key itself that it is to be paid for, also at a service it never worked at.
test.each([
  [undefined, "unpaid"],
  [25, "unpaid"],
  [23, "quiet"],
] as const)(
  "Places wants paying for, for a key last used at Routes %s hours ago: %s",
  async (ago, stands) => {
    const { answers, run, world } = stage();
    await run(
      Effect.gen(function* unpaidInSuite() {
        yield* TestClock.adjust(START);
        yield* services.set(places.id, places);
        yield* paste(routes);
        const { account } = yield* row;
        const origin = search.api.base_url;
        world.changeAccount(suite.id, account, ({ used_at: _used, ...old }) => {
          const shared = {
            ...old,
            key_worked_at: LONG_AGO,
            on: { [places.id]: origin, [routes.id]: origin },
            proved_at: LONG_AGO,
          };
          return ago === undefined
            ? shared
            : { ...shared, used_at: { [routes.id]: when(-ago) } };
        });
        answers.reply = ANSWERS["402"];
        yield* checkNow(yield* findAccount(suite.id, account));
        assert.equal(standsOf(yield* row), stands);
      })
    );
  }
);
