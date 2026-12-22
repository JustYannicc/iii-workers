// A visitor's session in a secrets worker that lets only its managers set a secret, and what an
// answer does when the session behind it cannot be saved: it comes back, without the values the
// save would have kept.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Layer, Option, Schema } from "effect";
import { call, testLayer } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  discover,
  discoveries,
  json,
  register,
  run,
} from "../src/contracts.ts";
import type { Site } from "../src/contracts.ts";
import { engineSessions, Sessions } from "../src/store.ts";
import type { Saved } from "../src/store.ts";
import { fakeSecrets } from "../src/testing/secrets.ts";
import { harness, until } from "./harness.ts";

const NAME = "web-sessions.stand-in._guest";

/**
 * A site that sets a new cookie on every answer and says it back under an ordinary name, as a
 * careless one might. `onRequest` hears each request before it is answered; with `held`, every
 * answer waits for it.
 */
const startShop = async (
  onRequest?: (path: string) => void,
  held?: Promise<null>,
  given = (count: number) => `visitor4value7number${count}`
) => {
  const sent: string[] = [];
  let count = 0;
  const server = createServer((req, res) => {
    sent.push(req.headers.cookie ?? "");
    count += 1;
    const text = given(count);
    const answer = () => {
      res.setHeader("set-cookie", `visit=${text}; Path=/`);
      if (req.url === "/" || req.url === undefined) {
        res.setHeader("content-type", "text/html");
        res.end(
          `<html><body><p class="title">Fresh today</p><p class="text">${text}</p></body></html>`
        );
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify(
          req.url === "/token"
            ? { access_token: "token-1" }
            : { found: ["Milk"], text }
        )
      );
    };
    onRequest?.(req.url ?? "");
    if (held === undefined) {
      answer();
    } else {
      void held.then(answer);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    const closed = once(server, "close");
    server.closeAllConnections();
    server.close();
    await closed;
  });
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return { origin: `http://127.0.0.1:${port}`, sent };
};

const describe = (
  origin: string,
  transport: "http" | "page" = "http"
): Site => ({
  apis: [],
  endpoints: [{ method: "POST", path: "/api/search" }],
  id: "stand-in",
  name: "Shop",
  origins: [origin],
  pace_ms: 250,
  pages: ["/"],
  signed_in: { css: ".account", path: "/" },
  transport,
});

const search = call(json, {
  body: { query: "milk" },
  guest: true,
  method: "POST",
  path: "/api/search",
  site: "stand-in",
});

const look = call(run, {
  guest: true,
  intent: "read",
  site: "stand-in",
  steps: [
    { do: "go", path: "/" },
    {
      as: "home",
      do: "read",
      fields: { text: { css: ".text" }, title: { css: ".title" } },
    },
  ],
});

type Intercept = ReturnType<typeof fakeSecrets>;

/** web-sessions' own store over a secrets worker that answers as `intercept` does. */
const storeOver = (intercept: Intercept) =>
  Layer.provide(engineSessions, testLayer({ intercept, name: "web-sessions" }));

const session: Saved = {
  cookies: [{ name: "visit", value: "one" }],
  saved_at: "2026-12-22T10:00:00.000Z",
  storage: {},
};

const inStore = async <A, E>(
  intercept: Intercept,
  effect: Effect.Effect<A, E, Sessions>
) =>
  await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(storeOver(intercept)))
  );

