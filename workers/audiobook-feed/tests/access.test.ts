// Who may read a feed: each feed opens only with its own minted token, each file only with its own
// file token or its feed's, and a revoked feed for nobody; nothing is served at a public address.
// The routes run here through Effect's web handler, on the state the worker keeps tokens in.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { call, implement, memoryState, serve, testLayer } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { presignUrl } from "iii-effect-adapters/storage";
import { afterAll, test } from "vitest";

import {
  fileToken,
  hashOf,
  isPrivateHost,
  namedPrivate,
  LIBRARY,
  matches,
  presented,
} from "../src/access.ts";
import { mintTokenLive, revokeTokenLive } from "../src/books.ts";
import { FeedHasToken, mintToken, revokeToken } from "../src/contracts.ts";
import { app } from "../src/routes.ts";
import { settings } from "../src/settings.ts";
import { change, keepToken, keptToken, SCOPE } from "../src/store.ts";

const ASIN = "B0EXAMPLE1";
const OTHER = "B0EXAMPLE2";

// iii's storage worker as a feed meets it: a signed GET on a local listener, here one that never
// finishes. `silent` sends nothing at all, `half` the start of the file.
const unfinished = () => ({
  arrived: Promise.withResolvers<null>(),
  ended: Promise.withResolvers<null>(),
});
const transfers = { half: unfinished(), silent: unfinished() };
const listener = createServer((request, response) => {
  const kind = request.url === "/half" ? "half" : "silent";
  response.on("close", () => {
    transfers[kind].ended.resolve(null);
  });
  if (kind === "half") {
    response.writeHead(200, {
      "content-length": "1000",
      "content-type": "audio/mp4",
    });
    response.write("the start");
  }
  transfers[kind].arrived.resolve(null);
});
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
  listener.address()
);
afterAll(() => {
  listener.closeAllConnections();
  listener.close();
});
const presignLive = implement(presignUrl, ({ key }) =>
  Effect.succeed({
    expires_at: "2099-01-01T00:00:00Z",
    url: `http://127.0.0.1:${port}/${key}`,
  })
);

test("a token matches only its own kept hash, compared whole", () => {
  const kept = hashOf("the token");
  assert.ok(matches("the token", kept));
  assert.ok(!matches("the token ", kept));
  assert.ok(!matches(undefined, kept));
  assert.ok(!matches("the token", undefined));
});

test("a file token is the file's and the feed's alone", () => {
  const kept = hashOf("the token");
  const audio = fileToken(kept, ASIN, `books/${ASIN}/audio/0`);
  assert.notEqual(audio, fileToken(kept, ASIN, `books/${ASIN}/audio/1`));
  assert.notEqual(audio, fileToken(kept, LIBRARY, `books/${ASIN}/audio/0`));
  assert.notEqual(
    audio,
    fileToken(hashOf("another"), ASIN, `books/${ASIN}/audio/0`)
  );
  assert.ok(!audio.includes("the token"));
});

test("a token comes as a Basic password, whatever the username or the scheme's case, or as ?key=", () => {
  const url = new URL("http://localhost/audiobooks/feed");
  const basic = `Basic ${Buffer.from("anyone:k1").toString("base64")}`;
  assert.deepEqual(
    presented({ authorization: basic.replace("Basic", "basic") }, url),
    { key: "k1", via: "basic" }
  );
  assert.deepEqual(presented({}, new URL(`${url.href}?key=k2`)), {
    key: "k2",
    via: "query",
  });
  assert.deepEqual(presented({}, url), { key: undefined, via: "none" });
});

test("only names a private network reaches are private", () => {
  for (const host of [
    "localhost:3111",
    // check-public: allow-next-line a made-up private name the test is about
    "engine.tail1234.ts.net",
    // check-public: allow-next-line a made-up private name the test is about
    "nas.local",
    // check-public: allow-next-line a made-up private name the test is about
    "10.0.0.5",
    // check-public: allow-next-line a made-up private name the test is about
    "100.82.1.2:443",
    // check-public: allow-next-line a made-up private name the test is about
    "[fd7a:115c:a1e0::1]",
  ]) {
    assert.ok(isPrivateHost(host), host);
  }
  for (const host of [
    "example.com",
    "feeds.example.com:443",
    "8.8.8.8",
    "[::ffff:8.8.8.8]",
    "[2002:808:808::1]",
    "[64:ff9b::808:808]",
    "[fc::1]",
    "[fe8::1]",
    "[2001:4860::1]",
    "ts.net.example.com",
  ]) {
    assert.ok(!isPrivateHost(host), host);
  }
});

