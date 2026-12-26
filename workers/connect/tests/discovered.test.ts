// Origins an account discovers (api.discovered), as Plex's servers are: which of an item's
// addresses may carry its token, each bound a test that fails when it is loosened, and a request
// to a target through connect's own `send`, with fetch standing in for the network.
import assert from "node:assert/strict";

import { Effect, Exit, Fiber, Layer, Option, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { createLogger } from "evlog";
import { EvlogLogger, testLayer } from "iii-effect";
import { test } from "vitest";

import { Announce, PublicUrl } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import {
  answerOf,
  asksForList,
  send as sendOnce,
  whyNotList,
} from "../src/api.ts";
import type { Discovered, Service } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { answeredWithItems } from "../src/discovered-answers.ts";
import { choose, itemsOf } from "../src/discovered-bounds.ts";
import { discoveryLive, sendToTarget } from "../src/discovered.ts";
import { whyNot as whyNotSaid } from "../src/services.ts";
import { defaults, settings } from "../src/settings.ts";

/** Why connect refuses a description, as the words it says. */
const whyNot = (service: Parameters<typeof whyNotSaid>[0]) =>
  whyNotSaid(service)?.text;

const OWN = "a".repeat(32);
const OTHER = "b".repeat(32);

/** A request at another path than the list's, as a worker sends it. */
const AT_OTHER_PATH = { base64: false, path: "/other" } as const;

const PLEX: Discovered = {
  bounds: {
    address_group: 1,
    host: String.raw`^([0-9a-f-]+)\.([0-9a-f]{32})\.plex\.direct$`,
    last_if: "/relay",
    local_if: "/local",
    private_if: "/owned",
    same_group: 2,
  },
  cache_seconds: 300,
  from: { path: "/api/v2/resources", query: { includeHttps: "1" } },
  id: "/clientIdentifier",
  items: "",
  token: "/accessToken",
  uri: "/uri",
  uris: "/connections",
  answers: [
    {
      keeps: { fields: { clientIdentifier: "string", note: "string" } },
      path: "/other",
    },
  ],
};

const service: Service = {
  api: { base_url: "https://clients.plex.tv", discovered: PLEX },
  auth: { in: "header", name: "X-Plex-Token", type: "api_key" },
  id: "plex-tv",
  name: "Plex",
};

const ACCOUNT_TOKEN = "account-token-of-the-person";

/** One address of a server, as plex.tv lists it. */
const address = (
  ip: string,
  hash = OWN,
  extra: { readonly nearby?: boolean; readonly relay?: boolean } = {}
) => ({
  local: extra.nearby ?? false,
  relay: extra.relay ?? false,
  uri: `https://${ip.replaceAll(/[.:]/gu, "-")}.${hash}.plex.direct:32400`,
});

/** A server as plex.tv lists it. */
const server = (
  id: string,
  owned: boolean | string,
  connections: readonly ReturnType<typeof address>[]
) => ({
  accessToken: `token-of-${id}-long-enough`,
  clientIdentifier: id,
  connections,
  owned,
  provides: "server",
});

const origin = (ip: string, hash = OWN) =>
  `https://${ip.replaceAll(/[.:]/gu, "-")}.${hash}.plex.direct:32400`;

/** Where a request to `target` may go, among these servers. */
const originsFor = (
  servers: readonly ReturnType<typeof server>[],
  target = "rented"
) => choose(PLEX, itemsOf(PLEX, servers), target)?.origins ?? [];

test("a public address of a server shared with the account is used", () => {
  assert.deepEqual(
    originsFor([server("rented", false, [address("93.184.216.7")])]),
    [origin("93.184.216.7")]
  );
});

test("only an address listed for that server: another server's addresses are never chosen", () => {
  const servers = [
    server("rented", false, [address("93.184.216.7")]),
    server("mine", true, [address("93.184.216.4", OTHER)]),
  ];
  assert.deepEqual(originsFor(servers), [origin("93.184.216.7")]);
  assert.deepEqual(originsFor(servers, "unknown"), []);
});

test("an address that is not https is refused", () => {
  const listed = server("rented", false, [address("93.184.216.7")]);
  const plain = {
    ...listed,
    connections: [
      {
        ...address("93.184.216.7"),
        uri: origin("93.184.216.7").replace("https:", "http:"),
      },
    ],
  };
  const choice = choose(PLEX, itemsOf(PLEX, [plain]), "rented");
  assert.deepEqual(choice?.origins, []);
  assert.deepEqual(choice?.refused, { not_https: 1 });
});

test("a host that is not plex.direct, or only ends like it, is refused", () => {
  const away = [
    "https://93-184-216-7.example.com:32400",
    `https://93-184-216-7.${OWN}.plex.direct.example.com:32400`,
    `https://x.93-184-216-7.${OWN}.plex.direct:32400`,
    `https://user:pass@93-184-216-7.${OWN}.plex.direct:32400`,
  ];
  for (const uri of away) {
    const choice = choose(
      PLEX,
      itemsOf(PLEX, [
        server("rented", false, [{ local: false, relay: false, uri }]),
      ]),
      "rented"
    );
    assert.deepEqual(choice?.origins, [], uri);
  }
});

test("a host must match the pattern whole: an alternative that matches only a prefix is not enough", () => {
  // Starts with ^ and ends with $, yet its first alternative is anchored at the start only.
  const loose: Discovered = {
    ...PLEX,
    bounds: {
      ...PLEX.bounds,
      host: String.raw`^([0-9a-f-]+)\.([0-9a-f]{32})\.plex\.direct|$`,
    },
  };
  const uri = `https://93-184-216-7.${OWN}.plex.direct.example.com:32400`;
  const choice = choose(
    loose,
    itemsOf(loose, [
      server("rented", false, [{ local: false, relay: false, uri }]),
    ]),
    "rented"
  );
  assert.deepEqual(choice?.origins, []);
  assert.deepEqual(choice?.refused, { host: 1 });
});

test("an address naming another server's certificate is refused, and so is every address of a server whose addresses disagree", () => {
  const borrowed = [
    server("rented", false, [address("93.184.216.7", OTHER)]),
    server("mine", true, [address("93.184.216.4", OTHER)]),
  ];
  assert.deepEqual(originsFor(borrowed), []);
  assert.deepEqual(choose(PLEX, itemsOf(PLEX, borrowed), "rented")?.refused, {
    certificate: 1,
  });
  const mixed = [
    server("rented", false, [
      address("93.184.216.7"),
      address("93.184.216.8", OTHER),
    ]),
  ];
  assert.deepEqual(originsFor(mixed), []);
});

test("loopback, link-local, unspecified, multicast, tailnet, documentation and benchmarking addresses are never used, even for a server the account owns", () => {
  const never = [
    "127.0.0.1",
    // check-public: allow-next-line a link-local address, which every machine has
    "169.254.10.1",
    "0.0.0.0",
    "224.0.0.1",
    // check-public: allow-next-line the first address of the shared range (RFC 6598), standing for a tailnet
    "100.64.0.1",
    // check-public: allow-next-line an address in the shared range (RFC 6598), standing for a tailnet
    "100.100.100.100",
    "::1",
    "fe80::1",
    // 127.0.0.1 written as IPv6, as a dashed host can spell it.
    "::ffff:7f00:1",
    // check-public: allow-next-line NAT64, 6to4, IPv4-compatible and site-local IPv6, and Tailscale's IPv6 range
    "64:ff9b::7f00:1",
    "2002:7f00:1::1",
    "::7f00:1",
    "fec0::1",
    // check-public: allow-next-line an address in Tailscale's IPv6 range, standing for a tailnet
    "fd7a:115c:a1e0::1",
    // check-public: allow-next-line documentation and benchmarking ranges (RFC 5737, 2544, 3849, 6890), where no server lives
    "192.0.2.10",
    "198.51.100.4",
    "203.0.113.7",
    "198.18.0.1",
    "2001:db8::1",
    "192.0.0.8",
  ];
  for (const ip of never) {
    assert.deepEqual(
      originsFor([server("rented", true, [address(ip)])]),
      [],
      ip
    );
  }
});

test("private addresses and addresses marked local are used only for a server the account owns", () => {
  // check-public: allow-next-line one address of each private range, standing for a home network
  for (const ip of ["10.0.0.5", "172.16.3.4", "192.168.1.20", "fd00::5"]) {
    assert.deepEqual(
      originsFor([server("rented", false, [address(ip)])]),
      [],
      ip
    );
    assert.deepEqual(
      originsFor([server("rented", true, [address(ip)])]),
      [origin(ip)],
      ip
    );
  }
  const local = address("93.184.216.7", OWN, { nearby: true });
  assert.deepEqual(originsFor([server("rented", false, [local])]), []);
  assert.deepEqual(originsFor([server("rented", true, [local])]), [
    origin("93.184.216.7"),
  ]);
});

test("only an owned flag that is exactly true opens private addresses", () => {
  for (const owned of ["1", "true"]) {
    assert.deepEqual(
      // check-public: allow-next-line a private-range address, standing for a home network
      originsFor([server("rented", owned, [address("192.168.1.20")])]),
      []
    );
  }
});

test("relays are tried after every direct address", () => {
  const servers = [
    server("rented", false, [
      address("93.184.216.9", OWN, { relay: true }),
      address("93.184.216.7"),
    ]),
  ];
  assert.deepEqual(originsFor(servers), [
    origin("93.184.216.7"),
    origin("93.184.216.9"),
  ]);
});

test("the answer that lists the servers never passes their tokens on, though the service does not name the field", () => {
  const listed = Buffer.from(
    JSON.stringify([server("rented", false, [address("93.184.216.7")])])
  );
  const { body } = answerOf(
    service,
    ["/api/v2/resources?includeHttps=1"],
    listed,
    "application/json"
  );
  assert.equal(JSON.stringify(body).includes("token-of-rented"), false);
});

test("a declaration connect cannot hold to its bounds is refused when the service registers", () => {
  const declared = (bounds: Partial<Discovered["bounds"]>) => ({
    ...service,
    api: {
      ...service.api,
      discovered: { ...PLEX, bounds: { ...PLEX.bounds, ...bounds } },
    },
  });
  assert.equal(whyNot(service), undefined);
  assert.match(
    whyNot(
      declared({ host: String.raw`([0-9a-f-]+)\.([0-9a-f]{32})\.plex\.direct` })
    ) ?? "",
    /starts with \^/u
  );
  assert.match(whyNot(declared({ same_group: 3 })) ?? "", /groups/u);
  assert.match(whyNot(declared({ address_group: 2 })) ?? "", /groups/u);
  assert.match(whyNot(declared({ host: "^([$" })) ?? "", /regular expression/u);
});

const RECORD: AccountRecord = {
  account: "home",
  connected_at: "2026-12-14T00:00:00.000Z",
  identity: { id: "1", name: "someone" },
  scopes: [],
  service: "plex-tv",
  status: "connected",
};

interface Exchange {
  readonly url: string;
  readonly token: string | null;
}

const IDENTITY = { method: "GET", path: "/identity" } as const;
/** connect's `sendToTarget` against plex.tv and servers that answer as `answer` says. */
const world = (
  answer: (url: URL) => Response | Error | "silent" | "unreachable",
  request: Parameters<typeof sendToTarget>[3] = IDENTITY
) => {
  const exchanges: Exchange[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    await Promise.resolve();
    const url = new URL(input instanceof Request ? input.url : String(input));
    exchanges.push({
      token: new Headers(init?.headers).get("x-plex-token"),
      url: url.href,
    });
    const answered = answer(url);
    if (answered === "silent") {
      return await Promise.withResolvers<Response>().promise;
    }
    if (answered === "unreachable" || answered instanceof Error) {
      throw new TypeError("fetch failed", {
        cause: answered instanceof Error ? answered : undefined,
      });
    }
    return answered;
  };
  const credentials = Credentials.of({
    accept: () => Effect.die("not used"),
    broken: () =>
      Effect.succeed("http://127.0.0.1:3111/connect/start?service=plex-tv"),
    discard: () => Effect.die("not used"),
    device: () => Effect.die("not used"),
    forget: () => Effect.die("not used"),
    holds: () => Effect.die("not used"),
    machineHeld: () => Effect.succeed(Option.none()),
    machineTokenOf: () => Effect.succeed(undefined),
    pendingGrants: Effect.die("not used"),
    reviewScopes: () => Effect.die("not used"),
    save: () => Effect.die("not used"),
    stored: () => Effect.succeed(Option.none()),
    token: () => Effect.succeed(Redacted.make(ACCOUNT_TOKEN)),
    trial: () => Effect.die("not used"),
  });
  const layer = Layer.mergeAll(
    FetchHttpClient.layer.pipe(
      Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))
    ),
    settings.of(defaults),
    Layer.succeed(Credentials, credentials),
    discoveryLive,
    TestClock.layer(),
    // What credentials need of the engine; the stand-in above asks nothing of them.
    testLayer(),
    Layer.succeed(Announce, { send: () => Effect.void }),
    Layer.succeed(PublicUrl, {
      get: Effect.succeed("http://127.0.0.1:3111"),
      tailnet: Effect.succeed(""),
    })
  );
  const run = async <A, E>(
    effect: (
      send: (
        target: string,
        record?: AccountRecord
      ) => ReturnType<typeof sendToTarget>
    ) => Effect.Effect<
      A,
      E,
      Effect.Services<ReturnType<typeof sendToTarget>> | TestClock.TestClock
    >
  ) =>
    await Effect.runPromiseExit(
      effect((target, record = RECORD) =>
        sendToTarget(service, PLEX, record, request, target)
      ).pipe(Effect.provide(layer))
    );
  return { exchanges, run };
};