test("a visitor's session is saved, replaced and forgotten where only managers may set a secret", async () => {
  const vault = new Map<string, string>();
  const asked: string[] = [];
  const secrets = fakeSecrets(vault);
  const result = await inStore(
    (request, proceed) => {
      asked.push(request.functionId);
      return secrets(request, proceed);
    },
    Effect.gen(function* flow() {
      const sessions = yield* Sessions;
      const none = yield* sessions.remove("stand-in", "_guest");
      yield* sessions.write("stand-in", "_guest", session);
      yield* sessions.write("stand-in", "_guest", {
        ...session,
        saved_at: "later",
      });
      const kept = yield* sessions.read("stand-in", "_guest");
      const forgotten = yield* sessions.remove("stand-in", "_guest");
      return { forgotten, kept: Option.getOrUndefined(kept), none };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    forgotten: true,
    kept: { ...session, saved_at: "later" },
    none: false,
  });
  assert.equal(vault.size, 0);
  assert.deepEqual(
    asked.filter((id) => id !== "secrets::resolve"),
    ["secrets::compare-and-set", "secrets::compare-and-set", "secrets::delete"]
  );
});

for (const [when, before] of [
  ["the first save", undefined],
  ["a later save", JSON.stringify(session)],
] as const) {
  test(`${when} that another one overtook fails, and leaves the other's session`, async () => {
    const vault = new Map<string, string>();
    if (before !== undefined) {
      vault.set(NAME, before);
    }
    const theirs = JSON.stringify({ ...session, saved_at: "theirs" });
    const secrets = fakeSecrets(vault);
    const result = await inStore(
      (request, proceed) => {
        if (request.functionId === "secrets::compare-and-set") {
          vault.set(NAME, theirs);
        }
        return secrets(request, proceed);
      },
      Effect.gen(function* flow() {
        const sessions = yield* Sessions;
        return yield* Effect.flip(
          sessions.write("stand-in", "_guest", { ...session, saved_at: "ours" })
        );
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.match(result.success.reason, /changed meanwhile/u);
    assert.equal(vault.get(NAME), theirs);
  });
}

for (const transport of ["http", "page"] as const) {
  test(`a visitor's ${transport} calls work and keep their cookies where only managers may set a secret`, async () => {
    const shop = await startShop();
    const vault = new Map<string, string>();
    const h = harness({ sessions: storeOver(fakeSecrets(vault)) });
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* call(register, describe(shop.origin, transport));
        return [(yield* search).body, (yield* search).body];
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const found = { found: ["Milk"], text: "[withheld]" };
    assert.deepEqual(result.success, [found, found]);
    assert.equal(shop.sent[0], "");
    assert.ok(
      shop.sent.slice(1).every((cookie) => cookie.startsWith("visit=")),
      "every later request carries the cookie the one before it was given"
    );
    assert.ok(vault.has(NAME));
  });
}

const Logged = Schema.Struct({
  requestLogs: Schema.Array(
    Schema.Struct({ level: Schema.String, message: Schema.String })
  ),
});

/** The warnings in the wide event of the call to `id`. */
const warned = (h: ReturnType<typeof harness>, id: string) =>
  h.events
    .filter((event) => event.action === id)
    .flatMap((event) =>
      Schema.decodeUnknownOption(Logged)(event).pipe(
        Option.match({ onNone: () => [], onSome: (e) => e.requestLogs })
      )
    )
    .filter((line) => line.level === "warn")
    .map((line) => line.message);

const NOT_SAVED =
  "the session was not saved after the call: the store did not answer";

for (const transport of ["http", "page"] as const) {
  test(`a ${transport} call that worked answers though its session cannot be saved, and withholds it`, async () => {
    const shop = await startShop();
    const h = harness({ writes: { failing: true } });
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* call(register, describe(shop.origin, transport));
        return yield* search;
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.status, 200);
    assert.deepEqual(result.success.body, {
      found: ["Milk"],
      text: "[withheld]",
    });
    assert.deepEqual(warned(h, json.id), [NOT_SAVED]);
    assert.equal(h.kept.size, 0);
  });
}

test("a read of pages that worked answers though its session cannot be saved, and withholds it", async () => {
  const shop = await startShop();
  const h = harness({ writes: { failing: true } });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describe(shop.origin));
      return yield* look;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.results, {
    home: { text: "[withheld]", title: "Fresh today" },
  });
  assert.deepEqual(warned(h, run.id), [NOT_SAVED]);
});

test("a visitor's discovery is kept though its session cannot be saved", async () => {
  const shop = await startShop();
  const h = harness({ writes: { failing: true } });
  h.browser.person = async (tab) => {
    await Effect.runPromise(
      tab.fetch("POST", `${shop.origin}/api/search`, { query: "milk" })
    );
    return true;
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describe(shop.origin));
      yield* call(discover, { guest: true, site: "stand-in" });
      const found = yield* until(
        "the discovery to be kept",
        call(discoveries, { guest: true, site: "stand-in" }),
        ({ seen }) => seen.length > 0
      );
      // What the person did has an event of its own, sent once it is over.
      const lines = yield* until(
        "the person's event",
        Effect.sync(() => warned(h, `${discover.id}#person`)),
        (said) => said.length > 0
      );
      return { lines, seen: found.seen };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.seen.map((s) => `${s.method} ${s.path}`),
    ["POST /api/search"]
  );
  assert.deepEqual(result.success.lines, [NOT_SAVED]);
});

