// A missing load event does not make a page unusable, but its URL cannot prove sign-in.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { implement, serve, testLayer } from "iii-effect";
import { CallFailed } from "iii-effect/contract";
import { test } from "vitest";

import {
  execute,
  navigate,
  sessionsList,
  start,
  stop,
} from "../src/browser-contracts.ts";
import { stockBrowser } from "../src/browser-stock.ts";
import { Browser } from "../src/browser.ts";
import { paceWith } from "../src/pace.ts";
import { isSignedIn } from "../src/signing.ts";
import { describeStandIn } from "./stand-in/site.ts";

const origin = "https://shop.example.com";
const endpoint = "/account";

test("a usable navigation timeout permits ordinary reads but cannot prove sign-in", async () => {
  let path = "/";
  const worker = serve(
    implement(start, () => Effect.succeed({ session_id: "stand-in" })),
    implement(stop, () => Effect.succeed({ ok: true })),
    implement(navigate, ({ url }) => {
      path = new URL(url).pathname;
      return Effect.succeed({ ok: true, timed_out: path === endpoint, url });
    }),
    implement(execute, () =>
      Effect.succeed({
        ok: true,
        result: { matched: [], origin, path, status: 200 },
      })
    )
  ).pipe(Layer.provideMerge(testLayer({ name: "web-sessions" })));
  const result = await Effect.runPromise(
    Effect.gen(function* check() {
      const tab = yield* (yield* Browser).open({
        ttlMs: 10_000,
        visible: false,
      });
      assert.equal(yield* tab.go(origin + endpoint), origin + endpoint);
      assert.equal((yield* tab.probe({})).path, endpoint);
      const site = {
        ...describeStandIn(origin),
        pages: [endpoint],
        signed_in: { endpoint },
      };
      return yield* isSignedIn(tab, site, "personal", {
        gapMs: 0,
        mostWaitMs: 1000,
      }).pipe(Effect.result);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(stockBrowser, paceWith(0)).pipe(Layer.provide(worker))
      )
    )
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "BrowserFailed");
  assert.equal(path, endpoint);
});

test("a tab is listed by its id alone, and a list that cannot be read is a failure", async () => {
  const session_id = "stand-in";
  let ids: readonly string[] | undefined = ["other", session_id];
  const worker = serve(
    implement(start, () => Effect.succeed({ session_id })),
    implement(stop, () => Effect.succeed({ ok: true })),
    implement(sessionsList, () =>
      ids === undefined
        ? Effect.die("no list")
        : Effect.succeed({ sessions: ids.map((id) => ({ session_id: id })) })
    )
  ).pipe(Layer.provideMerge(testLayer({ name: "web-sessions" })));
  await Effect.runPromise(
    Effect.gen(function* list() {
      const tab = yield* (yield* Browser).open({
        ttlMs: 10_000,
        visible: true,
      });
      assert.equal(yield* tab.listed, true);
      ids = ["other"];
      assert.equal(yield* tab.listed, false);
      ids = undefined;
      assert.equal((yield* Effect.result(tab.listed))._tag, "Failure");
    }).pipe(
      Effect.scoped,
      Effect.provide(stockBrowser.pipe(Layer.provide(worker)))
    )
  );
});

test("a script the browser turned down without a code of its own is a refusal, one that failed is not", async () => {
  type Ends = "code" | "no code" | "ran";
  const answer = (ends: Ends) => {
    if (ends === "ran") {
      return Effect.succeed({ error: "the page moved", ok: false });
    }
    return Effect.die(new Error("not your tab"));
  };
  let ends: Ends = "ran";
  const worker = serve(
    implement(start, () => Effect.succeed({ session_id: "stand-in" })),
    implement(stop, () => Effect.succeed({ ok: true })),
    implement(execute, () => answer(ends))
  ).pipe(
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) =>
          made.functionId === execute.id && ends === "code"
            ? Effect.fail(
                new CallFailed({
                  code: "PAGE_HOLDS_SOMETHING",
                  functionId: execute.id,
                  message: "not now",
                })
              )
            : proceed,
        name: "web-sessions",
      })
    )
  );
  const seen = await Effect.runPromise(
    Effect.gen(function* look() {
      const tab = yield* (yield* Browser).open({
        ttlMs: 10_000,
        visible: true,
      });
      const refusals: (true | undefined)[] = [];
      for (const next of ["ran", "no code", "code"] as const) {
        ends = next;
        refusals.push((yield* Effect.flip(tab.probe({}))).refused);
      }
      return refusals;
    }).pipe(
      Effect.scoped,
      Effect.provide(stockBrowser.pipe(Layer.provide(worker)))
    )
  );
  assert.deepEqual(seen, [undefined, true, undefined]);
});
