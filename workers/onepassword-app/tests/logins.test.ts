// The two functions over a real reading process: who may ask, when the person is asked, what ends a
// sign-in, and that no login reaches a wide event.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, CallFailed, defineFunction, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { callersLayer } from "onepassword/login-provider";
import { beforeAll, test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { findLogins, releaseLogin } from "../src/contracts.ts";
import { Desk, deskOver } from "../src/desk.ts";
import { findLoginsLive, releaseLoginLive } from "../src/logins.ts";
import { settings } from "../src/settings.ts";
import { PASSWORD } from "./support/account.ts";

const SHOP = "https://shop.example.com";
const BROWSER = "conn-browser";
/** A call from the connection with that id, which the engine would write into its payload. */
const from = (connection: string) => ({
  metadata: { __test_connection: connection },
});

interface Options {
  readonly account?: string;
  readonly answerMs?: number;
  readonly reader?: string;
  readonly signInMs?: number;
  readonly stops?: boolean;
  readonly unlockMs?: number;
}

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  { account = "Sam", reader = "reader", stops = false, ...limits }: Options = {}
) => {
  const events: WideEvent[] = [];
  const notices: string[] = [];
  const desk = Layer.effect(
    Desk,
    Effect.acquireRelease(
      Effect.sync(() =>
        deskOver({
          entry: fileURLToPath(
            new URL(`support/${reader}.ts`, import.meta.url)
          ),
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
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId !== "engine::workers::info") {
            return proceed;
          }
          // The engine names a connection for the browser worker of this namespace alone.
          return isDeepStrictEqual(payload, {
            name: "browser",
            namespace: "default",
          })
            ? Effect.succeed({
                worker: { id: BROWSER, namespace: "default", pid: 1 },
              })
            : Effect.fail(
                new CallFailed({ code: "NOT_FOUND", functionId, message: "" })
              );
        },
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
  call(findLogins, { origin, unlock }, from(caller));
const release = (
  parts: readonly ("code" | "password" | "username")[],
  origin = SHOP,
  caller = BROWSER
) => call(releaseLogin, { id: "sam", origin, parts }, from(caller));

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

const PROCESS = "https://process.example.org";
const pidOf = (listed: typeof findLogins.output.Type) =>
  "logins" in listed ? Number(listed.logins[0]?.title) : Number.NaN;

const runs = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Until the process is gone. The test's own limit is what fails it otherwise. */
const goneNow = (pid: number) =>
  Effect.sync(() => runs(pid)).pipe(
    Effect.repeat({ until: (alive) => !alive })
  );

test("a new sign-in ends the process of the one before", async () => {
  const { answer } = await run(
    Effect.gen(function* twoSignIns() {
      const first = pidOf(yield* find(true, PROCESS));
      assert.ok(runs(first));
      const other = yield* find(true);
      yield* goneNow(first);
      return other;
    })
  );
  assert.equal(codeOf(answer), "logins");
});

const parent = { pid: Number.NaN, reading: Number.NaN };
beforeAll(async () => {
  const started = fork(new URL("support/parent.ts", import.meta.url), {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  parent.pid = started.pid ?? Number.NaN;
  started.on("message", (title) => {
    parent.reading = Number(title);
  });
  await once(started, "message");
});

test("the reading process keeps the time limit by itself, for a worker that cannot", async () => {
  await run(
    Effect.gen(function* frozen() {
      yield* goneNow(pidOf(yield* find(true, PROCESS)));
    }),
    { reader: "brief-reader" }
  );
});

test("the reading process ends when the worker is killed, in the middle of a call too", async () => {
  assert.ok(runs(parent.reading));
  process.kill(parent.pid, "SIGKILL");
  await Effect.runPromise(goneNow(parent.reading));
});

const BANK = "https://bank.example.net";
const releaseOf = (
  id: string,
  parts: readonly ("code" | "password" | "username")[]
) => call(releaseLogin, { id, origin: BANK, parts }, from(BROWSER));

test("an answer that comes too late is nobody's, and ends the sign-in", async () => {
  const { answer } = await run(
    Effect.gen(function* tooLate() {
      yield* find(true, BANK);
      const late = yield* releaseOf("bank", ["password"]);
      return { late, next: yield* releaseOf("ann", ["password"]) };
    }),
    { account: "is slow", answerMs: 200 }
  );
  assert.equal(codeOf(answer.late), "SIGN_IN_ENDED");
  assert.equal(codeOf(answer.next), "SIGN_IN_ENDED");
});

test("two questions at once each get their own answer", async () => {
  const { answer } = await run(
    Effect.gen(function* atOnce() {
      yield* find(true, BANK);
      return yield* Effect.all(
        [releaseOf("bank", ["password"]), releaseOf("bank", ["username"])],
        { concurrency: "unbounded" }
      );
    }),
    { account: "is slow" }
  );
  assert.deepEqual(answer, [
    { password: PASSWORD },
    { username: "sam@example.com" },
  ]);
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

test("the browser's id in the payload lets no other caller in", async () => {
  const claiming = defineFunction({
    ...findLogins,
    input: Schema.Struct({
      _caller_worker_id: Schema.String,
      origin: Schema.String,
      unlock: Schema.Boolean,
    }),
  });
  const { answer, notices } = await run(
    call(
      claiming,
      { _caller_worker_id: BROWSER, origin: SHOP, unlock: true },
      from("conn-other")
    )
  );
  assert.equal(codeOf(answer), "LOGINS_FORBIDDEN");
  assert.deepEqual(notices, []);
});

test("nobody is asked for a page that is not protected", async () => {
  const { answer, notices } = await run(find(true, "http://shop.example.com"));
  assert.equal(codeOf(answer), "PAGE_NOT_SAFE");
  assert.deepEqual(notices, []);
});
