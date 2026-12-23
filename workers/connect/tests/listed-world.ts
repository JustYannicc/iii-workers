// A stand-in for the network a discovered target lives on, and a tracer that keeps everything it
// is given: what transport-said and traced-urls read connect's failures and spans against.
import { Effect, Layer, Option, Redacted, Tracer } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";

import { Announce, PublicUrl } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import type { Discovered, Service } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { discoveryLive, sendToTarget } from "../src/discovered.ts";
import { knowService } from "../src/said.ts";
import { defaults, settings } from "../src/settings.ts";

/** A tracer that keeps every span's name and every attribute it was given, as text. */
export const recordingTracer = () => {
  const traced: string[] = [];
  const tracer = Tracer.make({
    span: (options) => {
      traced.push(`span ${options.name} (${options.kind})`);
      const span = new Tracer.NativeSpan(options);
      const set = span.attribute.bind(span);
      span.attribute = (key, value) => {
        traced.push(`${key}=${String(value)}`);
        set(key, value);
      };
      return span;
    },
  });
  return { traced, tracer };
};

const HASH = "a".repeat(32);

/** Where plex.tv lists a server's address, as the vendor chose it. */
export const LISTED_HOST = `93-184-216-7.${HASH}.plex.direct`;

export const PLEX: Discovered = {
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
  answers: [],
};

const service: Service = {
  api: { base_url: "https://clients.plex.tv", discovered: PLEX },
  auth: { in: "header", name: "X-Plex-Token", type: "api_key" },
  id: "plex-tv",
  name: "Plex",
};

const RECORD: AccountRecord = {
  account: "home",
  connected_at: "2026-12-14T00:00:00.000Z",
  identity: { id: "1", name: "someone" },
  scopes: [],
  service: "plex-tv",
  status: "connected",
};

/** plex.tv's list: one server shared with the account, at the listed address. */
export const LIST = [
  {
    accessToken: "token-of-rented-long-enough",
    clientIdentifier: "rented",
    connections: [
      { local: false, relay: false, uri: `https://${LISTED_HOST}:32400` },
    ],
    owned: false,
    provides: "server",
  },
];

/**
 * connect's `sendToTarget` to `path` of the server "rented", against plex.tv and a server that
 * answers as `answer` says ("unreachable": the connection is refused), traced by `tracer`.
 */
// The registry holds the one service these tests send to, as connect's would once it registered.
knowService(service);

export const sendToListed = async (
  path: string,
  answer: (url: URL) => Response | "unreachable",
  tracer: Tracer.Tracer
) => {
  const fetch = async (input: string | URL | Request) => {
    await Promise.resolve();
    const url = new URL(input instanceof Request ? input.url : String(input));
    const answered = answer(url);
    if (answered === "unreachable") {
      throw new TypeError("fetch failed");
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
    move: () => Effect.die("not used"),
    pendingGrants: Effect.die("not used"),
    reviewScopes: () => Effect.die("not used"),
    save: () => Effect.die("not used"),
    stored: () => Effect.succeed(Option.none()),
    token: () => Effect.succeed(Redacted.make("account-token-of-the-person")),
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
    testLayer(),
    Layer.succeed(Announce, { send: () => Effect.void }),
    Layer.succeed(PublicUrl, {
      get: Effect.succeed("http://127.0.0.1:3111"),
      tailnet: Effect.succeed(""),
    })
  );
  return await Effect.runPromiseExit(
    sendToTarget(service, PLEX, RECORD, { method: "GET", path }, "rented").pipe(
      Effect.withTracer(tracer),
      Effect.provide(layer)
    )
  );
};
