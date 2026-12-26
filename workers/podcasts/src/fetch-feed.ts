// One feed fetched, or one recording saved. The worker asks the host itself rather than through iii's `web` worker: a
// private feed's address holds the person's key, and a call's payload is copied into the traces of
// whoever serves it. So no span is made for these requests, no failure repeats an address, and the
// guard `web` would have been is here: every address is checked before it is asked, each redirect
// too, and again as the connection is made, so a name that changes its answer in between leads
// nowhere either.
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

import { NodeHttpClient } from "@effect/platform-node";
import { checkAddress } from "address-guard";
import { publicLookup } from "address-guard/lookup";
import { Context, Effect, Layer, Redacted, Stream } from "effect";
import type { Duration } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import type { HttpClientResponse } from "effect/http";

import { LONGEST_ADDRESS, sameDoor, siteOf } from "./addresses.ts";
import { DiskRefused } from "./copy-errors.ts";
import { FeedRefused } from "./errors.ts";
import type { FeedProblem } from "./errors.ts";

const MAX_HOPS = 6;
const AGENT = "iii-podcasts/1.0 (podcast feed reader)";
const ACCEPT =
  "application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5";
const ACCEPT_RECORDING = "audio/*, video/*;q=0.9, */*;q=0.5";
/** The longest a recording may take: hours of video on a slow line. */
const LONGEST_SAVE = "2 hours";
/** A saved recording is the person's alone, whatever the umask says. */
const PRIVATE_FILE = 0o600;

/** Where a feed is read from, and what its host asks for. All of it may be the person's key. */
export interface Address {
  readonly url: string;
  readonly username?: string | undefined;
  readonly password?: string | undefined;
  /** Where a private feed was read before it moved, and with what sign-in. */
  readonly former?: readonly Omit<Address, "former">[] | undefined;
}

/** What the host said a copy is, sent back so an unchanged feed is not sent again. */
export interface Validators {
  readonly etag?: string | undefined;
  readonly lastModified?: string | undefined;
}

export type Fetched =
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "read";
      readonly text: string;
      /** The address that answered, which the feed's own relative links are read against. */
      readonly at: string;
      /** Every address asked on the way there, that one included. */
      readonly asked: readonly string[];
      /** Where the host says the feed lives for good, when every redirect said so. */
      readonly movedTo: string | undefined;
      readonly validators: Validators;
    };

const onDisk = <A>(write: () => Promise<A>) =>
  Effect.tryPromise({ catch: () => new DiskRefused({}), try: write });

/** A recording as it was saved: how large it is, its digest, and what its host calls it. */
export interface Saved {
  readonly bytes: number;
  readonly contentType: string;
  readonly sha256: string;
}

export class Fetcher extends Context.Service<
  Fetcher,
  {
    readonly fetch: (
      address: Redacted.Redacted<Address>,
      limits: { readonly mostBytes: number; readonly seconds: number },
      validators?: Validators
    ) => Effect.Effect<Fetched, FeedRefused>;
    /** Saves a recording to a file of this host, telling how much is there as it comes. */
    readonly save: (
      address: Redacted.Redacted<Address>,
      path: string,
      limits: { readonly mostBytes: number; readonly seconds: number },
      onBytes: (bytes: number) => void
    ) => Effect.Effect<Saved, DiskRefused | FeedRefused>;
  }
>()("podcasts/Fetcher") {}

const PROBLEMS = new Map<number, FeedProblem>([
  [401, "sign_in_refused"],
  [403, "sign_in_refused"],
  [404, "not_found"],
  [408, "timeout"],
  [410, "gone"],
  [429, "busy"],
  [503, "busy"],
]);

const problemOf = (status: number): FeedProblem =>
  PROBLEMS.get(status) ?? (status >= 500 ? "unreachable" : "refused");

/** Retry-After, in seconds: a number, or a date from now. */
const retryAfter = (value: string | undefined, nowMs: number) => {
  if (value === undefined) {
    return {};
  }
  const seconds = /^\d+$/u.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - nowMs) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0
    ? { retry_after_seconds: seconds }
    : {};
};

