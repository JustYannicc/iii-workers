// A service that declares discovered items may hand their tokens back at any path, in any form:
// every answer of it has each item's token blanked, the list read first when none is kept. And
// a host pattern that offers alternatives is refused. Against the stand-in plex.tv on loopback.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { FetchHttpClient } from "effect/http";
import { waitFor } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import type { Kept } from "../src/answer-kept.ts";
import type { Discovered, Service, Withheld } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { listLimitsLive } from "../src/limits.ts";
import { PinSignIns } from "../src/pin-sign-in.ts";
import { whyNot as whyNotSaid } from "../src/services.ts";
import { makeWorld, open } from "./harness.ts";
import { describePin, ITEM_TOKEN, startPinStandIn } from "./pin-stand-in.ts";

/** Why connect refuses a description, as the words it says. */
const whyNot = (service: Parameters<typeof whyNotSaid>[0]) =>
  whyNotSaid(service)?.text;

// Who registered the service, as connect records it when a worker registers one.
process.env.CONNECT_SERVICE_OWNERS = JSON.stringify({ "plex-tv": "plex" });

/** What a declaration lists its paths' answers keep. */
type DeclaredAnswers = NonNullable<Discovered["answers"]>;

const DISCOVERED: Discovered = {
  bounds: {
    address_group: 1,
    host: String.raw`^([0-9a-f-]+)\.([0-9a-f]{32})\.plex\.direct$`,
    last_if: "/relay",
    local_if: "/local",
    private_if: "/owned",
    same_group: 2,
  },
  cache_seconds: 300,
  from: { path: "/api/v2/resources" },
  id: "/clientIdentifier",
  items: "",
  token: "/accessToken",
  uri: "/uri",
  uris: "/connections",
  answers: [
    {
      keeps: {
        list: { fields: { clientIdentifier: "string", name: "string" } },
      },
      path: "/api/v2/devices",
    },
    { keeps: "string", path: "/api/v2/moved" },
    {
      keeps: {
        fields: {
          blanked: "string",
          empty: "string",
          next: "string",
          note: "string",
          notes: { list: "string" },
          thumb: "string",
          value: "string",
        },
      },
      path: "/api/v2/note",
    },
  ],
};

/** The stand-in plex.tv's account, its servers declared, signed in by code. */
const signedIn = async (
  withhold: readonly Withheld[] = [],
  pass_headers: readonly string[] = [],
  answers?: DeclaredAnswers
) => {
  const stand = await startPinStandIn();
  const world = open(makeWorld());
  onTestFinished(async () => {
    await world.close();
    await stand.close();
  });
  const plain = describePin(stand.url);
  const plex: Service = {
    ...plain,
    api: {
      ...plain.api,
      discovered:
        answers === undefined ? DISCOVERED : { ...DISCOVERED, answers },
      pass_headers,
      withhold,
    },
  };
  const signIn = Effect.gen(function* signingIn() {
    yield* services.set(plex.id, plex);
    const signIns = yield* PinSignIns;
    const id = yield* signIns.begin(plex, "home");
    stand.confirmed = true;
    yield* waitFor(
      "the sign-in by code to finish",
      signIns.state(id).pipe(Effect.map((now) => now?._tag !== "Waiting"))
    );
  });
  return { plex, signIn, stand, ...world };
};