test("a name of the operator's own domain is private only when the environment names it, whole", () => {
  const named = namedPrivate(" Books.example.com ,, other.example.com");
  assert.ok(isPrivateHost("books.example.com", named));
  assert.ok(isPrivateHost("BOOKS.example.com:443", named));
  for (const host of [
    "example.com",
    "a.books.example.com",
    "books.example.com.evil.example",
    "books.example.com.",
  ]) {
    assert.ok(!isPrivateHost(host, named), host);
  }
  // An address is judged by its number, whatever the list says.
  assert.ok(!isPrivateHost("8.8.8.8", namedPrivate("8.8.8.8")));
  assert.deepEqual(namedPrivate(""), []);
  assert.ok(!isPrivateHost("books.example.com", namedPrivate("")));
});

const book = (asin: string, keys: readonly string[] = ["k"]) => ({
  asin,
  book: {
    added_at: "2026-01-01T00:00:00.000Z",
    asin,
    authors: ["Ada Author"],
    chapters: [{ length_ms: 1000, start_ms: 0, title: "One" }],
    files: keys.map((key) => ({
      bucket: "media",
      bytes: 10,
      content_type: "audio/mp4",
      key,
    })),
    narrators: [],
    title: `The Quiet Harbour ${asin}`,
  },
  status: "ready" as const,
  title: `The Quiet Harbour ${asin}`,
});

const services = (state: MemoryState, privateAddress: string) =>
  Layer.mergeAll(
    settings.of({
      account: "",
      checkEveryMinutes: 60,
      copy: "new",
      importBuckets: ["media"],
      parallelCopies: 2,
      privateAddress,
      title: "Audiobooks",
      waitSeconds: 20,
    }),
    keyValueStore({ scope: SCOPE })
  ).pipe(Layer.provideMerge(testLayer({ state })), (deps) =>
    serve(mintTokenLive, revokeTokenLive, presignLive).pipe(
      Layer.provideMerge(deps)
    )
  );

/** The routes on fresh state with two books in the feeds; `run` calls functions on the same. */
const feeds = async (privateAddress = "https://localhost:8443") => {
  const state = memoryState();
  const runtime = ManagedRuntime.make(services(state, privateAddress));
  await runtime.runPromise(
    Effect.all([ASIN, OTHER].map((asin) => change(asin, () => book(asin))))
  );
  const context = await runtime.context();
  const web = HttpRouter.toWebHandler(
    app.pipe(Layer.provide(HttpServer.layerServices))
  );
  return {
    dispose: async () => {
      await web.dispose();
      await runtime.dispose();
    },
    get: async (path: string, headers: Record<string, string> = {}) => {
      const response = await web.handler(
        new Request(new URL(path, "http://localhost").href, { headers }),
        context
      );
      return { body: await response.text(), status: response.status };
    },
    open: async (
      path: string,
      headers: Record<string, string>,
      signal: AbortSignal | null = null
    ) =>
      await web.handler(
        new Request(new URL(path, "http://localhost").href, {
          headers,
          signal,
        }),
        context
      ),
    run: runtime.runPromise,
    status: async (path: string, headers: Record<string, string> = {}) => {
      const response = await web.handler(
        new Request(new URL(path, "http://localhost").href, { headers }),
        context
      );
      return response.status;
    },
  };
};

const basic = (token: string) => ({
  authorization: `Basic ${Buffer.from(`feed:${token}`).toString("base64")}`,
});

/** An address from a feed's XML, as a path with its query. */
const pathIn = (xml: string, pattern: RegExp) => {
  const found = pattern.exec(xml)?.groups?.url;
  assert.ok(found !== undefined, `no ${pattern} in the feed`);
  const url = new URL(found.replaceAll("&amp;", "&"));
  return `${url.pathname}${url.search}`;
};