/** The text of a feed's bytes, in the encoding it names: its mark, its header, or its first line. */
const decoded = (bytes: Uint8Array, contentType: string) => {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const marked =
    (bytes[0] === 0xfe && bytes[1] === 0xff && "utf-16be") ||
    (bytes[0] === 0xff && bytes[1] === 0xfe && "utf-16le") ||
    undefined;
  const named =
    marked ??
    /charset="?(?<name>[\w-]+)/iu.exec(contentType)?.groups?.name ??
    /^\s*<\?xml[^>]*encoding=["'](?<name>[\w-]+)/iu.exec(head)?.groups?.name ??
    "utf-8";
  try {
    return new TextDecoder(named).decode(bytes);
  } catch {
    // An encoding nobody knows: read as what nearly every feed is.
    return new TextDecoder().decode(bytes);
  }
};

const bodyOf = (
  response: HttpClientResponse.HttpClientResponse,
  host: string,
  mostBytes: number
) =>
  Effect.gen(function* readBody() {
    const tooLarge = new FeedRefused({ host, reason: "too_large" });
    if (Number(response.headers["content-length"] ?? 0) > mostBytes) {
      return yield* tooLarge;
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    yield* response.stream.pipe(
      Stream.runForEach((chunk) => {
        size += chunk.length;
        parts.push(chunk);
        return size > mostBytes ? Effect.fail(tooLarge) : Effect.void;
      })
    );
    return Buffer.concat(parts);
  });

/** Lets a stand-in on this machine be read. The host sets it, never a caller or a setting. */
export const PrivateAllowed = Context.Reference<boolean>(
  "podcasts/PrivateAllowed",
  { defaultValue: () => process.env.PODCASTS_ALLOW_PRIVATE_ADDRESSES === "1" }
);

/** In at most that long, or the host did not answer in time. */
const within =
  (duration: Duration.Input, host: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration,
        orElse: () => Effect.fail(new FeedRefused({ host, reason: "timeout" })),
      })
    );

/** Leaves no trace of the address: no span, and of a failure only that it failed. */
const unsaid =
  (host: string) =>
  <A, E, R>(effect: Effect.Effect<A, E | HttpClientError.HttpClientError, R>) =>
    effect.pipe(
      Effect.catchIf(HttpClientError.isHttpClientError, () =>
        Effect.fail(new FeedRefused({ host, reason: "unreachable" }))
      ),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true)
    );

