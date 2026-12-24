// The feeds, as routes of iii's http worker: what a podcast app reads. A feed answers only with
// its own token, and each file of a feed only with that file's token or the feed's
// (src/access.ts), and only while the configured address is a private one. A request addressed to
// a public name is turned away too, though a client chooses its Host header: the tokens are what
// keep the feeds, the address checks keep a deployment from publishing them by mistake. No route
// lists anything but the books.
import { Effect, Layer, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpRequest, serveHttpRouter } from "iii-effect-adapters/http-api";

import {
  fileToken,
  isPrivateHost,
  LIBRARY,
  matches,
  presented,
  same,
} from "./access.ts";
import type { Book, Entry } from "./contracts.ts";
import { chaptersJson, render } from "./rss.ts";
import type { Links } from "./rss.ts";
import { settings } from "./settings.ts";
import { PASSED, signedGet } from "./storage.ts";
import { entries, entry, keptToken } from "./store.ts";

export const BASE = "/audiobooks";
/** The http worker's own address, for a feed nobody gave a public address. */
const LOCAL = "http://127.0.0.1:3111";

/** A file's path under the feeds, as its token covers it. */
const pathOf = (asin: string, file: string) => `books/${asin}/${file}`;

/**
 * The routes' addresses under the private address podcast apps reach the engine at. With the
 * feed's kept token hash, each file's address carries that file's own token, for the feed named.
 */
export const linksFor = (
  privateAddress: string,
  feed: string,
  feedUrl: string,
  kept?: string
): Links => {
  const root = `${(privateAddress || LOCAL).replace(/\/+$/u, "")}${BASE}`;
  const file = (asin: string, name: string) => {
    const address = `${root}/${pathOf(asin, name)}`;
    return kept === undefined
      ? address
      : `${address}?f=${encodeURIComponent(feed)}&t=${fileToken(kept, feed, pathOf(asin, name))}`;
  };
  return {
    audio: (asin, part) => file(asin, `audio/${part}`),
    chapters: (asin) => file(asin, "chapters"),
    cover: (asin) => file(asin, "cover"),
    feed: feedUrl,
    home: `${root}/feed`,
  };
};

export const libraryFeedUrl = (privateAddress: string) =>
  linksFor(privateAddress, LIBRARY, "").home;
export const bookFeedUrl = (privateAddress: string, asin: string) =>
  `${linksFor(privateAddress, LIBRARY, "").home.replace(/\/feed$/u, "")}/books/${asin}/feed`;

const ready = (all: readonly Entry[]) =>
  all
    .flatMap((each) =>
      each.status === "ready" && each.book ? [each.book] : []
    )
    .toSorted((a, b) => b.added_at.localeCompare(a.added_at));

const xml = (body: string) =>
  HttpServerResponse.text(body, {
    contentType: "application/rss+xml; charset=utf-8",
  });

const notFound = HttpServerResponse.text("Not found", { status: 404 });

const readyBook = (asin: string) =>
  entry(asin).pipe(
    Effect.map((found) => (found?.status === "ready" ? found.book : undefined))
  );

/** An object from storage, with the app's Range passed on and storage's answer streamed back. */
const fromStorage = (bucket: string, key: string) =>
  Effect.gen(function* streamObject() {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = yield* signedGet(bucket, key);
    const { range } = request.headers;
    // The signal ends the wait for storage's answer; the stream below cancels the body itself.
    const answer = yield* Effect.tryPromise(
      async (signal) =>
        await fetch(url, {
          headers: range !== undefined && range !== "" ? { range } : {},
          signal,
        })
    );
    const { body } = answer;
    if (!answer.ok || body === null) {
      // A range past the end says how long the file is, as storage did; a file storage no longer
      // has is not found; anything else is storage's trouble, not the app's.
      const contentRange = answer.headers.get("content-range");
      return HttpServerResponse.text("Not available", {
        headers:
          answer.status === 416 && contentRange !== null
            ? { "content-range": contentRange }
            : {},
        status:
          answer.status === 416 || answer.status === 404 ? answer.status : 502,
      });
    }
    const headers: Record<string, string> = {};
    for (const name of PASSED) {
      const value = answer.headers.get(name);
      if (value !== null) {
        headers[name] = value;
      }
    }
    return HttpServerResponse.stream(
      Stream.fromReadableStream<Uint8Array, unknown>({
        evaluate: () => body,
        onError: (error) => error,
      }),
      { contentType: headers["content-type"], headers, status: answer.status }
    );
  });

const param = (name: string) =>
  HttpRouter.params.pipe(Effect.map((params) => params[name] ?? ""));

const refused = (status: number, reason: string) =>
  HttpServerResponse.text(reason, {
    headers:
      status === 401
        ? { "www-authenticate": 'Basic realm="audiobooks", charset="UTF-8"' }
        : {},
    status,
  });

