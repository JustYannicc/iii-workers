// A messages::list cursor from a chat's backend pages that backend only: it carries the backend's
// name, as the joined form of one backend (`{ "<backend>": "<its own cursor>" }`, base64url), the
// shape list cursors have had since before the history, so one given out by either still pages.
// A cursor of one backend named with another backend's chat is refused before any backend is
// asked. The hub runs with the history off, so every page comes from a backend.
import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { backendContracts } from "../src/backend.ts";
import { listFunctions } from "../src/backends.ts";
import { list } from "../src/contracts.ts";
import { hub } from "../src/hub.ts";
import type { Message } from "../src/model.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";

const BACKENDS = ["alpha", "beta"] as const;
type Backend = (typeof BACKENDS)[number];

const defaults: Settings = {
  // Nothing is closed to anyone, so a page is asked for and nothing else.
  agentsMayRead: {
    otherNetworks: true,
    signal: true,
    telegram: true,
    whatsapp: true,
    x: true,
  },
  attachmentHours: 24,
  backendSeconds: 5,
  backfillDays: 36_500,
  backfillPages: 10,
  historyGapDeletions: 100,
  historyGaps: 1000,
  historyPage: 3,
  historyRetryMostSeconds: 300,
  historyRetrySeconds: 5,
  mostFileMegabytes: 10,
  sendsPerHour: 60,
  sendsPerMinute: 6,
};

const said = (id: string): Message => ({
  account: "acc",
  attachments: [],
  chat: "room",
  from_me: false,
  id,
  kind: "text",
  reactions: [],
  sender: { id: "ada", name: "Ada" },
  sent_at: new Date(Date.UTC(2026, 11, 1, 10, 0)).toISOString(),
  text: `note ${id}`,
});

/** A list cursor as the hub wrote it before the history: base64url JSON of backend → its cursor. */
const keyed = (cursors: Record<string, string>) =>
  Buffer.from(JSON.stringify(cursors)).toString("base64url");

/**
 * The hub with the history off and the backends `alpha` and `beta` behind it. Each backend's
 * list records what it was asked and answers one page whose older cursor is `<backend>-page-2`.
 */
const setup = () => {
  const asked: Record<Backend, unknown[]> = { alpha: [], beta: [] };
  const backends = BACKENDS.map((name) =>
    serve(
      implement(backendContracts(name).list, (input) => {
        asked[name].push(input);
        return Effect.succeed({
          has_more: true,
          messages: [said(`${name}-m1`)],
          older: `${name}-page-2`,
        });
      })
    )
  );
  const engine = serve(
    implement(listFunctions, () =>
      Effect.succeed({
        functions: BACKENDS.map((name) => ({
          function_id: `messages-${name}::list`,
        })),
      })
    )
  );
  const live = Layer.mergeAll(hub, engine, ...backends).pipe(
    Layer.provide(settings.of(defaults)),
    Layer.provideMerge(testLayer({ name: "messages" })),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))
  );
  type Provided = Layer.Success<typeof live>;
  const run = async <A, E>(effect: Effect.Effect<A, E, Provided>) =>
    await Effect.runPromise(Effect.scoped(effect.pipe(Effect.provide(live))));
  return { asked, run };
};

test("a cursor from alpha:room pages alpha:room through alpha, which gets its own cursor back", async () => {
  const { asked, run } = setup();
  const older = await run(
    Effect.gen(function* paging() {
      const first = yield* call(list, { chat: "alpha:room" });
      assert.ok(first.older !== undefined);
      // The cursor names its backend, in the shape list cursors have always had.
      assert.equal(first.older, keyed({ alpha: "alpha-page-2" }));
      const next = yield* call(list, {
        chat: "alpha:room",
        cursor: first.older,
        direction: "older",
      });
      return next.older;
    })
  );
  assert.deepEqual(asked.alpha, [
    { chat: "room" },
    { chat: "room", cursor: "alpha-page-2", direction: "older" },
  ]);
  assert.deepEqual(asked.beta, []);
  assert.equal(older, keyed({ alpha: "alpha-page-2" }));
});

test("alpha's cursor named with beta:room is refused as BadId, and beta is never asked", async () => {
  const { asked, run } = setup();
  const refused = await run(
    Effect.gen(function* crossing() {
      const first = yield* call(list, { chat: "alpha:room" });
      return yield* Effect.flip(
        call(list, { chat: "beta:room", cursor: first.older ?? "" })
      );
    })
  );
  assert.ok(refused._tag === "BadId");
  assert.equal(refused.reason, "it pages a chat of another backend");
  assert.doesNotMatch(refused.message, /alpha|beta|room/u);
  assert.deepEqual(asked.beta, []);
  assert.equal(asked.alpha.length, 1);
});

test("a backend-keyed cursor from before the history still pages its backend", async () => {
  const { asked, run } = setup();
  const page = await run(
    call(list, {
      chat: "beta:room",
      cursor: keyed({ beta: "kept-from-before" }),
    })
  );
  assert.deepEqual(
    page.messages.map((each) => each.id),
    ["beta-m1"]
  );
  assert.deepEqual(asked.beta, [{ chat: "room", cursor: "kept-from-before" }]);
  assert.deepEqual(asked.alpha, []);
});

test("a cursor holding several backends' pages is no list cursor, and no backend is asked", async () => {
  const { asked, run } = setup();
  const refused = await run(
    Effect.flip(
      call(list, {
        chat: "alpha:room",
        cursor: keyed({ alpha: "a-2", beta: "b-2" }),
      })
    )
  );
  assert.ok(refused._tag === "BadId");
  assert.deepEqual(asked, { alpha: [], beta: [] });
});

test("a cursor with a name that is no backend's beside one that is, is no list cursor either", async () => {
  const { asked, run } = setup();
  const refused = await run(
    Effect.flip(
      call(list, {
        chat: "alpha:room",
        cursor: keyed({ "Not a backend": "x", alpha: "a-2" }),
      })
    )
  );
  assert.ok(refused._tag === "BadId");
  assert.deepEqual(asked, { alpha: [], beta: [] });
});
