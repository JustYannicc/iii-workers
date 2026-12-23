/* oxlint-disable no-redeclare -- a schema and its type share a name. */
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

// The one way this worker reads a public service. Every request goes out through iii's own
// web::fetch, which guards the address of every hop, redirects included; around it this module
// adds what the public services ask of a client: a name, a few requests at a time per host, and a
// cache, so asking twice in a minute asks the service once (transport.opendata.ch: "An
// application that asks the same question every few seconds will be throttled").
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Schema,
  Semaphore,
} from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { AnswerCache } from "./answer-cache.ts";
import {
  SourceRefused,
  SourceUnavailable,
  TooLarge,
  UnexpectedAnswer,
} from "./contracts/errors.ts";
import type { SourceFailure } from "./contracts/errors.ts";
import { settings } from "./settings.ts";

type QueryValue = string | number | boolean | undefined | readonly string[];

export interface SourceRequest {
  /** Who is asked, for failures and wide events: `transport.opendata.ch`. */
  readonly source: string;
  readonly url: string;
  /** Left-out values are not sent; an array repeats the key, as `transportations[]` wants. */
  readonly query?: Readonly<Record<string, QueryValue>>;
  /** How long an answer may be reused. Failures are never reused. */
  readonly fresh: Duration.Input;
  /** `latin1` for the few files that are not UTF-8. */
  readonly encoding?: "utf-8" | "latin1";
  /** A POST body, such as a connection to price; answers to POSTs are cached by body too. */
  readonly body?: { readonly json: Schema.Json };
}

// What this worker reads for itself may be this large (MeteoAlarm's feed is about 9 MB); a file a
// caller asks for is held to the most_download_megabytes setting instead. web::fetch's own
// max_response_bytes caps both.
const MOST_FOR_ITSELF = 16 * 1_048_576;
const MEGABYTE = 1_048_576;
const PATIENCE_MS = 30_000;

export interface SourcesShape {
  /** The answer as text. */
  readonly text: (
    request: SourceRequest
  ) => Effect.Effect<string, SourceFailure>;
  /** The answer as JSON, decoded with the schema; a mismatch is UnexpectedAnswer. */
  readonly json: <A>(
    request: SourceRequest,
    schema: Schema.Codec<A, unknown>
  ) => Effect.Effect<A, SourceFailure>;
  /**
   * Whether a link a catalogue gave may be fetched from the engine's machine: public by its
   * text, and every address its name resolves to public too.
   */
  readonly isPublicLink: (link: string) => Effect.Effect<boolean>;
  /** A file a caller asked for, as text, held to the most_download_megabytes setting. */
  readonly download: (
    request: SourceRequest
  ) => Effect.Effect<string, SourceFailure | TooLarge>;
}

export class Sources extends Context.Service<Sources, SourcesShape>()(
  "swiss-open-data/Sources"
) {}

const WebRequest = Schema.Struct({
  headers: Schema.Record(Schema.String, Schema.String),
  json: Schema.optionalKey(Schema.Json),
  max_bytes: Schema.Int,
  method: Schema.Literals(["GET", "POST"]),
  response_format: Schema.Literal("base64"),
  timeout_ms: Schema.Int,
  url: Schema.String,
});
// The worker leaves absent fields out; null is accepted as well.
const WebAnswer = Schema.Struct({
  body: Schema.optionalKey(Schema.NullOr(Schema.String)),
  bytes_truncated: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  error: Schema.optionalKey(Schema.NullOr(Schema.String)),
  message: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ok: Schema.Boolean,
  status: Schema.optionalKey(Schema.NullOr(Schema.Int)),
});

/** iii's web worker: outbound HTTP whose address guard checks every hop. */
export const webFetch = defineFunction({
  description:
    "Outbound HTTP with an address guard on every hop (iii's web worker).",
  id: "web::fetch",
  input: WebRequest,
  output: WebAnswer,
});

/** Where a web worker whose web::fetch only reads takes any other method. */
export const webSend = defineFunction({
  description:
    "Outbound HTTP that is no read, on a web worker whose web::fetch only reads.",
  id: "web::send",
  input: WebRequest,
  output: WebAnswer,
});

/** The full address a request goes to. */
export const addressOf = (request: SourceRequest): string => {
  const url = new URL(request.url);
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value === undefined) {
      continue;
    }
    if (typeof value === "object") {
      for (const each of value) {
        url.searchParams.append(key, each);
      }
    } else {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
};

const reasonOf = (body: string): string => {
  const trimmed = body.replaceAll(/\s+/gu, " ").trim();
  return trimmed === "" ? "no reason given" : trimmed.slice(0, 300);
};

/** The User-Agent: the software's name, and the operator's contact when one is set. */
export const userAgentOf = (clientName: string, contact: string): string =>
  contact.trim() === "" ? clientName : `${clientName} (${contact.trim()})`;

/** The addresses a host name stands for; the system's resolver in the worker. */
export type Resolve = (host: string) => Promise<readonly string[]>;

