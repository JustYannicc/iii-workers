// Sessions kept by Connect: read by the secret's name, replaced by compare-and-set, the place
// asked for (and so the account brought into being) only on a sign-in's first save, and the one
// move of the sessions web-sessions kept under its own name.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { Effect, Layer, Option, Schema } from "effect";
import { implement, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  AccountNotFound,
  UnknownService,
  webSession,
} from "../src/connect-contracts.ts";
import { connectSessions, EMPTY, movedInto } from "../src/connect-store.ts";
import { movedToConnect } from "../src/move-sessions.ts";
import { saveAccount } from "../src/records.ts";
import { fitted, unpacked } from "../src/session-text.ts";
import { Saved as SavedSchema, Sessions } from "../src/store.ts";
import type { Saved, Unconfirmed } from "../src/store.ts";
import { fakeSecrets } from "../src/testing/secrets.ts";

const session: Saved = {
  cookies: [{ name: "sid", value: "s-1" }],
  hosts: ["https://shop.example.com"],
  saved_at: "2026-12-12T10:00:00.000Z",
  storage: {},
};

/**
 * An engine with a stand-in for Connect's function over one vault: for an account Connect keeps
 * (made on its page), it creates the empty secret, as Connect does, and counts each ask.
 */
const engine = (
  vault: Map<string, string>,
  sites = new Set(["shop"]),
  kept = new Set(["shop/personal"])
) => {
  const asked: string[] = [];
  const stand = serve(
    implement(webSession, ({ account, site }) => {
      asked.push(`${site}/${account}`);
      if (!sites.has(site)) {
        return Effect.fail(new UnknownService({ known: [], service: site }));
      }
      if (!kept.has(`${site}/${account}`)) {
        return Effect.fail(
          new AccountNotFound({
            account,
            available: [],
            service: site,
            sign_in_url: `https://connect.example.com/connect/start?service=${site}&account=${account}`,
          })
        );
      }
      const name = `connect.web.${site}.${account}`;
      if (!vault.has(name)) {
        vault.set(name, EMPTY);
      }
      return Effect.succeed({
        consumers: ["connect", "web-sessions"],
        secret: `secret://${name}`,
      });
    })
  );
  const layer = Layer.provideMerge(
    stand,
    testLayer({ intercept: fakeSecrets(vault), name: "web-sessions" })
  );
  return { asked, layer };
};

const run = async <A, E>(
  layer: Layer.Layer<IIIWorker>,
  effect: Effect.Effect<A, E, Sessions | IIIWorker>
) =>
  await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(Layer.provideMerge(connectSessions, layer))
    )
  );

test("a sign-in's first save brings the place into being; later reads and saves use it by name", async () => {
  const vault = new Map<string, string>();
  const { asked, layer } = engine(vault);
  const result = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      const before = yield* sessions.read("shop", "personal");
      const askedOnRead = asked.length;
      yield* sessions.write("shop", "personal", session, { fresh: true });
      const after = yield* sessions.read("shop", "personal");
      yield* sessions.write("shop", "personal", {
        ...session,
        saved_at: "later",
      });
      const forgotten = yield* sessions.remove("shop", "personal");
      const gone = yield* sessions.read("shop", "personal");
      return { after, askedOnRead, before, forgotten, gone };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(Option.isNone(result.success.before), "nothing before a sign-in");
  assert.deepEqual(Option.getOrUndefined(result.success.after), session);
  assert.equal(result.success.forgotten, true);
  assert.ok(Option.isNone(result.success.gone));
  assert.equal(vault.get("connect.web.shop.personal"), EMPTY);
  assert.ok(
    ![...vault.keys()].some((k) => k.startsWith("web-sessions.")),
    "nothing under its own name"
  );
  assert.equal(
    result.success.askedOnRead,
    0,
    "reading an account that never signed in asks Connect for nothing"
  );
  assert.deepEqual(asked, ["shop/personal", "shop/personal", "shop/personal"]);
});