/** Whether the deployment may serve at all: a private address, a request to a private name. */
const servable = Effect.gen(function* checkingAddress() {
  const { privateAddress } = yield* settings.get;
  if (
    privateAddress !== "" &&
    !isPrivateHost(
      privateAddress.replace(/^https?:\/\//u, "").split("/")[0] ?? ""
    )
  ) {
    return refused(
      503,
      "The feeds' address is not a private one, so nothing is served."
    );
  }
  const request = yield* HttpServerRequest.HttpServerRequest;
  const host = request.headers.host ?? "";
  if (host !== "" && !isPrivateHost(host)) {
    return refused(403, "Not served at a public address.");
  }
  return null;
});

const requestUrl = HttpServerRequest.HttpServerRequest.pipe(
  Effect.map((request) => new URL(request.url, "http://localhost"))
);

/** Run `answer` for a request that carries `feed`'s own token. */
const feedRoute = <E, R>(
  feed: (asin: string) => string,
  answer: (
    asin: string,
    kept: string
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
) =>
  Effect.gen(function* checkingFeed() {
    const blocked = yield* servable;
    if (blocked !== null) {
      return blocked;
    }
    const request = yield* HttpServerRequest.HttpServerRequest;
    const asin = yield* param("asin");
    const kept = yield* keptToken(feed(asin));
    const given = presented(request.headers, yield* requestUrl);
    if (kept === undefined || !matches(given.key, kept)) {
      return refused(401, "This feed needs its token.");
    }
    return yield* answer(asin, kept);
  });

/**
 * Run `answer` for a request for one file of a book: that file's own token for the book's feed or
 * the library's (`?f=` and `?t=`), or either feed's token as a Basic password.
 */
const fileRoute = <E, R, N>(
  name: (asin: string) => Effect.Effect<string, never, N>,
  answer: (
    asin: string
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
) =>
  Effect.gen(function* checkingFile() {
    const blocked = yield* servable;
    if (blocked !== null) {
      return blocked;
    }
    const request = yield* HttpServerRequest.HttpServerRequest;
    const asin = yield* param("asin");
    const url = yield* requestUrl;
    const path = pathOf(asin, yield* name(asin));
    const feeds = [asin, LIBRARY];
    const given = presented(request.headers, url);
    const feed = url.searchParams.get("f");
    const token = url.searchParams.get("t");
    let open = false;
    if (feed !== null && token !== null && feeds.includes(feed)) {
      const kept = yield* keptToken(feed);
      open = kept !== undefined && same(token, fileToken(kept, feed, path));
    } else if (given.via === "basic") {
      const kept = yield* Effect.all(feeds.map((each) => keptToken(each)));
      open = kept.some((each) => matches(given.key, each));
    }
    if (!open) {
      return refused(401, "This file needs its token.");
    }
    return yield* answer(asin);
  });

export const app = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    `${BASE}/feed`,
    feedRoute(
      () => LIBRARY,
      (_asin, kept) =>
        Effect.gen(function* libraryFeed() {
          const { privateAddress, title } = yield* settings.get;
          const books = ready(yield* entries);
          const links = linksFor(
            privateAddress,
            LIBRARY,
            libraryFeedUrl(privateAddress),
            kept
          );
          return xml(
            render(
              {
                author: "Audible",
                cover:
                  books[0]?.cover === undefined
                    ? undefined
                    : links.cover(books[0].asin),
                description: "Every audiobook in the library, newest first.",
                serial: false,
                title,
              },
              books,
              links
            )
          );
        })
    )
  ),
  HttpRouter.add(
    "GET",
    `${BASE}/books/:asin/feed`,
    feedRoute(
      (asin) => asin,
      (asin, kept) =>
        Effect.gen(function* bookFeed() {
          const { privateAddress } = yield* settings.get;
          const found = yield* readyBook(asin);
          if (found === undefined) {
            return notFound;
          }
          const links = linksFor(
            privateAddress,
            asin,
            bookFeedUrl(privateAddress, asin),
            kept
          );
          return xml(
            render(
              {
                author: found.authors.join(", "),
                cover:
                  found.cover === undefined ? undefined : links.cover(asin),
                description: found.summary ?? found.title,
                serial: true,
                title: found.title,
              },
              [found],
              links
            )
          );
        })
    )
  ),
  HttpRouter.add(
    "GET",
    `${BASE}/books/:asin/audio/:part`,
    fileRoute(
      () => Effect.map(param("part"), (part) => `audio/${part}`),
      (asin) =>
        Effect.gen(function* audio() {
          const found = yield* readyBook(asin);
          const file = found?.files[Number(yield* param("part"))];
          return file === undefined
            ? notFound
            : yield* fromStorage(file.bucket, file.key);
        })
    )
  ),
  HttpRouter.add(
    "GET",
    `${BASE}/books/:asin/cover`,
    fileRoute(
      () => Effect.succeed("cover"),
      (asin) =>
        Effect.gen(function* cover() {
          const found = yield* readyBook(asin);
          return found?.cover === undefined
            ? notFound
            : yield* fromStorage(found.cover.bucket, found.cover.key);
        })
    )
  ),
  HttpRouter.add(
    "GET",
    `${BASE}/books/:asin/chapters`,
    fileRoute(
      () => Effect.succeed("chapters"),
      (asin) =>
        Effect.gen(function* chapters() {
          const found: Book | undefined = yield* readyBook(asin);
          return found === undefined
            ? notFound
            : yield* HttpServerResponse.json(chaptersJson(found), {
                contentType: "application/json+chapters",
              });
        })
    )
  )
);

const route = (id: string, path: string, description: string) => ({
  description,
  id: `audiobook-feed::http::${id}`,
  input: HttpRequest,
  method: "GET",
  path: `${BASE}${path}`,
});

export const ROUTES = [
  route(
    "library-feed",
    "/feed",
    "The podcast feed of every audiobook in the library (http route)."
  ),
  route(
    "book-feed",
    "/books/:asin/feed",
    "One audiobook's podcast feed (http route)."
  ),
  route(
    "audio",
    "/books/:asin/audio/:part",
    "One audio file of an audiobook, with Range (http route)."
  ),
  route("cover", "/books/:asin/cover", "An audiobook's cover (http route)."),
  route(
    "chapters",
    "/books/:asin/chapters",
    "An audiobook's chapters as Podcasting 2.0 JSON (http route)."
  ),
];

/** The routes, given what their handlers read: settings, the store and the engine. */
export const routes = <ROut, E, R>(services: Layer.Layer<ROut, E, R>) =>
  serveHttpRouter(app.pipe(Layer.provide(services)), ROUTES);