const systemResolve: Resolve = async (host) => {
  const found = await lookup(host, { all: true });
  return found.map(({ address }) => address);
};

interface Wanted {
  readonly address: string;
  readonly request: SourceRequest;
  readonly download: boolean;
}

/** Sources over web::fetch, on the engine or a test engine standing in for it. */
export const makeSourcesLayer = (resolve: Resolve = systemResolve) =>
  Layer.effect(
    Sources,
    Effect.gen(function* sourcesLayer() {
      const scope = yield* Effect.scope;
      const context = yield* Effect.context<
        Effect.Services<typeof settings.get> | IIIWorker
      >();
      const hosts = new Map<string, Semaphore.Semaphore>();
      const kept = new AnswerCache();
      const waiting = new Map<
        string,
        Deferred.Deferred<string, SourceFailure | TooLarge>
      >();

      // Made without yielding between the look-up and the set, so one host has one gate.
      const gate = (host: string, permits: number) =>
        Effect.suspend(() => {
          const known = hosts.get(host);
          if (known === undefined) {
            const made = Semaphore.makeUnsafe(permits);
            hosts.set(host, made);
            return Effect.succeed(made);
          }
          return Semaphore.resize(known, permits).pipe(Effect.as(known));
        });

      const fetchOnce = ({ address, download, request }: Wanted) =>
        Effect.gen(function* fetchOnceFromHost() {
          const now = yield* settings.get;
          const most = download
            ? now.most_download_megabytes * MEGABYTE
            : MOST_FOR_ITSELF;
          const unavailable = (reason: string) =>
            new SourceUnavailable({ reason, source: request.source });
          const permits = yield* gate(
            new URL(address).host,
            now.requests_per_host
          );
          const wanted = {
            headers: {
              accept: "application/json, text/csv, text/plain, */*",
              "user-agent": userAgentOf(now.client_name, now.contact),
            },
            ...(request.body === undefined ? {} : { json: request.body.json }),
            max_bytes: most + 1,
            method: request.body === undefined ? "GET" : "POST",
            response_format: "base64",
            timeout_ms: PATIENCE_MS,
            url: address,
          } as const;
          const ask = (through: typeof webFetch) =>
            call(through, wanted).pipe(
              Effect.mapError((failed) =>
                unavailable(`${through.id}: ${failed.message}`)
              )
            );
          const answer = yield* ask(webFetch).pipe(
            // A web::fetch that only reads has sent nothing when it says so.
            Effect.flatMap((first) =>
              first.error === "read_only" ? ask(webSend) : Effect.succeed(first)
            ),
            Semaphore.withPermits(permits, 1)
          );
          if (!answer.ok) {
            const error = answer.error ?? "unknown";
            const message = answer.message ?? error;
            return yield* error === "timeout" || error === "transport_error"
              ? unavailable(message)
              : new SourceRefused({
                  reason: `${error}: ${message}`,
                  source: request.source,
                  status: 0,
                });
          }
          const status = answer.status ?? 0;
          if (status === 429 || status >= 500) {
            return yield* unavailable(`HTTP ${status}`);
          }
          const bytes = Buffer.from(answer.body ?? "", "base64");
          // web::fetch cuts a body at the smaller of what was asked and its own max_response_bytes
          // (5 MiB as shipped), and says so; cut short of what was asked, the limit was web's.
          if (answer.bytes_truncated === true || bytes.byteLength > most) {
            return yield* new TooLarge({
              bytes: bytes.byteLength,
              limit: limitOf(bytes.byteLength < most, download),
              url: address,
            });
          }
          const text = new TextDecoder(request.encoding ?? "utf-8").decode(
            bytes
          );
          if (status >= 400) {
            return yield* new SourceRefused({
              reason: reasonOf(text),
              source: request.source,
              status,
            });
          }
          const until =
            Date.now() +
            Duration.toMillis(Duration.fromInputUnsafe(request.fresh));
          kept.set(
            keyOf(address, request, download),
            text,
            until,
            now.cache_megabytes * MEGABYTE
          );
          return text;
        });

      // One question is asked once however many callers wait: the first starts the fetch in the
      // layer's scope, so a caller that gives up does not cancel it for the others.
      const get = (request: SourceRequest, download: boolean) =>
        Effect.suspend(() => {
          const address = addressOf(request);
          const key = keyOf(address, request, download);
          const hit = kept.get(key, Date.now());
          if (hit !== undefined) {
            return Effect.succeed(hit);
          }
          const pending = waiting.get(key);
          if (pending !== undefined) {
            return Deferred.await(pending);
          }
          // Registering the request and starting its fetch happen with no interruption between
          // them, or a caller interrupted there would leave a request no fetch completes. Only the
          // wait is interruptible.
          return Effect.uninterruptibleMask((restore) => {
            const deferred = Deferred.makeUnsafe<
              string,
              SourceFailure | TooLarge
            >();
            waiting.set(key, deferred);
            return fetchOnce({ address, download, request }).pipe(
              Effect.onExit((exit) =>
                Effect.sync(() => waiting.delete(key)).pipe(
                  Effect.andThen(Deferred.done(deferred, exit))
                )
              ),
              Effect.provide(context),
              Effect.forkIn(scope),
              Effect.andThen(restore(Deferred.await(deferred)))
            );
          });
        });

      const text = (request: SourceRequest) =>
        get(request, false).pipe(
          Effect.catchTag("TooLarge", (failure) =>
            Effect.fail(
              new UnexpectedAnswer({
                reason: `the answer is larger than ${failure.limit} lets through (${failure.bytes} bytes arrived)`,
                source: request.source,
              })
            )
          )
        );

      const download = (request: SourceRequest) => get(request, true);

      const json = <A>(
        request: SourceRequest,
        schema: Schema.Codec<A, unknown>
      ) =>
        text(request).pipe(
          Effect.flatMap((body) =>
            Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
              body
            ).pipe(
              Effect.mapError(
                (issue) =>
                  new UnexpectedAnswer({
                    reason: String(issue).slice(0, 300),
                    source: request.source,
                  })
              )
            )
          )
        );

      return Sources.of({
        download,
        isPublicLink: publicLinks(resolve),
        json,
        text,
      });
    })
  );