test("a sign-in's first save, and a forget, delete a session left from before Connect kept them", async () => {
  const vault = new Map<string, string>([
    ["web-sessions.shop.personal", JSON.stringify(session)],
  ]);
  const { layer } = engine(vault);
  const signedIn = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      yield* sessions.write("shop", "personal", session, { fresh: true });
    })
  );
  assert.ok(signedIn._tag === "Success", JSON.stringify(signedIn));
  assert.ok(!vault.has("web-sessions.shop.personal"), "gone on sign-in");
  vault.set("web-sessions.shop.personal", JSON.stringify(session));
  const forgot = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      return yield* sessions.remove("shop", "personal");
    })
  );
  assert.ok(forgot._tag === "Success", JSON.stringify(forgot));
  assert.ok(!vault.has("web-sessions.shop.personal"), "gone on forget");
});

test("a place Connect names otherwise than reads find it by saves nothing", async () => {
  const vault = new Map<string, string>();
  const elsewhere = serve(
    implement(webSession, () =>
      Effect.succeed({
        consumers: ["connect", "web-sessions"],
        secret: "secret://connect.web.shop.someone-else",
      })
    )
  );
  const result = await run(
    Layer.provideMerge(
      elsewhere,
      testLayer({ intercept: fakeSecrets(vault), name: "web-sessions" })
    ),
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      yield* sessions.write("shop", "personal", session, { fresh: true });
    })
  );
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.match(result.failure.reason, /under another name/u);
  assert.equal(vault.size, 0);
});

test("an account removed in Connect stays removed: a late save fails, a forget asks nothing", async () => {
  const vault = new Map<string, string>();
  const { asked, layer } = engine(vault);
  const result = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      yield* sessions.write("shop", "personal", session, { fresh: true });
      const askedBefore = asked.length;
      // Connect's removal: the secret is deleted, then forget is called; a run still in flight saves.
      vault.delete("connect.web.shop.personal");
      const late = yield* Effect.flip(
        sessions.write("shop", "personal", session)
      );
      const forgotten = yield* sessions.remove("shop", "personal");
      const read = yield* sessions.read("shop", "personal");
      return { askedAfter: asked.length - askedBefore, forgotten, late, read };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.late._tag, "StoreFailed");
  assert.equal(result.success.forgotten, false);
  assert.ok(Option.isNone(result.success.read));
  assert.equal(result.success.askedAfter, 0, "Connect was never asked again");
  assert.ok(!vault.has("connect.web.shop.personal"), "not brought back");
});

test("a site Connect keeps no web accounts for: the sign-in's save fails, saving nothing", async () => {
  const vault = new Map<string, string>();
  const { layer } = engine(vault);
  const result = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      return yield* Effect.flip(
        sessions.write("elsewhere", "personal", session, { fresh: true })
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success._tag, "StoreFailed");
  assert.match(result.success.reason, /keeps no web accounts/u);
  assert.equal(vault.size, 0);
});

