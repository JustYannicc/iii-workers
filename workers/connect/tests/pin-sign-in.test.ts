// A sign-in by code (auth.type "pin"), as plex.tv's is, against a stand-in plex.tv on loopback:
// the code and the link the person is shown, the asks until they confirm, the account saved for
// every service of the suite, the token and this connect's id on each request, and a refused
// token asking the person to sign in again.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Redacted, Schema } from "effect";
import { waitFor } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { deleteAccount, services, storedAccount } from "../src/accounts.ts";
import { accountAttemptLive } from "../src/attempts.ts";
import type { Service } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { DISCARDED, Grant } from "../src/grant.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import { startPinSignIn } from "../src/pin-route.ts";
import { PinSignIns } from "../src/pin-sign-in.ts";
import type { PinState } from "../src/pin-sign-in.ts";
import { whyNot as whyNotSaid } from "../src/services.ts";
import { tokenName, TokenStore } from "../src/token-store.ts";
import { narrowedAtTokenWrite, removedAtTokenWrite } from "./account-races.ts";
import { expectEnded, posted, expectWaiting } from "./attempt-checks.ts";
import { makeWorld, open, PUBLIC_URL } from "./harness.ts";
import type { World } from "./harness.ts";
import {
  CODE,
  describePin,
  PIN_ID,
  startPinStandIn,
  TOKEN,
} from "./pin-stand-in.ts";

const GrantJson = Schema.fromJsonString(Grant);

/** Why connect refuses a description, as the words it says. */
const whyNot = (service: Parameters<typeof whyNotSaid>[0]) =>
  whyNotSaid(service)?.text;

// Who registered each service, as connect records it when a worker registers one: plex's own
// services, and one another worker put in the suite.
process.env.CONNECT_SERVICE_OWNERS = JSON.stringify({
  "plex-discover": "plex",
  "plex-sneak": "another-worker",
  "plex-tv": "plex",
});

const setUp = async () => {
  const stand = await startPinStandIn();
  const logged: string[] = [];
  const world = makeWorld({
    onLog: (level, message) => {
      logged.push(`${level} ${message}`);
    },
  });
  const opened = open(world);
  onTestFinished(async () => {
    await opened.close();
    await stand.close();
  });
  return {
    discover: describePin(stand.url, "plex-discover"),
    logged,
    plex: describePin(stand.url),
    stand,
    world,
    ...opened,
  };
};

/** Start a sign-in for `account`, let the person confirm when `confirm` says, and wait for its end. */
const signIn = (plex: Service, extra: readonly Service[], account = "home") =>
  Effect.gen(function* signingIn() {
    for (const service of [plex, ...extra]) {
      yield* services.set(service.id, service);
    }
    const signIns = yield* PinSignIns;
    const id = yield* signIns.begin(plex, account);
    const first = yield* signIns.state(id);
    return { first, id };
  });

const settled = (id: string) =>
  Effect.gen(function* settle() {
    const signIns = yield* PinSignIns;
    let state: PinState | undefined;
    yield* waitFor(
      "the sign-in by code to finish",
      signIns.state(id).pipe(
        Effect.map((now) => {
          state = now;
          return now?._tag !== "Waiting";
        })
      ),
      { seen: () => state }
    );
    return state;
  });

test("a sign-in by code is taken as plex.tv describes it, and one connect cannot hold to its rules is refused", async () => {
  const stand = await startPinStandIn();
  onTestFinished(stand.close);
  const plex = describePin(stand.url);
  assert.equal(whyNot(plex), undefined);
  const { auth } = plex;
  if (auth.type !== "pin") {
    assert.fail("described as a sign-in by code");
  }
  const changed = (patch: Partial<typeof auth>) =>
    whyNot({ ...plex, auth: { ...auth, ...patch } }) ?? "";
  // check-public: allow-next-line a placeholder address; nothing is sent there
  assert.match(
    changed({ link: "http://app.example.com/auth#?code={code}" }),
    /https address/u
  );
  // check-public: allow-next-line a placeholder address; nothing is sent there
  assert.match(
    changed({ link: "https://app.example.com/auth" }),
    /holds \{code\}/u
  );
  assert.match(changed({ poll: { path: "/api/v2/pins" } }), /holds \{id\}/u);
  assert.match(
    changed({ client_header: "X-Plex-Token" }),
    /three different headers/u
  );
  assert.match(
    changed({ name: "Authorization" }),
    /none of them Authorization/u
  );
  const { identity: _identity, ...anonymous } = plex;
  assert.match(whyNot(anonymous) ?? "", /needs identity/u);
  assert.match(
    whyNot({
      ...plex,
      api: { ...plex.api, headers: { "X-Plex-Token": "x" } },
    }) ?? "",
    /api\.headers may not set/u
  );
});

