// When a key ends is one more question after a check, never a check itself: whatever its service
// answers it with says nothing against the account, the check's own result is written and shown
// first, and an account removed meanwhile is never written again.
import assert from "node:assert/strict";

import { Effect, Fiber, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { accountsOf, findAccount, storedAccount } from "../src/accounts.ts";
import { checkNow, retryChecks } from "../src/check.ts";
import { checksFinished } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { removeAccountLive } from "../src/functions.ts";
import { paste, row, search, stage } from "./proof-stage.ts";
import type { Reply } from "./proof-stage.ts";

const WHO = "/v1/me";
const END = "/v1/key";
const DAY = "2099-05-01";
const forge: Service = {
  api: { base_url: "https://search.example.com" },
  auth: {
    ends: { field: "expires_at", path: END },
    in: "header",
    name: "x-api-key",
    type: "api_key",
  },
  id: "forge",
  identity: { id: "id", name: "login", path: WHO },
  name: "Forge",
};
const PERSON: Reply = { body: { id: 7, login: "ada" } };

/** An account of a key that ends one day, checked anew ten minutes later. */
const linked = () => {
  const told = { times: 0 };
  const made = stage(({ functionId }, proceed) => {
    if (functionId !== checksFinished.id) {
      return proceed;
    }
    told.times += 1;
    return Effect.succeed({});
  });
  const { answers, asked } = made;
  answers.checks = PERSON;
  answers.reply = { body: { expires_at: DAY } };
  const link = Effect.gen(function* links() {
    yield* paste(forge);
    const { account } = yield* row;
    yield* TestClock.adjust("10 minutes");
    asked.length = 0;
    told.times = 0;
    return yield* findAccount(forge.id, account);
  });
  return { ...made, link, told };
};

const answerOf = ({ body = {}, status = 200, thrown }: Reply) => {
  if (thrown !== undefined) {
    throw new TypeError("fetch failed", {
      cause:
        thrown === "offline"
          ? Object.assign(new Error("no route"), { code: "ENETUNREACH" })
          : undefined,
    });
  }
  return Response.json(body, { status });
};

const CHECKED = new Date(10 * 60_000).toISOString();

test.each<[string, Reply]>([
  ["401", { status: 401 }],
  ["401 that names the key", { body: { error: "invalid_token" }, status: 401 }],
  ["402", { status: 402 }],
  ["403", { status: 403 }],
  ["404", { status: 404 }],
  ["429", { status: 429 }],
  ["500", { status: 500 }],
  ["200 without the day", { body: {} }],
  ["no answer", { thrown: "silent" }],
  ["no network here", { thrown: "offline" }],
])(
  "asked when the key ends, a service that answers %s says nothing of the account",
  async (_name, reply) => {
    const { asked, link, run } = linked();
    await run(
      Effect.gen(function* asksTheEnd() {
        const before = yield* link;
        // Asked who it is once more, the service would refuse the key: nobody may ask because of this.
        const askedOnce = Effect.provideService(
          FetchHttpClient.Fetch,
          async (input) => {
            await Promise.resolve();
            const { pathname } = new URL(new Request(input).url);
            asked.push(pathname);
            const isFirst = asked.length === 1;
            return isFirst
              ? answerOf(PERSON)
              : answerOf(pathname === END ? reply : { status: 401 });
          }
        );
        for (const _look of [1, 2]) {
          asked.length = 0;
          yield* checkNow(before).pipe(askedOnce);
          assert.deepEqual(asked, [WHO, END]);
        }
        const after = yield* findAccount(forge.id, before.account);
        assert.deepEqual(after, {
          ...before,
          checked_at: CHECKED,
          proved_at: CHECKED,
          used_at: { [forge.id]: CHECKED },
        });
        assert.equal((yield* row).proof, "proved");
      })
    );
  }
);

test("a check that did not go through asks for no end, so an account shown as an error doesn't either", async () => {
  const { answers, asked, link, run } = linked();
  await run(
    Effect.gen(function* refused() {
      const record = yield* link;
      answers.checks = { status: 403 };
      yield* checkNow(record);
      yield* TestClock.adjust("5 minutes");
      yield* checkNow(record);
      assert.equal((yield* row).proof, "refused");
      yield* TestClock.adjust("1 hour");
      yield* retryChecks("timer");
      assert.ok(!asked.includes(END), asked.join(" "));
    })
  );
});

/** It answers at once. */
const NOTHING = async () => await Promise.resolve(null);

/** Answers as `who` and `end` say, each when it is asked. */
const served = (who: () => Promise<null>, end: () => Promise<null>) =>
  Effect.provideService(FetchHttpClient.Fetch, async (input) => {
    const { url } = new Request(input);
    const isEnd = url.endsWith(END);
    await (isEnd ? end() : who());
    const answer = Response.json(isEnd ? { expires_at: DAY } : PERSON.body);
    Object.defineProperty(answer, "url", { value: url });
    return answer;
  });

test("a check is written and shown before its service is asked when the key ends, and one that hangs there is over three seconds later", async () => {
  const { link, run, told, world } = linked();
  await run(
    Effect.gen(function* inOrder() {
      const record = yield* link;
      const seen: unknown[] = [];
      const hangs = Promise.withResolvers<null>();
      const checking = yield* checkNow(record).pipe(
        served(NOTHING, async () => {
          world.changeAccount(forge.id, record.account, (stored) => {
            seen.push([stored.proved_at, told.times]);
            return stored;
          });
          return await hangs.promise;
        }),
        Effect.forkChild
      );
      yield* TestClock.adjust("2 seconds");
      assert.equal(checking.pollUnsafe(), undefined);
      assert.equal((yield* row).proved_at, CHECKED);
      yield* TestClock.adjust("1 second");
      assert.deepEqual(yield* Fiber.join(checking), Option.some("connected"));
      hangs.resolve(null);
      assert.deepEqual(seen, [[CHECKED, 1]], "written, and an open page told");
    })
  );
});

test.each(["its check", "the question when it ends"] as const)(
  "an account removed during %s is not written again, and nothing asks for it any more",
  async (during) => {
    const { asked, link, run, world } = linked();
    await run(
      Effect.gen(function* removed() {
        const record = yield* link;
        const reached = Promise.withResolvers<null>();
        const goesOn = Promise.withResolvers<null>();
        const waits = async () => {
          reached.resolve(null);
          return await goesOn.promise;
        };
        const checking = yield* checkNow(record).pipe(
          during === "its check"
            ? served(waits, NOTHING)
            : served(NOTHING, waits),
          Effect.forkChild
        );
        yield* Effect.promise(async () => {
          await reached.promise;
        });
        const news = world.events.length;
        yield* removeAccountLive.handler({
          account: record.account,
          service: forge.id,
        });
        // Its page hears of it, once: that it was removed.
        assert.equal(world.events.length, news + 1);
        goesOn.resolve(null);
        yield* Fiber.join(checking);
        assert.ok(Option.isNone(yield* storedAccount(record)));
        assert.deepEqual(yield* accountsOf(), []);
        assert.equal(world.events.length, news + 1);
        asked.length = 0;
        for (const wake of ["start", "timer"] as const) {
          yield* TestClock.adjust("1 day");
          yield* retryChecks(wake);
        }
        assert.deepEqual(asked, []);
        // The key went with it.
        assert.deepEqual(
          [...world.secrets.values()].filter(
            (value) => value === "made-up-key"
          ),
          []
        );
      })
    );
  }
);

test("a key made anew under the same name hears nothing of when the one before ended", async () => {
  const { link, run, world } = linked();
  await run(
    Effect.gen(function* madeAgain() {
      const record = yield* link;
      yield* checkNow(record).pipe(
        served(NOTHING, async () => {
          world.changeAccount(forge.id, record.account, (stored) => {
            const { key_ends_at: _end, ...rest } = stored;
            return { ...rest, account_id: "another-account" };
          });
          return await Promise.resolve(null);
        })
      );
      const after = yield* findAccount(forge.id, record.account);
      assert.equal(after.account_id, "another-account");
      assert.equal(after.key_ends_at, undefined);
    })
  );
});

test("a service whose key has no known end is asked for none", async () => {
  const { asked, run } = stage();
  await run(
    Effect.gen(function* noEnd() {
      yield* paste(search);
      assert.ok(!asked.includes(END));
    })
  );
});