test("an account Connect does not keep: the sign-in's save fails with how to add it, saving nothing", async () => {
  const vault = new Map<string, string>();
  const { layer } = engine(vault);
  const result = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      return yield* Effect.flip(
        sessions.write("shop", "work", session, { fresh: true })
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success._tag, "StoreFailed");
  assert.match(result.success.reason, /Connect's page/u);
  assert.equal(vault.size, 0);
});

test("a visitor's session stays in web-sessions' own store", async () => {
  const vault = new Map<string, string>();
  const { asked, layer } = engine(vault);
  const result = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      yield* sessions.write("shop", "_guest", session);
      return yield* sessions.read("shop", "_guest");
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(Option.isSome(result.success));
  assert.ok(vault.has("web-sessions.shop._guest"));
  assert.equal(asked.length, 0);
});

test("the move puts each kept session into Connect's and deletes its own copy then, or when Connect keeps no such account", async () => {
  const vault = new Map<string, string>([
    ["web-sessions.shop.personal", JSON.stringify(session)],
    ["web-sessions.shop.work", JSON.stringify(session)],
    [
      "connect.web.shop.work",
      JSON.stringify({ ...session, saved_at: "newer" }),
    ],
    ["web-sessions.gone.personal", JSON.stringify(session)],
    ["web-sessions.shop.old", JSON.stringify(session)],
  ]);
  // Connect keeps personal and work; old was never connected on its page.
  const { layer } = engine(
    vault,
    new Set(["shop"]),
    new Set(["shop/personal", "shop/work"])
  );
  const result = await Effect.runPromise(
    Effect.result(
      Effect.gen(function* flow() {
        for (const [site, account] of [
          ["shop", "personal"],
          ["shop", "work"],
          ["gone", "personal"],
          ["shop", "old"],
        ] as const) {
          yield* saveAccount({ account, site, state: "connected" });
        }
        // The move runs in the background at start: wait for it on the vault itself.
        yield* Effect.scoped(Layer.build(movedToConnect));
        yield* waitFor(
          "the move",
          () =>
            !vault.has("web-sessions.shop.personal") &&
            !vault.has("web-sessions.shop.work") &&
            !vault.has("web-sessions.shop.old"),
          { seen: () => [...vault.keys()] }
        );
      }).pipe(Effect.provide(layer))
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(
    vault.get("connect.web.shop.personal"),
    JSON.stringify(session),
    "moved from empty"
  );
  assert.equal(
    vault.get("connect.web.shop.work"),
    JSON.stringify({ ...session, saved_at: "newer" }),
    "a session Connect already holds is left alone"
  );
  assert.ok(
    vault.has("web-sessions.gone.personal"),
    "a site Connect keeps nothing for stays until it does"
  );
  assert.ok(
    !vault.has("web-sessions.shop.old") && !vault.has("connect.web.shop.old"),
    "an account Connect does not keep is no account: its copy goes, and nothing is made for it"
  );
});

const waiting: Unconfirmed = {
  checked_at: session.saved_at,
  checked_by: "digest",
  id: "one",
  kept_at: session.saved_at,
  origin: "https://shop.example.com",
  session: { ...session, cookies: [{ name: "sid", value: "s-2" }] },
};
const name = "connect.web.shop.personal";

/** The session part of the value as a web-sessions from before kept sign-ins decodes it. */
const previous = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      cookies: Schema.Array(
        Schema.Struct({ name: Schema.String, value: Schema.String })
      ),
      hosts: Schema.optionalKey(Schema.Array(Schema.String)),
      saved_at: Schema.String,
      signed_in_on: Schema.optionalKey(Schema.Array(Schema.String)),
      session_storage: Schema.optionalKey(
        Schema.Record(
          Schema.String,
          Schema.Record(Schema.String, Schema.String)
        )
      ),
      storage: Schema.Record(
        Schema.String,
        Schema.Record(Schema.String, Schema.String)
      ),
    })
  )
);

test("a kept sign-in is no session, to this web-sessions or an older one", async () => {
  const vault = new Map<string, string>();
  const { layer } = engine(vault);
  const result = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      yield* sessions.writeUnconfirmed("shop", "personal", waiting, {
        fresh: true,
      });
      return {
        kept: yield* sessions.readUnconfirmed("shop", "personal"),
        read: yield* sessions.read("shop", "personal"),
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(Option.getOrUndefined(result.success.kept), waiting);
  assert.ok(Option.isNone(result.success.read));
  assert.ok(Option.isNone(previous(vault.get(name))));
});

test("a session's writes carry the kept sign-in along, and a sign-in that connects drops it", async () => {
  const vault = new Map([[name, JSON.stringify(session)]]);
  const { layer } = engine(vault);
  const later = { ...session, saved_at: "later" };
  const result = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      const left = sessions.readUnconfirmed("shop", "personal");
      yield* sessions.writeUnconfirmed("shop", "personal", waiting);
      const beside = yield* sessions.read("shop", "personal");
      assert.deepEqual(
        Option.getOrUndefined(previous(vault.get(name))),
        session
      );
      yield* sessions.write("shop", "personal", later);
      const carried = yield* left;
      yield* sessions.write("shop", "personal", session, { signedIn: true });
      return { beside, carried, dropped: yield* left };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(Option.getOrUndefined(result.success.beside), session);
  assert.deepEqual(Option.getOrUndefined(result.success.carried), waiting);
  assert.ok(Option.isNone(result.success.dropped));
  assert.equal(vault.get(name), JSON.stringify(session));
});

test("dropping a kept sign-in leaves the session, and removing the account leaves neither", async () => {
  const vault = new Map([[name, JSON.stringify(session)]]);
  const { layer } = engine(vault);
  const result = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      yield* sessions.writeUnconfirmed("shop", "personal", waiting);
      const dropped = yield* sessions.dropUnconfirmed("shop", "personal");
      const again = yield* sessions.dropUnconfirmed("shop", "personal");
      const after = vault.get(name);
      yield* sessions.writeUnconfirmed("shop", "personal", waiting);
      yield* sessions.remove("shop", "personal");
      return { after, again, dropped };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    after: JSON.stringify(session),
    again: false,
    dropped: true,
  });
  assert.equal(vault.get(name), EMPTY);
});