export const sourcesLayer = makeSourcesLayer();

const keyOf = (
  address: string,
  request: SourceRequest,
  download: boolean
): string =>
  JSON.stringify([
    download,
    request.encoding ?? "utf-8",
    address,
    request.body?.json ?? null,
  ]);

// The machine itself, private networks, carrier-grade NAT (where Tailscale addresses live), link
// local, benchmarking, multicast, reserved and broadcast; in IPv6 the unspecified and loopback
// addresses, IPv4-compatible and NAT64 prefixes that carry an IPv4 address, unique local
// (Tailscale's included), link-local, site-local and multicast.
const PRIVATE_RANGES =
  // check-public: allow-next-line address ranges that are never fetched, not addresses
  "0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/3 ::/128 ::1/128 ::/96 64:ff9b::/96 fc00::/7 fe80::/10 fec0::/10 ff00::/8";

// Node's BlockList also matches an IPv4-mapped IPv6 address (::ffff:7f00:1) against IPv4 ranges.
const PRIVATE = new BlockList();
for (const range of PRIVATE_RANGES.split(" ")) {
  const [network = "", prefix = ""] = range.split("/");
  PRIVATE.addSubnet(
    network,
    Number(prefix),
    isIP(network) === 6 ? "ipv6" : "ipv4"
  );
}

const PRIVATE_SUFFIX = /\.(?:local|localhost|internal|lan|home|arpa|ts\.net)$/u;

/**
 * Whether an IP address, v4 or v6, is the machine's own, its network's, its tailnet's, or one that
 * is no single public host. Anything that is not an IP address counts as private.
 */
export const isPrivateAddress = (address: string): boolean => {
  const family = isIP(address);
  return family === 0 || PRIVATE.check(address, family === 6 ? "ipv6" : "ipv4");
};

/** A URL's host as compared: lower case, no brackets, no trailing dots (`localhost.` is localhost). */
const hostOf = (url: URL) =>
  url.hostname
    .toLowerCase()
    .replaceAll(/^\[|\]$/gu, "")
    .replace(/\.+$/u, "");

/**
 * Whether a link a catalogue gave may be fetched from the engine's machine, judged by its text:
 * a public name or address over HTTP(S), never one of the machine, its network or its tailnet.
 * `resolvesPublicly` then checks what the name stands for.
 */
export const isPublicUrl = (link: string): boolean => {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return false;
  }
  const host = hostOf(url);
  if (isIP(host) !== 0) {
    return !isPrivateAddress(host);
  }
  return host.includes(".") && !PRIVATE_SUFFIX.test(host);
};

/**
 * Whether every address a link's host resolves to is public, so a name such as
 * `127.0.0.1.nip.io` cannot point the engine's machine at itself. The fetch resolves the name again,
 * so a server that changes its answer between the two (DNS rebinding) is not caught.
 */
const resolvesPublicly = (link: string, resolve: Resolve) =>
  Effect.tryPromise(async () => {
    const found = await resolve(hostOf(new URL(link)));
    return (
      found.length > 0 && found.every((address) => !isPrivateAddress(address))
    );
  }).pipe(Effect.orElseSucceed(() => false));

/** isPublicLink, with the resolver the layer was made with. */
const publicLinks = (resolve: Resolve) => (link: string) =>
  isPublicUrl(link) ? resolvesPublicly(link, resolve) : Effect.succeed(false);

/** Which limit cut an answer: web::fetch's when it stopped short of what was asked. */
const limitOf = (cutByWeb: boolean, download: boolean): string => {
  if (cutByWeb) {
    return "the web worker's max_response_bytes";
  }
  return download
    ? "most_download_megabytes"
    : "this worker's own limit of 16 MB";
};