for (const [what, transport, made] of [
  ["an http call", "http", search],
  ["a page call", "page", search],
  ["a read of pages", "http", look],
] as const) {
  test(`${what} answers though the store went away while it ran, and withholds its session`, async () => {
    const reads = { failing: false };
    const writes = { failing: false };
    const shop = await startShop(() => {
      reads.failing = true;
      writes.failing = true;
    });
    const h = harness({ reads, writes });
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* call(register, describe(shop.origin, transport));
        return JSON.stringify(yield* made);
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.match(result.success, /Milk|Fresh today/u);
    assert.match(result.success, /"text":"\[withheld\]"/u);
  });
}

const SPENT = "visitor4value7number0";
const NEXT = "visitor4value7number2";
for (const [what, save, last] of [
  ["a save that worked", { fails: false, landing: false }, NEXT],
  ["a save that failed", { fails: true, landing: false }, NEXT],
  [
    "a save that was made though its answer was lost",
    { fails: true, landing: true },
    NEXT,
  ],
  [
    "a lost answer, back to its first value,",
    { fails: true, landing: true },
    SPENT,
  ],
] as const) {
  test(`a cookie turned over after ${what} is saved with the next one, and withheld`, async () => {
    const writes = { failing: false, landing: save.landing };
    // The store is away while the token's cookie is saved, and back for the call's.
    const shop = await startShop(
      (path) => {
        writes.failing = save.fails && path === "/token";
      },
      undefined,
      (count) => (count === 1 ? "visitor4value7number1" : last)
    );
    const h = harness({ writes });
    const site: Site = {
      ...describe(shop.origin),
      apis: [
        {
          auth: [
            {
              header: "x-token",
              token: { method: "GET", origin: shop.origin, path: "/token" },
            },
          ],
          origin: shop.origin,
        },
      ],
      endpoints: [
        { method: "POST", path: "/api/search" },
        { method: "GET", path: "/token" },
      ],
    };
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* call(register, site);
        h.kept.set("stand-in/_guest", {
          ...session,
          cookies: [
            {
              // As a call keeps it: the same value given again is the same cookie.
              domain: "127.0.0.1",
              expires: null,
              http_only: false,
              name: "visit",
              path: "/",
              same_site: null,
              secure: false,
              value: SPENT,
            },
          ],
          hosts: [shop.origin],
        });
        return (yield* search).body;
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, { found: ["Milk"], text: "[withheld]" });
    assert.deepEqual(warned(h, json.id), save.fails ? [NOT_SAVED] : []);
    assert.deepEqual(
      h.kept.get("stand-in/_guest")?.cookies.map(({ value }) => value),
      [last]
    );
  });
}

test("of two calls at once, each withholds the cookie it was given, though one is saved", async () => {
  const both = Promise.withResolvers<null>();
  let arrived = 0;
  const shop = await startShop(() => {
    arrived += 1;
    if (arrived === 2) {
      both.resolve(null);
    }
  }, both.promise);
  const h = harness({});
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describe(shop.origin));
      return yield* Effect.all([search, search], { concurrency: 2 });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const found = { found: ["Milk"], text: "[withheld]" };
  assert.deepEqual(
    result.success.map(({ body }) => body),
    [found, found]
  );
});