test("a sign-in kept for an account removed in Connect saves nothing", async () => {
  const vault = new Map<string, string>();
  const { layer } = engine(vault);
  const result = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      return yield* Effect.flip(
        sessions.writeUnconfirmed("shop", "work", waiting, { fresh: true })
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.code, "account_not_found");
  assert.equal(vault.size, 0);
});

test("the move puts an old session beside a kept sign-in", () => {
  const moved = movedInto(
    JSON.stringify({ unconfirmed: waiting }),
    JSON.stringify(session)
  );
  assert.deepEqual(JSON.parse(Option.getOrThrow(moved)), {
    ...session,
    unconfirmed: waiting,
  });
  assert.ok(
    Option.isNone(movedInto(JSON.stringify(session), JSON.stringify(session)))
  );
});

/** What a page can keep: a cache of many like records, or bytes that no compression helps. */
const cache = (kilobytes: number) =>
  '{"id":1234,"title":"An episode","seen":false},'.repeat(
    Math.ceil((kilobytes * 1024) / 46)
  );
const noise = (kilobytes: number) =>
  randomBytes(kilobytes * 768).toString("base64");

/** Saves `saved` as a first sign-in does, and reads it back; and the secret's own size. */
const roundTrip = async (saved: Saved) => {
  const vault = new Map<string, string>();
  const { layer } = engine(vault);
  const result = await run(
    layer,
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      yield* sessions.write("shop", "personal", saved, { fresh: true });
      return yield* sessions.read("shop", "personal");
    })
  );
  const text = vault.get("connect.web.shop.personal") ?? "";
  return { bytes: Buffer.byteLength(text), result };
};

test("a session larger than a secret may be is kept whole, compressed", async () => {
  const saved = {
    ...session,
    storage: { "https://shop.example.com": { cache: cache(400), token: "t" } },
  };
  const { bytes, result } = await roundTrip(saved);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(Option.getOrUndefined(result.success), saved);
  assert.ok(bytes < 65_536);
});

test("what still does not fit loses its largest page entries, never a cookie or a token", async () => {
  const { bytes, result } = await roundTrip({
    ...session,
    session_storage: { "https://shop.example.com": { media: noise(90) } },
    storage: {
      "https://shop.example.com": { blob: noise(80), small: "s", token: "t" },
    },
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(Option.getOrUndefined(result.success), {
    ...session,
    session_storage: { "https://shop.example.com": {} },
    storage: { "https://shop.example.com": { small: "s", token: "t" } },
  });
  assert.ok(bytes <= 65_536);
});

test("a thousand small entries are fitted at once, and a named key is never left out", () => {
  const many = Object.fromEntries(
    Array.from({ length: 1000 }, (_, n) => [`item-${n}`, noise(1)])
  );
  let tries = 0;
  const { leftOut, text } = fitted(
    {
      session: {
        ...session,
        storage: { "https://shop.example.com": { ...many, basket: noise(8) } },
      },
    },
    (held) => {
      tries += 1;
      return JSON.stringify(held);
    },
    { keys: ["basket"] }
  );
  assert.ok(text !== undefined && Buffer.byteLength(text) <= 65_536);
  assert.ok(leftOut > 900 && leftOut < 1000);
  assert.match(unpacked(text), /"basket"/u);
  // A dozen tries, not one for each entry.
  assert.ok(tries < 15);
});

const small = (kilobytes: number) =>
  Object.fromEntries(
    Array.from({ length: kilobytes / 2 }, (_, n) => [`item-${n}`, noise(2)])
  );

const stored = (kilobytes: number) => ({
  ...session,
  storage: {
    "https://shop.example.com": { ...small(kilobytes), t0ken: "t" },
  },
});

test("a kept sign-in gives way before the account's own session does", () => {
  const { text } = fitted(
    {
      session: stored(30),
      unconfirmed: { ...waiting, session: stored(40) },
    },
    JSON.stringify
  );
  assert.ok(text !== undefined);
  const kept = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ session: SavedSchema }))
  )(unpacked(text));
  assert.equal(
    Object.keys(kept.session.storage["https://shop.example.com"] ?? {}).length,
    16
  );
});