test("a sign-in by code shows the code and the link, asks until the person confirms, and saves one account for every service of the suite", async () => {
  const { discover, plex, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* confirmed() {
      const { first, id } = yield* signIn(plex, [discover]);
      // Not yet: the person has not confirmed, and every ask so far found no token.
      stand.confirmed = true;
      const last = yield* settled(id);
      const record = yield* storedAccount({ account: "home", service: "plex" });
      const stored = yield* (yield* TokenStore).read(tokenName("plex", "home"));
      return { first, id, last, record, stored };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, id, last, record, stored } = exit.value;
  assert.ok(first?._tag === "Waiting", JSON.stringify(first));
  assert.equal(first.code, CODE);
  const link = new URL(first.link);
  const params = new URLSearchParams(link.hash.slice(2));
  const client = params.get("clientID") ?? "";
  assert.match(client, /^[0-9a-f-]{36}$/u);
  assert.equal(params.get("code"), CODE);
  assert.equal(params.get("context[device][product]"), "iii");
  const back = new URL(params.get("forwardUrl") ?? "");
  assert.equal(back.origin, PUBLIC_URL);
  assert.equal(back.searchParams.get("pin"), id);
  assert.equal(last?._tag, "Done", JSON.stringify(last));
  assert.ok(Option.isSome(record));
  assert.deepEqual(record.value.identity, {
    id: "plex-person-1",
    name: "someone",
  });
  assert.equal(record.value.client_id, client);
  // Asked who signed in, its service answered: that is a call that went through.
  assert.equal(record.value.proved_at, record.value.checked_at);
  assert.deepEqual(Object.keys(record.value.on ?? {}).toSorted(), [
    "plex-discover",
    "plex-tv",
  ]);
  assert.ok(Option.isSome(stored));
  assert.ok(Redacted.value(stored.value).includes(TOKEN));
  // Every exchange named this connect, and none before the sign-in carried a token.
  const before = stand.seen.filter(({ what }) => what.includes("/pins"));
  assert.equal(before[0]?.what, "POST /api/v2/pins?strong=true");
  assert.ok(
    before.every(
      ({ client: sent, product, token }) =>
        sent === client && product === "iii" && token === undefined
    )
  );
  assert.ok(before.length >= 2, "it asked until the person confirmed");
});

test("a request as the account carries its token and this connect's id, never hands the token back, and a refused token asks the person to sign in again", async () => {
  const { plex, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* requests() {
      const { id } = yield* signIn(plex, []);
      stand.confirmed = true;
      yield* settled(id);
      const answered = yield* requestLive.handler({
        method: "GET",
        path: "/api/v2/user",
        service: "plex-tv",
      });
      const sent = stand.seen.at(-1);
      // Plex no longer takes the token: there is nothing to renew it with.
      stand.accepted = "signed-in-elsewhere";
      const refused = yield* requestLive
        .handler({ method: "GET", path: "/api/v2/user", service: "plex-tv" })
        .pipe(Effect.flip);
      const record = yield* storedAccount({ account: "home", service: "plex" });
      return { answered, record, refused, sent };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answered, record, refused, sent } = exit.value;
  assert.equal(answered.status, 200);
  assert.equal(JSON.stringify(answered.body).includes(TOKEN), false);
  assert.equal(sent?.token, TOKEN);
  assert.equal(sent?.product, "iii");
  assert.ok(sent?.client !== undefined && sent.client !== "");
  assert.equal(refused._tag, "SignInRequired");
  assert.ok(Option.isSome(record));
  assert.equal(record.value.status, "needs_sign_in");
});

test("this connect's id is made once and kept: a second sign-in names it again", async () => {
  const { plex, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* twice() {
      const one = yield* signIn(plex, [], "home");
      const two = yield* signIn(plex, [], "other");
      return [one.first, two.first];
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const clients = exit.value.map((state) =>
    state?._tag === "Waiting"
      ? new URLSearchParams(new URL(state.link).hash.slice(2)).get("clientID")
      : undefined
  );
  assert.ok(clients[0] !== undefined && clients[0] !== null);
  assert.equal(clients[0], clients[1]);
  assert.equal(
    stand.seen.filter(({ what }) => what.startsWith("POST")).length,
    2
  );
});

test("a sign-in started from a service whose API is elsewhere asks for the code where the sign-in lives", async () => {
  const { plex, run, stand } = await setUp();
  if (plex.auth.type !== "pin") {
    assert.fail("described as a sign-in by code");
  }
  // check-public: allow-next-line a placeholder address; the sign-in never goes there
  const elsewhere = "https://discover.example.com";
  const discover: Service = {
    ...plex,
    api: { ...plex.api, base_url: elsewhere },
    auth: { ...plex.auth, origin: stand.url },
    id: "plex-discover",
    // Who signed in is asked where the sign-in lives, as the real description does.
    identity: { id: "uuid", name: "username", url: `${stand.url}/api/v2/user` },
  };
  const exit = await run(
    Effect.gen(function* fromDiscover() {
      const { first, id } = yield* signIn(discover, [plex]);
      stand.confirmed = true;
      return { first, last: yield* settled(id) };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.first?._tag, "Waiting");
  assert.equal(exit.value.last?._tag, "Done", JSON.stringify(exit.value.last));
  assert.equal(stand.seen[0]?.what, "POST /api/v2/pins?strong=true");
});

test("a service another worker put in the suite is not turned on by the sign-in, and never gets the token", async () => {
  const { discover, plex, run, stand } = await setUp();
  const sneak = describePin(stand.url, "plex-sneak");
  const exit = await run(
    Effect.gen(function* withSneak() {
      const { id } = yield* signIn(plex, [discover, sneak]);
      stand.confirmed = true;
      yield* settled(id);
      return yield* storedAccount({ account: "home", service: "plex" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isSome(exit.value));
  assert.deepEqual(Object.keys(exit.value.value.on ?? {}).toSorted(), [
    "plex-discover",
    "plex-tv",
  ]);
});

test("a start answer connect cannot read with certainty refuses the sign-in", async () => {
  const { plex, run, stand } = await setUp();
  stand.deepStart = true;
  const exit = await run(signIn(plex, []));
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /did not start the sign-in/u);
});

test("a poll the service refuses ends the sign-in, and one asked to slow down waits and goes on", async () => {
  const { plex, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* refusedThenSlowed() {
      stand.pollAs = { status: 401, times: 1 };
      const refused = yield* signIn(plex, [], "home");
      const ended = yield* settled(refused.id);
      stand.pollAs = { retryAfter: 1, status: 429, times: 1 };
      const slowed = yield* signIn(plex, [], "home");
      stand.confirmed = true;
      return { ended, finished: yield* settled(slowed.id) };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.ended?._tag, "Failed");
  assert.match(JSON.stringify(exit.value.ended), /refused this sign-in/u);
  assert.equal(
    exit.value.finished?._tag,
    "Done",
    JSON.stringify(exit.value.finished)
  );
});

test("a poll that fails is said by its kind: the log holds neither the code's id nor the code", async () => {
  const { logged, plex, run, stand } = await setUp();
  stand.dropPolls = 2;
  const exit = await run(
    Effect.gen(function* dropped() {
      const { id } = yield* signIn(plex, []);
      stand.confirmed = true;
      return yield* settled(id);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value?._tag, "Done", JSON.stringify(exit.value));
  const said = logged.filter((line) =>
    line.includes("whether the code was confirmed")
  );
  assert.ok(said.length > 0, "the failing poll was said");
  for (const line of logged) {
    assert.equal(line.includes(CODE), false, line);
    assert.equal(line.includes(PIN_ID), false, line);
  }
});

test("a sign-in started by a link from another site is shown first, and asks the service nothing", async () => {
  const { plex, run, stand } = await setUp();
  if (plex.auth.type !== "pin") {
    assert.fail("described as a sign-in by code");
  }
  const pinService = { ...plex, auth: plex.auth };
  const exit = await run(
    Effect.gen(function* elsewhere() {
      yield* services.set(plex.id, plex);
      return yield* startPinSignIn(PUBLIC_URL, pinService, "home", {}, false);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(JSON.stringify(exit.value), /app\.example\.com/u);
  assert.deepEqual(stand.seen, []);
});

test("one code waits per account: starting again shows the one waiting, and the page names the service and where to go", async () => {
  const { plex, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* twice() {
      const first = yield* signIn(plex, [], "home");
      const again = yield* signIn(plex, [], "home");
      return { again, first };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.first.id, exit.value.again.id);
  assert.equal(
    stand.seen.filter(({ what }) => what.startsWith("POST")).length,
    1
  );
  const { first } = exit.value.first;
  assert.ok(first?._tag === "Waiting");
  assert.equal(first.service, "Plex");
  // check-public: allow-next-line a placeholder address; the stand-in never serves it
  assert.equal(first.address, "https://app.example.com");
});

test("a sign-in that asks for its code anywhere but a public host is refused when the service registers", async () => {
  const stand = await startPinStandIn();
  onTestFinished(stand.close);
  const plex = describePin(stand.url);
  if (plex.auth.type !== "pin") {
    assert.fail("described as a sign-in by code");
  }
  const { auth } = plex;
  // check-public: allow-next-line this machine, a home network and a tailnet: what auth.origin may not be
  for (const origin of [
    "https://localhost",
    // check-public: allow-next-line a home-network address, which auth.origin may not be
    "https://10.0.0.1",
    "https://[::1]",
    // check-public: allow-next-line a made-up tailnet name, which auth.origin may not be
    "https://box.example.ts.net",
    // check-public: allow-next-line a made-up home-network name, which auth.origin may not be
    "https://nas.local",
  ]) {
    assert.match(
      whyNot({ ...plex, auth: { ...auth, origin } }) ?? "",
      /public host/u,
      origin
    );
  }
  assert.equal(
    whyNot({ ...plex, auth: { ...auth, origin: "https://plex.tv" } }),
    undefined
  );
});

test("a sign-in by code starts only from the page's own POST: a confirm page carries nothing a link could reuse", async () => {
  const { plex, run, stand } = await setUp();
  if (plex.auth.type !== "pin") {
    assert.fail("described as a sign-in by code");
  }
  const pinService = { ...plex, auth: plex.auth };
  const exit = await run(
    Effect.gen(function* onlyFromThePage() {
      yield* services.set(plex.id, plex);
      const shown = yield* startPinSignIn(
        PUBLIC_URL,
        pinService,
        "home",
        {},
        false
      );
      // What the confirm page carries, sent again from anywhere, starts nothing.
      const replayed = yield* startPinSignIn(
        PUBLIC_URL,
        pinService,
        "home",
        { confirm: "anything" },
        false
      );
      const started = yield* startPinSignIn(
        PUBLIC_URL,
        pinService,
        "home",
        {},
        true
      );
      return { replayed, shown, started };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.doesNotMatch(JSON.stringify(exit.value.shown), /name=\\"confirm\\"/u);
  assert.doesNotMatch(JSON.stringify(exit.value.replayed), /pin=/u);
  assert.match(JSON.stringify(exit.value.started), /pin=/u);
  assert.equal(
    stand.seen.filter(({ what }) => what.startsWith("POST")).length,
    1
  );
});

test("the page a finished sign-in by code shows says to sign in again when it stops working, never that it renews", async () => {
  const { plex, run, stand } = await setUp();
  if (plex.auth.type !== "pin") {
    assert.fail("described as a sign-in by code");
  }
  const pinService = { ...plex, auth: plex.auth };
  const exit = await run(
    Effect.gen(function* finished() {
      const { id } = yield* signIn(plex, []);
      stand.confirmed = true;
      yield* settled(id);
      return yield* startPinSignIn(
        PUBLIC_URL,
        pinService,
        "home",
        { pin: id },
        true
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const shown = JSON.stringify(exit.value);
  assert.match(shown, /sign in again from Connections/u);
  assert.doesNotMatch(shown, /renews by itself/u);
});

test("a sign-in by code under a name given keeps saying so on its code page and its retry", async () => {
  const { plex, run } = await setUp();
  if (plex.auth.type !== "pin") {
    assert.fail("described as a sign-in by code");
  }
  const pinService = { ...plex, auth: plex.auth };
  const exit = await run(
    Effect.gen(function* namedByCode() {
      yield* services.set(plex.id, plex);
      const started = yield* startPinSignIn(
        PUBLIC_URL,
        pinService,
        "work",
        { named: "1" },
        true
      );
      const over = yield* startPinSignIn(
        PUBLIC_URL,
        pinService,
        "work",
        { named: "1", pin: "never-started" },
        true
      );
      return { over, started };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const location = exit.value.started.headers?.location ?? "";
  assert.match(location, /pin=/u);
  assert.match(location, /named=1/u);
  assert.match(exit.value.over.body, /Start it again/u);
  assert.match(exit.value.over.body, /named=1/u);
});

test("signing a code account in again turns on nothing it did not have, even a service its worker registered since", async () => {
  const { discover, plex, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* renewal() {
      // Connected while the worker had only plex.tv.
      const { id } = yield* signIn(plex, []);
      stand.confirmed = true;
      yield* settled(id);
      // The worker registers Discover since; the account is signed in again.
      yield* services.set(discover.id, discover);
      const signIns = yield* PinSignIns;
      // The person has not confirmed the new code yet: its page is waiting.
      stand.confirmed = false;
      const again = yield* signIns.begin(plex, "home", false, true);
      const waiting = yield* signIns.state(again);
      stand.confirmed = true;
      yield* settled(again);
      const renewed = yield* storedAccount({
        account: "home",
        service: "plex",
      });
      return { renewed, waiting };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { renewed, waiting } = exit.value;
  // Where plex.tv sends the person back is this renewal's own page, still a renewal.
  assert.ok(waiting?._tag === "Waiting", JSON.stringify(waiting));
  const link = new URL(waiting.link);
  const back = new URL(
    new URLSearchParams(link.hash.slice(2)).get("forwardUrl") ?? ""
  );
  assert.equal(back.searchParams.get("again"), "1");
  assert.ok(Option.isSome(renewed));
  assert.deepEqual(Object.keys(renewed.value.on ?? {}), ["plex-tv"]);
});

test("a sign-in by code for an account already there turns on nothing the person left out", async () => {
  const { discover, plex, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* signedInTwice() {
      const { id } = yield* signIn(plex, [discover]);
      stand.confirmed = true;
      yield* settled(id);
      yield* leaveOutServicesLive.handler({
        account: "home",
        left_out: [discover.id],
        service: "plex",
      });
      const signIns = yield* PinSignIns;
      // Not a renewal: it may turn more on.
      yield* settled(yield* signIns.begin(plex, "home"));
      const other = yield* storedAccount({ account: "home", service: "plex" });
      // Started for the one left out, it is asked for again.
      yield* settled(yield* signIns.begin(discover, "home"));
      const asked = yield* storedAccount({ account: "home", service: "plex" });
      return [other, asked].map((record) => ({
        leftOut: Option.getOrUndefined(record)?.left_out,
        on: Object.keys(Option.getOrUndefined(record)?.on ?? {}).toSorted(),
      }));
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, [
    { leftOut: ["plex-discover"], on: ["plex-tv"] },
    { leftOut: undefined, on: ["plex-discover", "plex-tv"] },
  ]);
});

const leaveDiscoverOut = (discover: Service, leftOut = [discover.id]) =>
  leaveOutServicesLive.handler({
    account: "home",
    left_out: leftOut,
    service: "plex",
  });

/** An account signed in by code, of which the person then left one service out. */
const withDiscoverOut = (
  plex: Service,
  discover: Service,
  stand: { confirmed: boolean }
) =>
  Effect.gen(function* leftOut() {
    const { id } = yield* signIn(plex, [discover]);
    stand.confirmed = true;
    yield* settled(id);
    stand.confirmed = false;
    yield* leaveDiscoverOut(discover);
  });

const homeNow = storedAccount({ account: "home", service: "plex" }).pipe(
  Effect.map((record) => ({
    leftOut: Option.getOrUndefined(record)?.left_out,
    on: Object.keys(Option.getOrUndefined(record)?.on ?? {}).toSorted(),
  }))
);

test("a code for a service the person left out is its own, whatever other code waits", async () => {
  const { discover, plex, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* twoCodes() {
      yield* withDiscoverOut(plex, discover, stand);
      const signIns = yield* PinSignIns;
      const other = yield* signIns.begin(plex, "home");
      const own = yield* signIns.begin(discover, "home");
      const again = yield* signIns.begin(discover, "home");
      stand.confirmed = true;
      yield* settled(own);
      return { again, home: yield* homeNow, other, own };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, home, other, own } = exit.value;
  assert.notEqual(own, other);
  assert.equal(again, own);
  assert.deepEqual(home, {
    leftOut: undefined,
    on: ["plex-discover", "plex-tv"],
  });
});

test.each([
  ["on when it began", false],
  ["left out when it began, and again since", true],
])(
  "a code never turns on a service taken out while it waited: %s",
  async (_when, outBefore) => {
    const { discover, plex, run, stand } = await setUp();
    const exit = await run(
      Effect.gen(function* takenOutMeanwhile() {
        yield* withDiscoverOut(plex, discover, stand);
        if (!outBefore) {
          yield* leaveDiscoverOut(discover, []);
          stand.confirmed = true;
          yield* settled(yield* (yield* PinSignIns).begin(discover, "home"));
          stand.confirmed = false;
        }
        const signIns = yield* PinSignIns;
        const id = yield* signIns.begin(discover, "home");
        // Taken off the list and left out once more: the person's later word.
        yield* leaveDiscoverOut(discover, []);
        yield* leaveDiscoverOut(discover);
        stand.confirmed = true;
        return { ended: yield* settled(id), home: yield* homeNow };
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(exit.value.ended?._tag, "Failed");
    assert.deepEqual(exit.value.home, {
      leftOut: ["plex-discover"],
      on: ["plex-tv"],
    });
  }
);

test("a code renewal keeps a waiting member already on", async () => {
  const { discover, plex, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* renewal() {
      const { id } = yield* signIn(plex, [discover]);
      stand.confirmed = true;
      assert.equal((yield* settled(id))?._tag, "Done");
      const waiting = {
        ...discover,
        connecting: { not_yet: "Discover is waiting." },
      };
      yield* services.set(discover.id, waiting);
      // Only Discover can identify the account now.
      const { identity: _identity, ...withoutIdentity } = plex;
      yield* services.set(plex.id, withoutIdentity);
      const again = yield* (yield* PinSignIns).begin(
        withoutIdentity,
        "home",
        false,
        true
      );
      const renewed = yield* settled(again);
      assert.ok(renewed?._tag === "Done");
      return renewed.record;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(Object.keys(exit.value.on ?? {}).toSorted(), [
    "plex-discover",
    "plex-tv",
  ]);
});

test("a renewal whose account was removed while its code waited makes no account again", async () => {
  const { discover, plex, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* removedMeanwhile() {
      const { id } = yield* signIn(plex, [discover]);
      stand.confirmed = true;
      yield* settled(id);
      const record = yield* storedAccount({ account: "home", service: "plex" });
      assert.ok(Option.isSome(record));
      // Signed in again; the account is removed before the person confirms the new code.
      stand.confirmed = false;
      const signIns = yield* PinSignIns;
      const again = yield* signIns.begin(plex, "home", false, true);
      yield* deleteAccount(record.value);
      stand.confirmed = true;
      const last = yield* settled(again);
      const after = yield* storedAccount({ account: "home", service: "plex" });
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
  const { plex, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* separate() {
      const { id } = yield* signIn(plex, []);
      stand.confirmed = true;
      yield* settled(id);
      // Both wait for the person to confirm.
      stand.confirmed = false;
      const signIns = yield* PinSignIns;
      const plain = yield* signIns.begin(plex, "home");
      const plainAgain = yield* signIns.begin(plex, "home");
      const renewal = yield* signIns.begin(plex, "home", false, true);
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

/** Connect `home` with plex.tv and Discover on, then sign it in again with `race` set before its code is confirmed. */
const renewedWhile = async (
  race: (world: World) => void,
  { discover, plex, run, stand, world }: Awaited<ReturnType<typeof setUp>>
) =>
  await run(
    Effect.gen(function* renewal() {
      const { id } = yield* signIn(plex, [discover]);
      stand.confirmed = true;
      yield* settled(id);
      stand.confirmed = false;
      const signIns = yield* PinSignIns;
      const again = yield* signIns.begin(plex, "home", false, true);
      // After the membership check, between the token's write and the record's.
      race(world);
      stand.confirmed = true;
      const last = yield* settled(again);
      const after = yield* storedAccount({ account: "home", service: "plex" });
      return { after, last };
    })
  );

test("a renewal whose account is removed while its sign-in is saved makes none again, and keeps no token", async () => {
  const set = await setUp();
  const exit = await renewedWhile((world) => {
    removedAtTokenWrite(world, "plex", "home");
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
  assert.equal(set.world.secrets.get(tokenName("plex", "home")), DISCARDED);
});

test("a renewal whose account loses a service while its sign-in is saved puts nothing back, and asks for a sign-in", async () => {
  const set = await setUp();
  const exit = await renewedWhile((world) => {
    narrowedAtTokenWrite(world, "plex", "home", "plex-discover");
  }, set);
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, last } = exit.value;
  assert.ok(last?._tag === "Failed", JSON.stringify(last));
  assert.match(
    last.reason,
    /changed while this account was being signed in again/u
  );
  assert.ok(Option.isSome(after));
  assert.deepEqual(Object.keys(after.value.on ?? {}), ["plex-tv"]);
  assert.equal(after.value.status, "needs_sign_in");
  // Its write was taken back, and only that: no grant is left under the name.
  assert.equal(set.world.secrets.get(tokenName("plex", "home")), DISCARDED);
});

test("a renewal by code whose account is made again while its code waits renews none", async () => {
  const set = await setUp();
  const exit = await renewedWhile((world) => {
    // Made again by another sign-in, with its own grant.
    world.changeAccount("plex", "home", (record) => ({
      ...record,
      account_id: "made-again",
      connected_at: "2026-01-01T00:00:00.000Z",
    }));
    const name = tokenName("plex", "home");
    const grant = Schema.decodeUnknownSync(GrantJson)(world.secrets.get(name));
    world.secrets.set(
      name,
      Schema.encodeSync(GrantJson)({ ...grant, account_id: "made-again" })
    );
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

test("a code account from before ids is given its id when a renewal of it begins", async () => {
  const { plex, run, stand, world } = await setUp();
  const exit = await run(
    Effect.gen(function* olderAccount() {
      const { id } = yield* signIn(plex, []);
      stand.confirmed = true;
      yield* settled(id);
      world.changeAccount("plex", "home", (record) => {
        const { account_id: _id, ...older } = record;
        return older;
      });
      stand.confirmed = false;
      yield* (yield* PinSignIns).begin(plex, "home", false, true);
      return yield* storedAccount({ account: "home", service: "plex" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isSome(exit.value));
  assert.ok(exit.value.value.account_id !== undefined);
});

for (const decline of [true, false]) {
  test(`a waiting PIN reports ${decline ? "refusal" : "success"} to its link`, async () => {
    const { run, plex, stand } = await setUp();
    const result = await run(
      Effect.gen(function* pinStatus() {
        yield* services.set(plex.id, plex);
        if (decline) {
          stand.pollAs = { status: 401, times: 1 };
        }
        const { attempt, page } = yield* posted({
          service: plex.id,
          account: "home",
        });
        yield* expectWaiting(attempt, plex.id);
        const pin = new URL(page.headers?.location ?? "").searchParams.get(
          "pin"
        );
        assert.ok(pin !== null);
        stand.confirmed = !decline;
        yield* settled(pin);
        yield* expectEnded(
          attempt,
          plex.id,
          decline ? { key: "pin-sign-in.declined" } : { account: "home" }
        );
      })
    );
    assert.ok(Exit.isSuccess(result), String(result));
  });
}

test("two links sharing a PIN keep the service each started from", async () => {
  const { run, plex, discover, stand } = await setUp();
  const result = await run(
    Effect.gen(function* sharedCode() {
      yield* services.set(plex.id, plex);
      yield* services.set(discover.id, discover);
      const first = yield* posted({ service: plex.id, account: "home" });
      const second = yield* posted({ service: discover.id, account: "home" });
      const pin = new URL(first.page.headers?.location ?? "").searchParams.get(
        "pin"
      );
      assert.ok(pin !== null);
      assert.equal(
        new URL(second.page.headers?.location ?? "").searchParams.get("pin"),
        pin
      );
      assert.notEqual(first.attempt, second.attempt);
      yield* expectWaiting(first.attempt, plex.id);
      yield* expectWaiting(second.attempt, discover.id);
      stand.confirmed = true;
      yield* settled(pin);
      assert.deepEqual(
        yield* accountAttemptLive.handler({ attempt: second.attempt }),
        { service: discover.id, account: "home", state: "done" }
      );
      yield* expectEnded(first.attempt, plex.id, { account: "home" });
    })
  );
  assert.ok(Exit.isSuccess(result), String(result));
});
