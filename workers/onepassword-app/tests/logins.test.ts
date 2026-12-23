// The two functions over a real reading process: who may ask, when the person is asked, what ends a
// sign-in, and that no login reaches a wide event.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { callersLayer } from "onepassword/login-provider";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { findLogins, releaseLogin } from "../src/contracts.ts";
import { Desk, deskOver } from "../src/desk.ts";
import { findLoginsLive, releaseLoginLive } from "../src/logins.ts";
import { settings } from "../src/settings.ts";
import { PASSWORD } from "./support/account.ts";

const SHOP = "https://shop.example.com";
const BROWSER = "conn-browser";

interface Options {
  readonly account?: string;
  readonly signInMs?: number;
  readonly stops?: boolean;
  readonly unlockMs?: number;
}

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  { account = "Sam", stops = false, ...limits }: Options = {}
) => {
  const events: WideEvent[] = [];
  const notices: string[] = [];
  const desk = Layer.effect(
    Desk,
    Effect.acquireRelease(
      Effect.sync(() =>
        deskOver({
          entry: fileURLToPath(new URL("support/reader.ts", import.meta.url)),
          notice: (site, onStop) => {
            notices.push(site);
            if (stops) {
              onStop();
            }
            return {
              close: () => {
                notices.push("closed");
              },
            };
          },
          ...limits,
        })
      ),
      ({ end }) => Effect.sync(end)
    )
  );
  const worker = serve(findLoginsLive, releaseLoginLive).pipe(
    Layer.provide(Layer.mergeAll(settings.of({ account }), callersLayer, desk)),
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId }, proceed) =>
          functionId === "engine::workers::list"
            ? Effect.succeed({
                workers: [
                  { id: BROWSER, name: "browser", namespace: "default" },
                  { id: "conn-other", name: "harness", namespace: "default" },
                ],
              })
            : proceed,
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const answer = await Effect.runPromise(effect.pipe(Effect.provide(worker)));
  return { answer, line: JSON.stringify(events), notices };
};

const find = (unlock: boolean, origin = SHOP, caller = BROWSER) =>
  call(findLogins, { _caller_worker_id: caller, origin, unlock });
const release = (
  parts: readonly ("code" | "password" | "username")[],
  origin = SHOP,
  caller = BROWSER
) =>
  call(releaseLogin, { _caller_worker_id: caller, id: "sam", origin, parts });

const codeOf = (
  answer: typeof findLogins.output.Type | typeof releaseLogin.output.Type
) => ("error" in answer ? answer.error.code : Object.keys(answer).join(","));

test("the person is asked only once they want to see their logins, told which site it is for, and once", async () => {
  const { answer, line, notices } = await run(
    Effect.gen(function* signIn() {
      const before = yield* find(false);
      const listed = yield* find(true);
      const again = yield* find(false);
      const first = yield* release(["username"]);
      const second = yield* release(["password"], "https://id.example.com");
      const third = yield* release(["code"]);
      const after = yield* find(false);
      return { after, again, before, first, listed, second, third };
    })
  );
  assert.equal(codeOf(answer.before), "locked");
  assert.match(JSON.stringify(answer.listed), /"title":"Shop"/u);
  assert.deepEqual(answer.again, answer.listed);
  assert.deepEqual(answer.first, { username: "sam@example.com" });
  assert.deepEqual(answer.second, { password: PASSWORD });
  assert.equal(codeOf(answer.third), "code");
  // All of it was handed over: 1Password is closed again.
  assert.equal(codeOf(answer.after), "locked");
  assert.deepEqual(notices, ["shop.example.com", "closed"]);
  for (const text of [PASSWORD, "example.com", "Shop"]) {
    assert.equal(line.includes(text), false, text);
  }
});

test("another page's sign-in ends the one before", async () => {
  const { answer } = await run(
    Effect.gen(function* twoPages() {
      yield* find(true);
      const other = yield* find(true, "https://bank.example.net");
      return { other, shop: yield* release(["password"]) };
    })
  );
  assert.match(JSON.stringify(answer.other), /"title":"Bank"/u);
  assert.equal(codeOf(answer.shop), "LOGIN_NOT_FOR_PAGE");
});

test.each([
  [{ account: "declines" }, "NOT_UNLOCKED"],
  [{ account: "is away", unlockMs: 300 }, "NOT_UNLOCKED"],
  [{ account: "is away", stops: true }, "NOT_UNLOCKED"],
  [{ account: " " }, "ACCOUNT_NOT_SET"],
] as const)("%o: %s, and nothing stays open", async (options, code) => {
  const { answer } = await run(
    Effect.gen(function* refused() {
      const listed = yield* find(true);
      return { listed, released: yield* release(["password"]) };
    }),
    options
  );
  assert.equal(codeOf(answer.listed), code);
  assert.equal(codeOf(answer.released), "SIGN_IN_ENDED");
});

test("a sign-in left open is closed when its time is up", async () => {
  const { answer } = await run(
    Effect.gen(function* tooLong() {
      const listed = yield* find(true);
      const ended = yield* find(false).pipe(
        Effect.repeat({ until: (reply) => "locked" in reply })
      );
      return { ended, listed, released: yield* release(["password"]) };
    }),
    { signInMs: 200 }
  );
  assert.equal(codeOf(answer.listed), "logins");
  assert.equal(codeOf(answer.released), "SIGN_IN_ENDED");
});

test.each(["conn-other", "conn-nobody"])(
  "%s is not the browser worker: refused, and nobody is asked for anything",
  async (caller) => {
    const { answer, notices } = await run(
      Effect.all([
        find(true, SHOP, caller),
        release(["password"], SHOP, caller),
      ])
    );
    assert.deepEqual(answer.map(codeOf), [
      "LOGINS_FORBIDDEN",
      "LOGINS_FORBIDDEN",
    ]);
    assert.deepEqual(notices, []);
  }
);

test("nobody is asked for a page that is not protected", async () => {
  const { answer, notices } = await run(find(true, "http://shop.example.com"));
  assert.equal(codeOf(answer), "PAGE_NOT_SAFE");
  assert.deepEqual(notices, []);
});