test("an item's token is blanked from an answer at another path, before the list was ever read", async () => {
  const { run, signIn, stand } = await signedIn();
  const exit = await run(
    Effect.gen(function* olderList() {
      yield* signIn;
      // Nothing is kept yet: connect reads the declared list first, then blanks what it holds.
      const first = yield* requestLive.handler({
        method: "GET",
        path: "/api/v2/devices",
        service: "plex-tv",
      });
      const again = yield* requestLive.handler({
        method: "GET",
        path: "/api/v2/devices",
        service: "plex-tv",
      });
      return { again, first };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const answer of [exit.value.first, exit.value.again]) {
    assert.equal(answer.status, 200);
    assert.equal(JSON.stringify(answer.body).includes(ITEM_TOKEN), false);
  }
  // The list was read once, and kept for the second request.
  assert.equal(
    stand.seen.filter(({ what }) => what.startsWith("GET /api/v2/resources"))
      .length,
    1
  );
});

test("a host pattern that offers alternatives is refused when the service registers", async () => {
  const stand = await startPinStandIn();
  onTestFinished(stand.close);
  const plain = describePin(stand.url);
  const declared = (host: string): Service => ({
    ...plain,
    api: {
      ...plain.api,
      discovered: { ...DISCOVERED, bounds: { ...DISCOVERED.bounds, host } },
    },
  });
  assert.equal(whyNot(declared(DISCOVERED.bounds.host)), undefined);
  for (const host of [
    String.raw`^([0-9a-f-]+)\.(.*)|(z)\.plex\.direct$`,
    String.raw`^(?:([0-9a-f-]+)\.(.+)|(z))\.plex\.direct$`,
  ]) {
    assert.match(whyNot(declared(host)) ?? "", /no alternation/u, host);
  }
  // A | inside a character class is a character, not an alternative.
  assert.equal(
    whyNot(declared(String.raw`^([0-9a-f|-]+)\.([0-9a-f]{32})\.plex\.direct$`)),
    undefined
  );
});

test("two requests at once, with nothing kept, read the list once", async () => {
  const { run, signIn, stand } = await signedIn();
  const exit = await run(
    Effect.gen(function* together() {
      yield* signIn;
      const ask = requestLive.handler({
        method: "GET",
        path: "/api/v2/devices",
        service: "plex-tv",
      });
      return yield* Effect.all([ask, ask], { concurrency: 2 });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(
    stand.seen.filter(({ what }) => what.startsWith("GET /api/v2/resources"))
      .length,
    1
  );
});

/** A server's token the list did not hold when it was read. */
const ADDED_TOKEN = "stand-in-added-server-0123456789";

/** A server's token with no credential's word in it, so only where it is written gives it away. */
const PLAIN_TOKEN = "plainvalue0123456789abcdef";

/** The older list of the account's servers, asked for as a worker would. */
/** The same servers as JSON at another path, asked for as a worker would. */
const devicesList = requestLive.handler({
  method: "GET",
  path: "/api/v2/devices",
  service: "plex-tv",
});

/** Whatever the test answers, at a path whose string fields are declared. */
const noteRead = requestLive.handler({
  method: "GET",
  path: "/api/v2/note",
  service: "plex-tv",
});

const olderList = requestLive.handler({
  method: "GET",
  path: "/api/resources",
  service: "plex-tv",
});

/** That a value reached the caller in no form: neither in an answer handed back nor a failure. */
const reachedNobody = (exit: Exit.Exit<unknown, unknown>, value: string) => {
  assert.equal(String(exit).includes(value), false);
  if (Exit.isSuccess(exit)) {
    assert.equal(JSON.stringify(exit.value).includes(value), false);
  }
};

/** How often the declared list was read. */
const listReads = (stand: { readonly seen: readonly { what: string }[] }) =>
  stand.seen.filter(({ what }) => what.startsWith("GET /api/v2/resources"))
    .length;

test("a rate refusal while listing targets reaches the account before discovery fails", async () => {
  const { run, signIn } = await signedIn();
  const exit = await run(
    Effect.gen(function* refusedList() {
      yield* signIn;
      const failed = yield* devicesList.pipe(
        Effect.provideService(FetchHttpClient.Fetch, async (input) => {
          const url = new URL(
            input instanceof Request ? input.url : String(input)
          );
          assert.equal(url.pathname, "/api/v2/resources");
          await Promise.resolve();
          return Response.json(
            {},
            { status: 429, headers: { "Retry-After": "90" } }
          );
        }),
        Effect.flip
      );
      assert.equal(failed._tag, "ServiceUnavailable");
      return yield* listLimitsLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [entry] = exit.value.accounts;
  assert.ok(entry?.refused_at !== undefined);
  assert.equal(entry.account, "home");
  assert.equal(entry.retry_at, entry.refused_at + 90_000);
});

test("a server added inside the cache window has its token blanked: its answer makes connect read the list again", async () => {
  const { run, signIn, stand } = await signedIn();
  const exit = await run(
    Effect.gen(function* addedSince() {
      yield* signIn;
      yield* devicesList;
      // Added after that read, well inside cache_seconds and the few seconds a read stands in.
      stand.items.push({ id: "added", token: ADDED_TOKEN });
      return yield* devicesList;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const answer = JSON.stringify(exit.value);
  assert.equal(answer.includes(ADDED_TOKEN), false);
  assert.equal(answer.includes(ITEM_TOKEN), false);
  assert.ok(answer.includes('"clientIdentifier":"added"'));
  assert.equal(listReads(stand), 2);
});

test("an answer naming a server the list does not hold is withheld, not sent unblanked", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderOnly.push({ id: "unlisted", token: ADDED_TOKEN });
  const exit = await run(
    Effect.gen(function* unlisted() {
      yield* signIn;
      return yield* devicesList;
    })
  );
  assert.ok(Exit.isFailure(exit));
  const failure = String(exit);
  assert.match(failure, /ServiceUnavailable/u);
  assert.match(failure, /names an item the account's list does not hold/u);
  assert.equal(failure.includes(ADDED_TOKEN), false);
  // Read once to blank, and once more because the answer named a server it did not hold.
  assert.equal(listReads(stand), 2);
});

test("a token under the item's field that connect does not know never reaches the caller, even beside a known id", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderOnly.push({ id: "rented", token: ADDED_TOKEN });
  const exit = await run(
    Effect.gen(function* unknownToken() {
      yield* signIn;
      return yield* devicesList;
    })
  );
  reachedNobody(exit, ADDED_TOKEN);
});

test("a token under another credential field the service names never reaches the caller: the field is not one the worker keeps", async () => {
  // A name with no token, secret or password in it: only the service's withhold says it is one,
  // and at another path, so nothing blanks it here by structure.
  const { run, signIn, stand } = await signedIn([
    { fields: ["serverKey"], path: "/api/v2/user" },
  ]);
  stand.olderOnly.push({
    field: "serverKey",
    id: "rented",
    token: ADDED_TOKEN,
  });
  const exit = await run(
    Effect.gen(function* otherField() {
      yield* signIn;
      return yield* devicesList;
    })
  );
  reachedNobody(exit, ADDED_TOKEN);
});

test("a short token of a server added inside the cache window is blanked too", async () => {
  const { run, signIn, stand } = await signedIn();
  const short = "abc1234";
  const exit = await run(
    Effect.gen(function* shortToken() {
      yield* signIn;
      yield* devicesList;
      stand.items.push({ id: "added", token: short });
      return yield* devicesList;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(JSON.stringify(exit.value).includes(short), false);
});

test("a token in a header the service answers with never reaches the caller: headers are no declared field", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderHeaders.link = `<https://plex.tv/next?X-Plex-Token=${ADDED_TOKEN}>; rel="next"`;
  const exit = await run(
    Effect.gen(function* inHeader() {
      yield* signIn;
      return yield* devicesList;
    })
  );
  reachedNobody(exit, ADDED_TOKEN);
});

test("asking again and again for what the list does not hold reads it again once, not each time", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderOnly.push({ id: "unlisted", token: ADDED_TOKEN });
  const exit = await run(
    Effect.gen(function* again() {
      yield* signIn;
      const tries = [devicesList, devicesList, devicesList].map(Effect.exit);
      return yield* Effect.all(tries);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(exit.value.every(Exit.isFailure));
  // One read to blank the first answer, and one more because it named a server the list did not
  // hold; the later answers are withheld on that read.
  assert.equal(listReads(stand), 2);
});

const ODDLY_HELD = [
  [
    "inside CDATA",
    `<MediaContainer><Device clientIdentifier="rented"><accessToken><![CDATA[${ADDED_TOKEN}]]></accessToken></Device></MediaContainer>`,
  ],
  ["as a list", `{"tokens":["${ADDED_TOKEN}"]}`],
  ["as an object", `{"server token":{"value":"${ADDED_TOKEN}"}}`],
] as const;

for (const [how, body] of ODDLY_HELD) {
  test(`a credential ${how} is withheld`, async () => {
    const { run, signIn, stand } = await signedIn();
    stand.olderBody = body;
    const exit = await run(
      Effect.gen(function* oddlyHeld() {
        yield* signIn;
        return yield* olderList;
      })
    );
    assert.ok(Exit.isFailure(exit));
    assert.match(String(exit), /is withheld/u);
    assert.equal(String(exit).includes(ADDED_TOKEN), false);
  });
}

test("a header the service passes on and names as a credential never reaches the caller", async () => {
  const { run, signIn, stand } = await signedIn(
    ["x-server-key"],
    ["x-server-key"]
  );
  stand.olderHeaders["x-server-key"] = ADDED_TOKEN;
  const exit = await run(
    Effect.gen(function* namedHeader() {
      yield* signIn;
      return yield* devicesList;
    })
  );
  reachedNobody(exit, ADDED_TOKEN);
});

test("a long answer of unclosed tags named like a credential is judged in time, and withheld", async () => {
  const { run, signIn, stand } = await signedIn();
  // Judged by whether it mentions a credential at all, in one pass however its tags are left.
  stand.olderBody = "<accessToken a ".repeat(80_000);
  const exit = await run(
    Effect.gen(function* unclosed() {
      yield* signIn;
      return yield* olderList;
    })
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit).slice(0, 2000), /is withheld/u);
});

test("an answer that is not JSON and mentions a credential is withheld, even with every token known blanked", async () => {
  const { run, signIn, stand } = await signedIn();
  const exit = await run(
    Effect.gen(function* markup() {
      yield* signIn;
      return yield* olderList;
    })
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /is withheld/u);
  assert.equal(String(exit).includes(ITEM_TOKEN), false);
  // Nothing a read could add makes such an answer safe: the list was read once, to blank.
  assert.equal(listReads(stand), 1);
});

const SPELLED_THROUGH = [
  ["an escaped name", String.raw`{"accessToken":"${ADDED_TOKEN}"}`],
  [
    "a percent-encoded address",
    `{"thumb":"/photo?url=%2Fx%3FX-Plex-Token%3D${ADDED_TOKEN}"}`,
  ],
] as const;

for (const [how, body] of SPELLED_THROUGH) {
  test(`a credential spelled through ${how} never reaches the caller`, async () => {
    const { run, signIn, stand } = await signedIn();
    stand.olderBody = body;
    const exit = await run(
      Effect.gen(function* spelled() {
        yield* signIn;
        return yield* noteRead;
      })
    );
    reachedNobody(exit, ADDED_TOKEN);
    reachedNobody(exit, PLAIN_TOKEN);
  });
}

test("a value of megabytes under a credential's name is dropped, without a pattern's stack", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderBody = `{"token":"${"a".repeat(9 * 1024 * 1024)}"}`;
  const exit = await run(
    Effect.gen(function* large() {
      yield* signIn;
      return yield* noteRead;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit).slice(0, 300));
  assert.deepEqual(exit.value.body, {});
});

const IN_A_STRING = [
  [
    "JSON written into a string, naming a server the list does not hold",
    JSON.stringify({
      value: JSON.stringify({ clientIdentifier: "unlisted" }),
    }),
  ],
  [
    "a header written into a string",
    JSON.stringify({ value: `X-Plex-Token: ${ADDED_TOKEN}` }),
  ],
  [
    "an escaped quote before its value",
    JSON.stringify({ note: `token=\\"${ADDED_TOKEN}` }),
  ],
  [
    "a line break after its name",
    JSON.stringify({ note: `accessToken:\n  ${ADDED_TOKEN}` }),
  ],
  [
    "an XML attribute escaped into a string",
    JSON.stringify({ note: `accessToken=&quot;${ADDED_TOKEN}&quot;` }),
  ],
  [
    "JSON written into a string twice",
    JSON.stringify({
      note: JSON.stringify(JSON.stringify({ accessToken: ADDED_TOKEN })),
    }),
  ],
  [
    "a name spelled through an entity and then a percent",
    JSON.stringify({ thumb: `/photo?X-Plex-&#x25;54oken=${ADDED_TOKEN}` }),
  ],
  [
    "a value opening with a bracket",
    JSON.stringify({ note: `error: {"accessToken":["${ADDED_TOKEN}"]}` }),
  ],
  [
    "a value in angle brackets",
    JSON.stringify({ note: `token=<${ADDED_TOKEN}>` }),
  ],
  [
    "a second separator before its value",
    JSON.stringify({ note: `X-Plex-Token: : ${ADDED_TOKEN}` }),
  ],
  [
    "a name encoded four times over",
    JSON.stringify({ next: `/x?X-Plex-Token%2525253D${ADDED_TOKEN}` }),
  ],
  [
    "a named entity for its equals sign",
    JSON.stringify({ next: `/x?X-Plex-Token&equals;${ADDED_TOKEN}` }),
  ],
  [
    "a key of an object",
    JSON.stringify({
      [`https://plex.tv/?X-Plex-%54oken=${PLAIN_TOKEN}`]: { a: 1 },
    }),
  ],
  [
    "a key whose value is blank",
    JSON.stringify({ [`https://plex.tv/?X-Plex-Token=${PLAIN_TOKEN}`]: null }),
  ],
  [
    "a hash written as name => value",
    JSON.stringify({ note: `{"token" => "${ADDED_TOKEN}"}` }),
  ],
  [
    "a backslash before its value",
    JSON.stringify({ note: `token=[withheld]\\${ADDED_TOKEN}` }),
  ],
  [
    "a value following the blanked one",
    JSON.stringify({ thumb: `/photo?X-Plex-Token=[withheld]${ADDED_TOKEN}` }),
  ],
] as const;

for (const [how, body] of IN_A_STRING) {
  test(`a credential in ${how} never reaches the caller`, async () => {
    const { run, signIn, stand } = await signedIn();
    stand.olderBody = body;
    const exit = await run(
      Effect.gen(function* inString() {
        yield* signIn;
        return yield* noteRead;
      })
    );
    reachedNobody(exit, ADDED_TOKEN);
    reachedNobody(exit, PLAIN_TOKEN);
  });
}

test("a list of hundreds of thousands of values is walked without overflowing the stack", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderBody = JSON.stringify(Array.from({ length: 300_000 }, () => 1));
  const exit = await run(
    Effect.gen(function* longList() {
      yield* signIn;
      return yield* devicesList;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit).slice(0, 300));
});

test("an empty or blanked credential in an address passes, and the rest of the answer with it", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderBody = JSON.stringify({
    blanked: "/photo?X-Plex-Token=[withheld]&width=10",
    empty: "/photo?X-Plex-Token=&width=10",
  });
  const exit = await run(
    Effect.gen(function* emptyOrBlanked() {
      yield* signIn;
      return yield* noteRead;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a kept string that is JSON is blanked, that string alone", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderBody = JSON.stringify({
    note: JSON.stringify(JSON.stringify(JSON.stringify({ any: "thing" }))),
  });
  const exit = await run(
    Effect.gen(function* deepInStrings() {
      yield* signIn;
      return yield* noteRead;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.body, { note: "[withheld]" });
});

test("an answer not of the declared kind at its top is withheld whole", async () => {
  const { run, signIn, stand } = await signedIn();
  // A list of servers was declared; this is a number.
  stand.olderBody = "5";
  const exit = await run(
    Effect.gen(function* notDeclared() {
      yield* signIn;
      return yield* devicesList;
    })
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /is withheld/u);
});

test("many kept strings that are JSON are each blanked, quickly", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderBody = JSON.stringify({
    notes: Array.from({ length: 2000 }, () => "[]"),
  });
  const exit = await run(
    Effect.gen(function* manyLookAlikes() {
      yield* signIn;
      return yield* noteRead;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.body, {
    notes: Array.from({ length: 2000 }, () => "[withheld]"),
  });
});

test("strings that only start like JSON are not tried as JSON, however many", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderBody = JSON.stringify({
    notes: Array.from({ length: 300_000 }, () => "{"),
  });
  const exit = await run(
    Effect.gen(function* halfOpen() {
      yield* signIn;
      return yield* noteRead;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit).slice(0, 300));
});

test("a content type the service answers with never reaches the caller", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderHeaders["content-type"] = `application/json; token=${ADDED_TOKEN}`;
  const exit = await run(
    Effect.gen(function* contentType() {
      yield* signIn;
      return yield* devicesList;
    })
  );
  reachedNobody(exit, ADDED_TOKEN);
});

test("an answer at a path its worker did not declare is withheld whole", async () => {
  const { run, signIn } = await signedIn();
  const exit = await run(
    Effect.gen(function* undeclared() {
      yield* signIn;
      return yield* requestLive.handler({
        method: "GET",
        path: "/api/v2/user",
        service: "plex-tv",
      });
    })
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /did not declare it/u);
});

test("only the fields a worker declared reach the caller, of the declared types", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderBody = JSON.stringify({
    note: "kept",
    notes: ["one", 2, "three"],
    thumb: 7,
    undeclared: "dropped",
  });
  const exit = await run(
    Effect.gen(function* declaredOnly() {
      yield* signIn;
      return yield* noteRead;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.body, { note: "kept", notes: ["one", "three"] });
});

/** A declaration this many lists deep. */
const listsDeep = (levels: number): Kept => {
  let kept: Kept = "string";
  for (let level = 0; level < levels; level += 1) {
    kept = { list: kept };
  }
  return kept;
};

const KEPT_REFUSED = [
  ["a field named like a credential", { fields: { authToken: "string" } }],
  ["the item token's field", { list: { fields: { accesstoken: "string" } } }],
  ["a field the service withholds", { fields: { serverKey: "string" } }],
  ["a field named like a key", { fields: { api_key: "string" } }],
  ["a field holding a JWT", { fields: { jwt: "string" } }],
  ["a field holding a cookie", { fields: { "Set-Cookie": "string" } }],
  ["a field holding a session", { fields: { sessionId: "string" } }],
  ["fields deeper than are read", listsDeep(17)],
] as const;

for (const [what, keeps] of KEPT_REFUSED) {
  test(`a declaration keeping ${what} is refused when the service registers`, async () => {
    const stand = await startPinStandIn();
    onTestFinished(stand.close);
    const plain = describePin(stand.url);
    const service: Service = {
      ...plain,
      api: {
        ...plain.api,
        discovered: { ...DISCOVERED, answers: [{ keeps, path: "/api/x" }] },
        withhold: ["serverKey"],
      },
    };
    assert.match(whyNot(service) ?? "", /api\.discovered\.answers/u);
  });
}

test("a declaration naming a path twice, or with a query, is refused", async () => {
  const stand = await startPinStandIn();
  onTestFinished(stand.close);
  const plain = describePin(stand.url);
  const declared = (answers: DeclaredAnswers): Service => ({
    ...plain,
    api: { ...plain.api, discovered: { ...DISCOVERED, answers } },
  });
  assert.equal(whyNot(declared(DISCOVERED.answers ?? [])), undefined);
  assert.match(
    whyNot(
      declared([
        { keeps: "string", path: "/api/x" },
        { keeps: "number", path: "/api/x" },
      ])
    ) ?? "",
    /twice/u
  );
  assert.match(
    whyNot(declared([{ keeps: "string", path: "/api/x?y=1" }])) ?? "",
    /without a query/u
  );
});

const HEADERS_DROPPED = [
  ["a Retry-After that is no number", { "retry-after": ADDED_TOKEN }],
  ["a location", { location: `https://example.com/next/${ADDED_TOKEN}` }],
  ["a header the service passes on", { "x-server-key": ADDED_TOKEN }],
] as const;

for (const [what, headers] of HEADERS_DROPPED) {
  test(`${what} never reaches the caller: only counts are kept of the headers`, async () => {
    const { run, signIn, stand } = await signedIn([], ["x-server-key"]);
    Object.assign(stand.olderHeaders, headers);
    stand.olderBody = JSON.stringify({ note: "kept" });
    const exit = await run(
      Effect.gen(function* headerDropped() {
        yield* signIn;
        return yield* noteRead;
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    reachedNobody(exit, ADDED_TOKEN);
    assert.equal(exit.value.content_type, "application/json");
  });
}

test("a count in Retry-After and a rate limit's headers reach the caller", async () => {
  const { run, signIn, stand } = await signedIn();
  Object.assign(stand.olderHeaders, {
    "retry-after": "30",
    "x-ratelimit-remaining": "99",
  });
  stand.olderBody = JSON.stringify({ note: "kept" });
  const exit = await run(
    Effect.gen(function* counted() {
      yield* signIn;
      return yield* noteRead;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.headers?.["retry-after"], "30");
  assert.equal(exit.value.headers?.["x-ratelimit-remaining"], "99");
});

test("a shared server named like an assignment shows blanked, and the list still comes back", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderBody = JSON.stringify([
    { clientIdentifier: "rented", name: "Secret: Lair" },
    { clientIdentifier: "rented", name: "Movies" },
  ]);
  const exit = await run(
    Effect.gen(function* namedLikeOne() {
      yield* signIn;
      return yield* devicesList;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.body, [
    { clientIdentifier: "rented", name: "[withheld]" },
    { clientIdentifier: "rented", name: "Movies" },
  ]);
});

test("a rate limit's header under a name of the service's choosing is dropped", async () => {
  const { run, signIn, stand } = await signedIn();
  Object.assign(stand.olderHeaders, {
    "x-ratelimit-anything-at-all": "12",
    "x-ratelimit-remaining": "3",
  });
  stand.olderBody = JSON.stringify({ note: "kept" });
  const exit = await run(
    Effect.gen(function* chosenName() {
      yield* signIn;
      return yield* noteRead;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.headers, { "x-ratelimit-remaining": "3" });
});

test("a redirect is the answer: it is not followed, and its location does not come back", async () => {
  const { run, signIn, stand } = await signedIn();
  // An account that reaches no server: no token to blank, which alone would stop a redirect.
  stand.items.splice(0);
  const exit = await run(
    Effect.gen(function* moved() {
      yield* signIn;
      return yield* requestLive.handler({
        method: "GET",
        path: "/api/v2/moved",
        service: "plex-tv",
      });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status, 302);
  assert.deepEqual(exit.value.headers, {});
  assert.equal(
    stand.seen.some(({ what }) => what.startsWith("GET /api/v2/note")),
    false
  );
});

/** What a worker reading plex.tv at a path gets back of its answer. */
const plexTvRead = (path: string) =>
  requestLive
    .handler({ method: "GET", path, service: "plex-tv" })
    .pipe(Effect.map(({ body }) => body));

test("a declaration as Plex makes keeps every field the worker reads of plex.tv, and nothing else", async () => {
  // As workers/plex declares them; its own tests run plex.tv's answers through its declaration
  // and read them with its own schemas.
  const { run, signIn } = await signedIn(
    [],
    [],
    [
      {
        keeps: {
          list: {
            fields: {
              clientIdentifier: "string",
              name: "string",
              owned: "boolean",
              provides: "string",
            },
          },
        },
        path: "/api/v2/resources",
      },
      { keeps: { fields: { uuid: "string" } }, path: "/api/v2/user" },
      {
        keeps: { fields: { consent: "boolean" } },
        path: "/api/v2/user/view_state_sync",
      },
    ]
  );
  const exit = await run(
    Effect.gen(function* plexDeclared() {
      yield* signIn;
      return {
        servers: yield* plexTvRead("/api/v2/resources"),
        sync: yield* plexTvRead("/api/v2/user/view_state_sync"),
        user: yield* plexTvRead("/api/v2/user"),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    servers: [
      {
        clientIdentifier: "rented",
        name: "Server rented",
        owned: false,
        provides: "server",
      },
    ],
    sync: { consent: true },
    user: { uuid: "plex-person-1" },
  });
});

test.each([true, false])(
  "the account keeps the retry date before discovery filters the answer (declared %s)",
  async (declared) => {
    const { run, signIn, stand } = await signedIn(
      [],
      [],
      declared ? DISCOVERED.answers : []
    );
    const retry = new Date(Date.now() + 120_000).toUTCString();
    stand.olderStatus = 429;
    Object.assign(stand.olderHeaders, { "retry-after": retry });
    stand.olderBody = JSON.stringify({ message: ADDED_TOKEN });
    const exit = await run(
      Effect.gen(function* filteredRefusal() {
        yield* signIn;
        if (declared) {
          const answer = yield* devicesList;
          assert.equal(answer.status, 429);
          assert.deepEqual(answer.headers, {});
          assert.equal(answer.body, null);
        } else {
          const failure = yield* Effect.flip(devicesList);
          assert.equal(failure._tag, "ServiceUnavailable");
        }
        return yield* listLimitsLive.handler({});
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    reachedNobody(exit, ADDED_TOKEN);
    const [entry] = exit.value.accounts;
    assert.equal(entry?.retry_at, Date.parse(retry));
    assert.equal(entry?.account, "home");
  }
);

test("a refusal whose body is not what was declared comes back as its status and counts", async () => {
  const { run, signIn, stand } = await signedIn();
  stand.olderStatus = 429;
  Object.assign(stand.olderHeaders, { "retry-after": "30" });
  stand.olderBody = JSON.stringify({ errors: [{ message: ADDED_TOKEN }] });
  const exit = await run(
    Effect.gen(function* refused() {
      yield* signIn;
      return yield* devicesList;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  reachedNobody(exit, ADDED_TOKEN);
  assert.equal(exit.value.status, 429);
  assert.equal(exit.value.body, null);
  assert.deepEqual(exit.value.headers, { "retry-after": "30" });
});

test("a refusal at a path its worker did not declare is withheld whole", async () => {
  const { run, signIn } = await signedIn();
  const exit = await run(
    Effect.gen(function* undeclaredRefusal() {
      yield* signIn;
      // The stand-in answers 404 here, a path no declaration names.
      return yield* requestLive.handler({
        method: "GET",
        path: "/api/v2/nowhere",
        service: "plex-tv",
      });
    })
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /did not declare it/u);
});

test("a registration saved before answers were declared is still found, and keeps nothing", async () => {
  const { run, signIn, stand, plex } = await signedIn();
  const { answers: _declared, ...saved } = DISCOVERED;
  const exit = await run(
    Effect.gen(function* savedBefore() {
      yield* signIn;
      // As a service registered before the field existed: its record holds no answers.
      yield* services.set(plex.id, {
        ...plex,
        api: { ...plex.api, discovered: saved },
      });
      return yield* Effect.exit(devicesList);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // The service is known, not lost: its answer is withheld whole, with the reason.
  assert.ok(Exit.isFailure(exit.value));
  assert.doesNotMatch(String(exit.value), /UnknownService/u);
  assert.match(String(exit.value), /did not declare it/u);
  reachedNobody(exit.value, ITEM_TOKEN);
  assert.ok(
    stand.seen.some(({ what }) => what.startsWith("GET /api/v2/devices"))
  );
});