const LISTING = "https://clients.plex.tv/api/v2/resources?includeHttps=1";

test("a request to a target goes to its address with its own token, and nothing of either token comes back", async () => {
  const { exchanges, run } = world((url) =>
    url.hostname === "clients.plex.tv"
      ? Response.json([server("rented", false, [address("93.184.216.7")])])
      : Response.json({
          echoed: `token-of-rented-long-enough ${ACCOUNT_TOKEN}`,
        })
  );
  const exit = await run((send) => send("rented"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exchanges, [
    { token: ACCOUNT_TOKEN, url: LISTING },
    {
      token: "token-of-rented-long-enough",
      url: `${origin("93.184.216.7")}/identity`,
    },
  ]);
  const said = JSON.stringify(exit.value.body);
  assert.equal(said.includes("token-of-rented"), false);
  assert.equal(said.includes(ACCOUNT_TOKEN), false);
});

test("a target's redirect is never followed, to another origin or its own", async () => {
  const { exchanges, run } = world((url) =>
    url.hostname === "clients.plex.tv"
      ? Response.json([server("rented", false, [address("93.184.216.7")])])
      : new Response(null, {
          headers: { location: "https://example.com/away" },
          status: 302,
        })
  );
  const exit = await run((send) => send("rented"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status, 302);
  assert.equal(exchanges.length, 2);
});

test("an address that does not answer gives way to the next, and the relay comes last", async () => {
  const { exchanges, run } = world((url) => {
    if (url.hostname === "clients.plex.tv") {
      return Response.json([
        server("rented", false, [
          address("93.184.216.9", OWN, { relay: true }),
          address("93.184.216.7"),
        ]),
      ]);
    }
    return url.hostname.startsWith("93-184-216-7")
      ? "unreachable"
      : Response.json({ ok: true });
  });
  const exit = await run((send) => send("rented"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exchanges.map(({ url }) => url),
    [
      LISTING,
      `${origin("93.184.216.7")}/identity`,
      `${origin("93.184.216.9")}/identity`,
    ]
  );
});

/** A server at two addresses, the first of which fails so: where a request went, and how it ended. */
const atTwo = async (
  first: Error | "silent",
  request: Parameters<typeof world>[1]
) => {
  const { exchanges, run } = world((url) => {
    if (url.hostname === "clients.plex.tv") {
      return Response.json([
        server("rented", false, [
          address("93.184.216.7"),
          address("93.184.216.9", OWN, { relay: true }),
        ]),
      ]);
    }
    return url.hostname.startsWith("93-184-216-7")
      ? first
      : Response.json({ ok: true });
  }, request);
  const exit = await run((send) =>
    Effect.gen(function* sends() {
      const sent = yield* Effect.forkChild(send("rented"));
      yield* TestClock.adjust("31 seconds");
      return yield* Fiber.join(sent);
    })
  );
  return { exit, tried: exchanges.length - 1 };
};
const broke = (code: string, syscall?: string) =>
  Object.assign(new Error(code), { code, syscall });
const UNSURE = /Nobody can tell whether the change was made/u;

test("a change that may have arrived at one address is not sent to the next", async () => {
  const change = { method: "PUT", path: "/library" } as const;
  const search = { method: "POST", path: "/search", reads: true } as const;
  const open = [broke("UND_ERR_SOCKET"), "silent"] as const;
  const changed = await Promise.all(
    open.map(async (first) => await atTwo(first, change))
  );
  for (const { exit, tried } of changed) {
    assert.equal(tried, 1);
    assert.match(String(exit), UNSURE);
  }
  const others = await Promise.all([
    ...open.map(async (first) => await atTwo(first, search)),
    // Neither of these was ever sent there.
    atTwo(broke("ECONNREFUSED", "connect"), change),
    atTwo(broke("ERR_TLS_CERT_ALTNAME_INVALID"), change),
  ]);
  for (const { exit, tried } of others) {
    assert.equal(tried, 2);
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
});

test("the list is kept for cache_seconds, then read again", async () => {
  const { exchanges, run } = world((url) =>
    url.hostname === "clients.plex.tv"
      ? Response.json([server("rented", false, [address("93.184.216.7")])])
      : Response.json({ ok: true })
  );
  const exit = await run((send) =>
    Effect.gen(function* twice() {
      yield* send("rented");
      yield* send("rented");
      yield* TestClock.adjust(`${PLEX.cache_seconds} seconds`);
      yield* send("rented");
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exchanges.filter(({ url }) => url === LISTING).length, 2);
});

test("a list read for an account is not used for another stored under its name, nor once it is signed in anew", async () => {
  const { exchanges, run } = world((url) =>
    url.hostname === "clients.plex.tv"
      ? Response.json([server("rented", false, [address("93.184.216.7")])])
      : Response.json({ ok: true })
  );
  const first = { ...RECORD, account_id: "first", grant_generation: "one" };
  const exit = await run((send) =>
    Effect.gen(function* others() {
      yield* send("rented", first);
      // A given name is no other account.
      yield* send("rented", { ...first, title: "mine" });
      yield* send("rented", { ...first, account_id: "second" });
      yield* send("rented", { ...first, grant_generation: "two" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exchanges.filter(({ url }) => url === LISTING).length, 3);
});

test("a target that refuses its token, or is missing from a kept list, has the list read again at once", async () => {
  let listing = 0;
  const { exchanges, run } = world((url) => {
    if (url.hostname === "clients.plex.tv") {
      listing += 1;
      return Response.json([
        server("rented", false, [address("93.184.216.7")]),
        ...(listing > 1
          ? [server("new", false, [address("93.184.216.20", "c".repeat(32))])]
          : []),
      ]);
    }
    return listing === 1
      ? new Response(null, { status: 401 })
      : Response.json({ ok: true });
  });
  const exit = await run((send) =>
    Effect.gen(function* refusedThenNew() {
      // The first read is fresh: its target's refusal is the answer.
      const first = yield* send("rented");
      assert.equal(first.status, 401);
      // Past the few seconds a read stands in for another, the kept list, which does not
      // hold "new", is read again, and holds it now.
      yield* TestClock.adjust("11 seconds");
      const second = yield* send("new");
      assert.equal(second.status, 200);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exchanges.filter(({ url }) => url === LISTING).length, 2);
});

test("a target the account does not reach is refused by name, without sending anything to it", async () => {
  // check-public: allow-next-line a private-range address, standing for a home network
  const athome = [server("rented", false, [address("10.0.0.5")])];
  const { exchanges, run } = world((url) =>
    url.hostname === "clients.plex.tv"
      ? Response.json(athome)
      : Response.json({ ok: true })
  );
  const missing = await run((send) => send("elsewhere"));
  assert.ok(Exit.isFailure(missing));
  assert.match(String(missing), /lists no such target/u);
  assert.equal(String(missing).includes("elsewhere"), false);
  const fenced = await run((send) => send("rented"));
  assert.ok(Exit.isFailure(fenced));
  assert.match(String(fenced), /private 1/u);
  assert.equal(
    exchanges.every(({ url }) => url === LISTING),
    true
  );
});

test("a request to a target goes only to a path of it: an identity address or an input in its body is refused before anything is read", async () => {
  const { exchanges, run } = world(() => Response.json({ ok: true }));
  const elsewhere = await run(() =>
    sendToTarget(
      service,
      PLEX,
      RECORD,
      {
        method: "GET",
        path: "/identity",
        url: "https://clients.plex.tv/api/v2/user",
      },
      "rented"
    )
  );
  assert.ok(Exit.isFailure(elsewhere));
  assert.match(String(elsewhere), /not to another address/u);
  const input = await run(() =>
    sendToTarget(
      service,
      PLEX,
      RECORD,
      {
        body: { note: { $input: "secret-of-the-person" } },
        method: "POST",
        path: "/notes",
      },
      "rented"
    )
  );
  assert.ok(Exit.isFailure(input));
  assert.match(String(input), /carries no input/u);
  assert.deepEqual(exchanges, []);
});

test("a list nested past what connect reads with certainty is refused, not walked", async () => {
  // The list inside 600 lists, deeper than the 512 levels connect reads any answer to.
  const levels = 600;
  const deep = `${"[".repeat(levels)}${JSON.stringify([server("rented", false, [address("93.184.216.7")])])}${"]".repeat(levels)}`;
  const { exchanges, run } = world((url) =>
    url.hostname === "clients.plex.tv"
      ? new Response(deep, { headers: { "content-type": "application/json" } })
      : Response.json({ ok: true })
  );
  const exit = await run((send) => send("rented"));
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /cannot be read with certainty/u);
  assert.deepEqual(
    exchanges.map(({ url }) => url),
    [LISTING]
  );
});

test("the list is the list however it is asked for: in another case, with an extension or more segments", () => {
  for (const path of [
    "/api/v2/resources",
    "/API/v2/Resources",
    "/api/v2/resources.json",
    "/api/v2/resources.xml",
    "/api/v2/resources/",
    "/api/v2/resources/x",
    "/api/v2/resources;x",
    "/api/v2;y/resources",
  ]) {
    assert.equal(asksForList(service, path), true, path);
  }
  assert.equal(asksForList(service, "/api/v2/user"), false);
  assert.match(
    whyNotList(service, {
      accept: "application/xml",
      method: "GET",
      path: "/api/v2/resources",
    })?.text ?? "",
    /JSON only/u
  );
  assert.equal(
    whyNotList(service, { method: "GET", path: "/api/v2/resources" }),
    undefined
  );
});

/** A service that hands an item token back in a plain-text answer. */
const echoToken = async () => {
  await Promise.resolve();
  return new Response("token-of-rented-long-enough", {
    headers: { "content-type": "text/plain" },
  });
};

test("an answer to the list in anything but JSON passes nothing of it on, and kept item tokens are blanked whatever the form", async () => {
  const xml = Buffer.from(
    '<MediaContainer><Device clientIdentifier="rented" accessToken="token-of-rented-long-enough"/></MediaContainer>'
  );
  for (const path of ["/api/v2/resources", "/API/v2/resources.xml"]) {
    const { body } = answerOf(service, [path], xml, "application/xml");
    assert.equal(JSON.stringify(body).includes("token-of-rented"), false, path);
  }
  // Sent as connect sends it, the kept item token among what is blanked.
  const exit = await Effect.runPromiseExit(
    sendOnce(
      service,
      Redacted.make(ACCOUNT_TOKEN),
      { method: "GET", path: "/api/v2/user" },
      [Redacted.make("token-of-rented-long-enough")]
    ).pipe(
      Effect.provide(
        Layer.merge(
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, echoToken))
          ),
          settings.of(defaults)
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(String(exit.value.body).includes("token-of-rented"), false);
});

test("a list naming one id twice is refused whole", async () => {
  const { exchanges, run } = world((url) =>
    url.hostname === "clients.plex.tv"
      ? Response.json([
          server("rented", false, [address("93.184.216.7", "c".repeat(32))]),
          server("rented", true, [address("93.184.216.8")]),
        ])
      : Response.json({ ok: true })
  );
  const exit = await run((send) => send("rented"));
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /more than one item under the same id/u);
  assert.deepEqual(
    exchanges.map(({ url }) => url),
    [LISTING]
  );
});

test("the list is read without following a redirect", async () => {
  const { exchanges, run } = world((url) =>
    url.hostname === "clients.plex.tv"
      ? new Response(null, {
          headers: { location: "https://example.com/list" },
          status: 302,
        })
      : Response.json({ ok: true })
  );
  const exit = await run((send) => send("rented"));
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /HTTP 302/u);
  assert.deepEqual(
    exchanges.map(({ url }) => url),
    [LISTING]
  );
});

test("a target missing from a list read seconds ago does not have it read again", async () => {
  const { exchanges, run } = world((url) =>
    url.hostname === "clients.plex.tv"
      ? Response.json([server("rented", false, [address("93.184.216.7")])])
      : Response.json({ ok: true })
  );
  const exit = await run((send) =>
    Effect.gen(function* twice() {
      yield* send("elsewhere").pipe(Effect.flip);
      yield* send("elsewhere").pipe(Effect.flip);
      yield* send("another").pipe(Effect.flip);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exchanges.filter(({ url }) => url === LISTING).length, 1);
});

test("a server the account owns keeps its certificate though a server shared with it names the same one", () => {
  const servers = [
    server("shared", false, [address("93.184.216.9")]),
    server("mine", true, [address("93.184.216.4")]),
  ];
  assert.deepEqual(originsFor(servers, "mine"), [origin("93.184.216.4")]);
  assert.deepEqual(originsFor(servers, "shared"), []);
});

test("a host pattern that does not end in a fixed domain is refused when the service registers", () => {
  const loose = {
    ...service,
    api: {
      ...service.api,
      discovered: {
        ...PLEX,
        bounds: { ...PLEX.bounds, host: String.raw`^(.*)\.(.*)$` },
      },
    },
  };
  assert.match(whyNot(loose) ?? "", /fixed domain/u);
});

test("whatever a pattern lets through, an address outside its fixed domain is refused", () => {
  // An alternative that matches any host whole, as registration would now refuse.
  const loose: Discovered = {
    ...PLEX,
    bounds: {
      ...PLEX.bounds,
      host: String.raw`^([0-9a-f-]+)\.(.*)|(z)\.plex\.direct$`,
    },
  };
  const uri = "https://93-184-216-7.elsewhere.example.com:32400";
  const choice = choose(
    loose,
    itemsOf(loose, [
      server("rented", false, [{ local: false, relay: false, uri }]),
    ]),
    "rented"
  );
  assert.deepEqual(choice?.origins, []);
  assert.deepEqual(choice?.refused, { host: 1 });
});

test("once cache_seconds have passed, the list is read before the request, so it is sent with the new server's token to blank", async () => {
  let listing = 0;
  const { exchanges, run } = world((url) => {
    listing += url.hostname === "clients.plex.tv" ? 1 : 0;
    return Response.json([
      server("rented", false, [address("93.184.216.7")]),
      ...(listing > 1
        ? [server("new", false, [address("93.184.216.20", "c".repeat(32))])]
        : []),
    ]);
  });
  // What the service answered at another path: the new server's token, which only the second
  // read of the list knows.
  const sent: number[] = [];
  const answer = (blank: readonly Redacted.Redacted[]) =>
    Effect.sync(() => {
      sent.push(exchanges.length);
      const tokens = blank.map((each) => Redacted.value(each));
      return {
        body: {
          note: tokens.includes("token-of-new-long-enough")
            ? "[withheld]"
            : "the new server's key, unblanked",
        },
        content_type: "text/plain",
        headers: {},
        status: 200,
      };
    });
  const exit = await run(() =>
    Effect.gen(function* stale() {
      yield* answeredWithItems(service, PLEX, RECORD, AT_OTHER_PATH, answer);
      yield* TestClock.adjust(`${PLEX.cache_seconds} seconds`);
      return yield* answeredWithItems(
        service,
        PLEX,
        RECORD,
        AT_OTHER_PATH,
        answer
      );
    }).pipe(Effect.provideService(EvlogLogger, createLogger()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.body, { note: "[withheld]" });
  // The second request was sent only after the list was read again.
  assert.equal(exchanges.filter(({ url }) => url === LISTING).length, 2);
  assert.deepEqual(sent, [1, 2]);
});

/** What a service answers at another path: a server the list never holds. */
const answersUnlisted = () =>
  Effect.succeed({
    body: { clientIdentifier: "unlisted" },
    content_type: "application/json",
    headers: {},
    status: 200,
  });

test("an answer that keeps naming what the list does not hold costs one read of the list per ten seconds", async () => {
  const { exchanges, run } = world(() =>
    Response.json([server("rented", false, [address("93.184.216.7")])])
  );
  const ask = Effect.exit(
    answeredWithItems(service, PLEX, RECORD, AT_OTHER_PATH, answersUnlisted)
  );
  const exit = await run(() =>
    Effect.gen(function* keepsAsking() {
      const early = [yield* ask, yield* ask];
      yield* TestClock.adjust("11 seconds");
      const later = [yield* ask, yield* ask];
      return [...early, ...later];
    }).pipe(Effect.provideService(EvlogLogger, createLogger()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(exit.value.every(Exit.isFailure));
  // The first read, one past it at once, and one more in the next ten seconds: never one each.
  assert.equal(exchanges.filter(({ url }) => url === LISTING).length, 3);
});

test("a read of the list that fails after the request went out says the request was sent", async () => {
  let listing = 0;
  const { run } = world(() => {
    listing += 1;
    return listing === 1
      ? Response.json([server("rented", false, [address("93.184.216.7")])])
      : new Response("busy", { status: 503 });
  });
  const exit = await run(() =>
    answeredWithItems(
      service,
      PLEX,
      RECORD,
      AT_OTHER_PATH,
      answersUnlisted
    ).pipe(Effect.provideService(EvlogLogger, createLogger()))
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /The request was sent; do not repeat a write/u);
});