test("minting returns a token once and keeps only its hash", async () => {
  const at = await feeds();
  try {
    const minted = await at.run(call(mintToken, { asin: ASIN }));
    assert.equal(minted.feed, ASIN);
    assert.equal(
      minted.address,
      `https://localhost:8443/audiobooks/books/${ASIN}/feed`
    );
    assert.equal(minted.with_token, `${minted.address}?key=${minted.token}`);
    const kept = await at.run(keptToken(ASIN));
    assert.equal(kept, hashOf(minted.token));
    assert.notEqual(kept, minted.token);
  } finally {
    await at.dispose();
  }
});

test("a feed opens only with its own token; its files carry their own, never the feed's", async () => {
  const at = await feeds();
  try {
    assert.equal(
      await at.status("/audiobooks/feed"),
      401,
      "no token minted yet"
    );
    const library = await at.run(call(mintToken, {}));
    const one = await at.run(call(mintToken, { asin: ASIN }));

    const xml = await at.get("/audiobooks/feed", basic(library.token));
    assert.equal(xml.status, 200);
    assert.ok(
      !xml.body.includes(library.token),
      "the feed's token is in no address"
    );
    assert.match(xml.body, /\?f=library&amp;t=/u);

    assert.equal(
      await at.status("/audiobooks/feed", basic(one.token)),
      401,
      "a book's token does not open the library"
    );
    assert.equal(
      await at.status(`/audiobooks/books/${ASIN}/feed`, basic(one.token)),
      200
    );
    assert.equal(
      await at.status(`/audiobooks/books/${OTHER}/feed`, basic(one.token)),
      401,
      "nor another book"
    );
    assert.equal(
      await at.status(`/audiobooks/feed?key=${library.token}`),
      200,
      "?key= opens it too"
    );

    // The chapters address in the feed opens with its file token, and only that file.
    const chapters = pathIn(xml.body, /<podcast:chapters url="(?<url>[^"]+)"/u);
    assert.equal(await at.status(chapters), 200);
    assert.equal(
      await at.status(chapters.replace("/chapters", "/cover")),
      401,
      "a file token opens one file"
    );
    assert.equal(await at.status(chapters.replace(ASIN, OTHER)), 401);
    assert.equal(
      await at.status(`/audiobooks/books/${ASIN}/chapters`),
      401,
      "no token, no file"
    );
    assert.equal(
      await at.status(`/audiobooks/books/${ASIN}/chapters`, basic(one.token)),
      200,
      "the feed's token as Basic"
    );
  } finally {
    await at.dispose();
  }
});

test("revoking one feed closes it and its file addresses, and no other", async () => {
  const at = await feeds();
  try {
    const library = await at.run(call(mintToken, {}));
    const one = await at.run(call(mintToken, { asin: ASIN }));
    const xml = await at.get(
      `/audiobooks/books/${ASIN}/feed`,
      basic(one.token)
    );
    const chapters = pathIn(xml.body, /<podcast:chapters url="(?<url>[^"]+)"/u);

    const revoked = await at.run(call(revokeToken, { asin: ASIN }));
    assert.deepEqual(revoked, { feed: ASIN, revoked: true });
    assert.equal(
      await at.status(`/audiobooks/books/${ASIN}/feed`, basic(one.token)),
      401
    );
    assert.equal(
      await at.status(chapters),
      401,
      "its file addresses close with it"
    );
    assert.equal(
      await at.status("/audiobooks/feed", basic(library.token)),
      200,
      "the library keeps its token"
    );

    const again = await at.run(call(mintToken, { asin: ASIN }));
    assert.notEqual(again.token, one.token);
    assert.equal(
      await at.status(`/audiobooks/books/${ASIN}/feed`, basic(one.token)),
      401,
      "a replaced token stays closed"
    );
    assert.equal(
      await at.status(`/audiobooks/books/${ASIN}/feed`, basic(again.token)),
      200
    );
  } finally {
    await at.dispose();
  }
});