const make = Effect.gen(function* makeFetcher() {
  const client = yield* HttpClient.HttpClient;
  const privateAllowed = yield* PrivateAllowed;

  const ask = (
    url: URL,
    address: Address,
    accept: string,
    validators: Validators
  ) => {
    // The password goes to the address it was given for, and to no host a redirect names.
    const signsIn =
      address.username !== undefined && sameDoor(new URL(address.url), url);
    return HttpClientRequest.get(url).pipe(
      HttpClientRequest.setHeaders({
        accept,
        "if-modified-since": validators.lastModified,
        "if-none-match": validators.etag,
        "user-agent": AGENT,
      }),
      signsIn
        ? HttpClientRequest.basicAuth(
            address.username ?? "",
            address.password ?? ""
          )
        : (request) => request,
      client.execute
    );
  };

  /** The answer an address leads to, every address on the way checked before it is asked. */
  const follow = (
    address: Address,
    accept: string,
    validators: Validators = {}
  ) =>
    Effect.gen(function* following() {
      let url = new URL(address.url);
      let forGood = true;
      const asked: string[] = [];
      for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
        const host = siteOf(url.href);
        // One without an end is no feed's, and what could be a key in it is looked for in every text.
        if (url.href.length > LONGEST_ADDRESS) {
          return yield* new FeedRefused({ host, reason: "address_unusable" });
        }
        asked.push(url.href);
        yield* checkAddress(url, privateAllowed).pipe(
          Effect.mapError(
            ({ reason }) =>
              new FeedRefused({
                host,
                reason: reason === "failed" ? "unreachable" : reason,
              })
          )
        );
        const response = yield* ask(url, address, accept, validators);
        const { status } = response;
        const to = response.headers.location;
        // A 304 says that nothing changed, whatever address it names beside that.
        const redirects = status >= 300 && status < 400 && status !== 304;
        if (redirects && to !== undefined) {
          const next = URL.parse(to, url.href);
          if (next?.protocol !== "https:" && next?.protocol !== "http:") {
            return yield* new FeedRefused({ host, reason: "refused" });
          }
          forGood &&= status === 301 || status === 308;
          url = next;
          continue;
        }
        if (status !== 200 && status !== 304) {
          return yield* new FeedRefused({
            host,
            reason: problemOf(status),
            ...retryAfter(response.headers["retry-after"], Date.now()),
          });
        }
        return {
          asked,
          at: url.href,
          host,
          movedTo: forGood && hop > 0 ? url.href : undefined,
          response,
        };
      }
      return yield* new FeedRefused({
        host: siteOf(url.href),
        reason: "unreachable",
      });
    });

  const readText = (
    address: Address,
    mostBytes: number,
    validators: Validators
  ) =>
    Effect.gen(function* reading() {
      const { asked, at, host, movedTo, response } = yield* follow(
        address,
        ACCEPT,
        validators
      );
      if (response.status === 304) {
        return { kind: "unchanged" } as const;
      }
      const bytes = yield* bodyOf(response, host, mostBytes);
      const { etag } = response.headers;
      const lastModified = response.headers["last-modified"];
      return {
        asked,
        at,
        kind: "read",
        movedTo,
        text: decoded(bytes, response.headers["content-type"] ?? ""),
        validators: { etag, lastModified },
      } as const;
    });

  const saveTo = (
    address: Address,
    path: string,
    { mostBytes, seconds }: { mostBytes: number; seconds: number },
    onBytes: (bytes: number) => void
  ) =>
    Effect.gen(function* saving() {
      const { host, response } = yield* follow(address, ACCEPT_RECORDING).pipe(
        within(`${seconds} seconds`, siteOf(address.url))
      );
      const tooLarge = new FeedRefused({ host, reason: "too_large" });
      if (Number(response.headers["content-length"] ?? 0) > mostBytes) {
        return yield* tooLarge;
      }
      const file = yield* Effect.acquireRelease(
        onDisk(async () => await open(path, "wx", PRIVATE_FILE)),
        (handle) =>
          Effect.promise(async () => {
            await handle.close();
          })
      );
      const digest = createHash("sha256");
      let bytes = 0;
      yield* response.stream.pipe(
        // A host that stops sending is given up on as one that does not answer.
        Stream.timeoutOrElse({
          duration: `${seconds} seconds`,
          orElse: () =>
            Stream.fail(new FeedRefused({ host, reason: "timeout" })),
        }),
        Stream.runForEach(
          (chunk): Effect.Effect<void, DiskRefused | FeedRefused> => {
            bytes += chunk.length;
            if (bytes > mostBytes) {
              return Effect.fail(tooLarge);
            }
            digest.update(chunk);
            onBytes(bytes);
            return onDisk(async () => {
              await file.writeFile(chunk);
            });
          }
        ),
        within(LONGEST_SAVE, host)
      );
      return {
        bytes,
        contentType: response.headers["content-type"] ?? "",
        sha256: digest.digest("hex"),
      };
    });

  return Fetcher.of({
    fetch: (redacted, { mostBytes, seconds }, validators = {}) => {
      const address = Redacted.value(redacted);
      const host = siteOf(address.url);
      return readText(address, mostBytes, validators).pipe(
        Effect.scoped,
        within(`${seconds} seconds`, host),
        unsaid(host)
      );
    },
    save: (redacted, path, limits, onBytes) => {
      const address = Redacted.value(redacted);
      return saveTo(address, path, limits, onBytes).pipe(
        Effect.scoped,
        unsaid(siteOf(address.url))
      );
    },
  });
});

/** The fetcher on connections that reach public addresses only. */
export const fetcherLive = Layer.effect(Fetcher, make).pipe(
  Layer.provide(
    Layer.unwrap(
      PrivateAllowed.pipe(
        Effect.map((allowed) =>
          NodeHttpClient.layerUndiciOptions(
            allowed ? {} : { connect: { lookup: publicLookup } }
          )
        )
      )
    )
  )
);