test("a large entry of the working session outlasts every entry of a kept sign-in", () => {
  const at = "https://shop.example.com";
  const { text } = fitted(
    {
      session: { ...session, storage: { [at]: { "persist:root": noise(20) } } },
      unconfirmed: {
        ...waiting,
        session: { ...session, storage: { [at]: small(60) } },
      },
    },
    JSON.stringify
  );
  assert.ok(text !== undefined);
  assert.match(unpacked(text), /"persist:root"/u);
});

test("a kept sign-in that does not fit beside the working session is left out, never the session", () => {
  const at = "https://shop.example.com";
  const full = { ...session, storage: { [at]: small(44) } };
  const heavy = {
    ...waiting,
    session: { ...session, cookies: [{ name: "sid", value: noise(20) }] },
  };
  const { text, unconfirmedLeftOut } = fitted(
    { session: full, unconfirmed: heavy },
    JSON.stringify
  );
  assert.ok(text !== undefined);
  assert.equal(unconfirmedLeftOut, true);
  const kept = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ session: SavedSchema }))
  )(unpacked(text));
  assert.deepEqual(kept.session.storage, full.storage);
});

test("an old session that no longer works makes room for a new sign-in nobody could confirm", async () => {
  const at = "https://shop.example.com";
  const old = { ...session, storage: { [at]: small(60) } };
  const fresh = {
    ...waiting,
    session: {
      ...session,
      cookies: [{ name: "sid", value: noise(4) }],
      storage: { [at]: { mine: noise(2) } },
    },
  };
  const keeping = async (ownWorks: boolean) => {
    const vault = new Map<string, string>();
    const { layer } = engine(vault);
    return await run(
      layer,
      Effect.gen(function* flow() {
        const sessions = yield* Sessions;
        yield* sessions.write("shop", "personal", old, { fresh: true });
        yield* sessions.writeUnconfirmed("shop", "personal", fresh, {
          ownWorks,
        });
        return {
          kept: yield* sessions.readUnconfirmed("shop", "personal"),
          own: yield* sessions.read("shop", "personal"),
        };
      })
    );
  };
  const refused = await keeping(true);
  assert.ok(refused._tag === "Failure");
  const kept = await keeping(false);
  assert.ok(kept._tag === "Success", JSON.stringify(kept));
  assert.deepEqual(Option.getOrUndefined(kept.success.kept), fresh);
  assert.deepEqual(
    Option.getOrUndefined(kept.success.own)?.cookies,
    old.cookies
  );
});

test("a new cache goes before the old session's token does", () => {
  const at = "https://shop.example.com";
  const { text } = fitted(
    {
      session: {
        ...session,
        storage: { [at]: { access_token_app: noise(2), prefs: "p" } },
      },
      unconfirmed: {
        ...waiting,
        session: { ...session, storage: { [at]: { cache: noise(200) } } },
      },
    },
    JSON.stringify,
    { ownWorks: false }
  );
  assert.ok(text !== undefined);
  assert.match(unpacked(text), /access_token_app/u);
  assert.doesNotMatch(unpacked(text), /"cache"/u);
});

test("a page's large cache goes first though it is named after the user, and a small one stays with the tokens", () => {
  const at = "https://shop.example.com";
  const { leftOut, text } = fitted(
    {
      session: {
        ...session,
        storage: {
          [at]: {
            access_token_app: noise(2),
            prefs: noise(30),
            user_cache: noise(60),
            user_cache_key: "k",
          },
        },
      },
    },
    JSON.stringify
  );
  assert.ok(text !== undefined);
  const kept = unpacked(text);
  assert.equal(leftOut, 1);
  assert.doesNotMatch(kept, /"user_cache":/u);
  for (const stays of [/access_token_app/u, /prefs/u, /user_cache_key/u]) {
    assert.match(kept, stays);
  }
});

test("cookies too large for a secret fail the save and leave the account's place as it was", async () => {
  const { bytes, result } = await roundTrip({
    ...session,
    cookies: [{ name: "sid", value: noise(90) }],
  });
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "StoreFailed");
  assert.equal(bytes, EMPTY.length);
});