test("nothing is served to a request addressed to a public name, or with a public address set", async () => {
  const at = await feeds();
  try {
    const library = await at.run(call(mintToken, {}));
    const answer = await at.get("/audiobooks/feed", {
      ...basic(library.token),
      host: "feeds.example.com",
    });
    assert.equal(answer.status, 403);
  } finally {
    await at.dispose();
  }
  const published = await feeds("https://feeds.example.com");
  try {
    const library = await published.run(call(mintToken, {}));
    const answer = await published.get(
      "/audiobooks/feed",
      basic(library.token)
    );
    assert.equal(answer.status, 503);
    assert.doesNotMatch(answer.body, /Quiet Harbour/u);
  } finally {
    await published.dispose();
  }
});

test("a request interrupted before storage answers ends the transfer, and so does an app that stops halfway through the file", async () => {
  const at = await feeds();
  try {
    await at.run(change(ASIN, () => book(ASIN, ["silent", "half"])));
    const { token } = await at.run(call(mintToken, { asin: ASIN }));
    const audio = `/audiobooks/books/${ASIN}/audio`;

    const early = new AbortController();
    const waiting = at.open(`${audio}/0`, basic(token), early.signal);
    await transfers.silent.arrived.promise;
    early.abort();
    await transfers.silent.ended.promise;
    await waiting;

    const playing = await at.open(`${audio}/1`, basic(token));
    assert.equal(playing.status, 200);
    const reader = playing.body?.getReader();
    assert.ok(reader !== undefined);
    const { done } = await reader.read();
    assert.equal(done, false);
    await reader.cancel();
    await transfers.half.ended.promise;
  } finally {
    await at.dispose();
  }
});

test("a feed that has a token refuses another, and keeps it, until replace is asked for", async () => {
  const at = await feeds();
  try {
    const first = await at.run(call(mintToken, { asin: ASIN }));
    const feed = `/audiobooks/books/${ASIN}/feed`;
    const refused = await at.run(Effect.flip(call(mintToken, { asin: ASIN })));
    assert.ok(refused instanceof FeedHasToken);
    assert.equal(refused.feed, ASIN);
    assert.equal(await at.status(`${feed}?key=${first.token}`), 200);
    // Another feed's token is its own.
    await at.run(call(mintToken, { asin: OTHER }));
    const second = await at.run(call(mintToken, { asin: ASIN, replace: true }));
    assert.notEqual(second.token_id, first.token_id);
    assert.equal(await at.status(`${feed}?key=${first.token}`), 401);
    assert.equal(await at.status(`${feed}?key=${second.token}`), 200);
  } finally {
    await at.dispose();
  }
});

const later = <A>(answer: () => A) =>
  Effect.yieldNow.pipe(Effect.andThen(Effect.sync(answer)));

/** A store that answers a turn later, as iii's state does: two calls on it can take turns. */
const slowStore = () => {
  const kept = new Map<string, string>();
  return Layer.succeed(
    KeyValueStore.KeyValueStore,
    KeyValueStore.makeStringOnly({
      clear: later(() => {
        kept.clear();
      }),
      get: (key) => later(() => kept.get(key)),
      keys: later(() => [...kept.keys()]),
      remove: (key) =>
        later(() => {
          kept.delete(key);
        }),
      set: (key, value) =>
        later(() => {
          kept.set(key, value);
        }),
      size: later(() => kept.size),
    })
  );
};

test("of several calls at once for a feed without a token, one keeps its own and the others are refused", async () => {
  const { answers, hash } = await Effect.runPromise(
    Effect.gen(function* atOnce() {
      const all = yield* Effect.forEach(
        ["a", "b", "c", "d"],
        (each) =>
          keepToken(ASIN, { hash: each, id: each, replace: false }).pipe(
            Effect.map((isKept) => (isKept ? [each] : []))
          ),
        { concurrency: "unbounded" }
      );
      return { answers: all.flat(), hash: yield* keptToken(ASIN) };
    }).pipe(Effect.provide(slowStore()))
  );
  assert.equal(answers.length, 1);
  assert.equal(hash, answers[0]);
});
