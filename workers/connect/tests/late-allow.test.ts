// Whose token goes to the worker a person allowed: only the account's the delivery page showed. The
// account may be removed and another stored under its name at any moment, before the answer, while
// it is handled, or long after: whatever is handed over is never the other one's.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Option, Schema } from "effect";
import { call, CurrentInvocation, implement, serve } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { authGetTokenLive } from "../src/auth-token.ts";
import { configurationGet, configurationList } from "../src/callees.ts";
import type { OAuthService } from "../src/contracts.ts";
import { deliverAllowPageLive, deliverPageLive } from "../src/deliver-page.ts";
import { deliverAll } from "../src/deliver.ts";
import { deliveries } from "../src/delivery-records.ts";
import {
  removeAccountLive,
  renameAccountLive,
  setDefaultAccountLive,
} from "../src/functions.ts";
import { TokenStore } from "../src/token-store.ts";
import { connect, makeWorld, open, PUBLIC_URL } from "./harness.ts";
import type { Intercept } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const ADA = { email: "ada@example.com", id: "u-1" };
const BO = { email: "bo@example.com", id: "u-2" };

const chat: OAuthService = {
  ...provider.service,
  deliver: { secret: "CHAT_TOKEN", worker: "slack" },
  id: "chat",
  name: "Chat",
};
const MAIN = { account: "main", service: "chat" };

const OPERATOR = "him@example.com";
const HEADERS = {
  origin: new URL(PUBLIC_URL).origin,
  "sec-fetch-site": "same-origin",
  "tailscale-user-login": OPERATOR,
};

const noSettings = serve(
  implement(configurationList, () => Effect.succeed({ configurations: [] })),
  implement(configurationGet, ({ id }) => Effect.succeed({ id, value: null }))
);

/** A world whose delivery to slack the operator may allow. */
const worldOf = (intercept?: Intercept) => {
  const world = makeWorld(
    { allow_logins: [OPERATOR], deliver_to: { chat: ["slack"] } },
    intercept
  );
  const { close, run } = open(world);
  onTestFinished(async () => {
    provider.person = ADA;
    await close();
  });
  return { run, secret: () => world.secrets.get("CHAT_TOKEN"), world };
};

const signIn = (person: typeof ADA, account = "main") =>
  Effect.suspend(() => {
    provider.person = person;
    return connect(provider, account, chat);
  }).pipe(
    Effect.map(() => {
      assert.ok(provider.accessToken !== undefined);
      return provider.accessToken;
    })
  );

/** The page's question, as its one-time token. */
const ask = deliverPageLive
  .handler({ headers: HEADERS, query_params: { service: "chat" } })
  .pipe(
    Effect.map(({ body }) => {
      const token = /offer=(?<token>[A-Za-z0-9_-]{32})/u.exec(body)?.groups
        ?.token;
      assert.ok(token !== undefined, body);
      return token;
    })
  );
const answer = (offer: string) =>
  deliverAllowPageLive.handler({ headers: HEADERS, query_params: { offer } });

/** What auth::get_token answers slack. */
const slackGets = authGetTokenLive.handler({ provider: "chat" }).pipe(
  Effect.provideService(CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker: "slack" },
    functionId: "auth::get_token",
    invocationId: "test",
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  }),
  Effect.map((issued) =>
    issued !== null && "access_token" in issued
      ? { token: issued.access_token, username: issued.username }
      : undefined
  )
);

/** The account removed, and another person's stored under its name: that one's token. */
const replaced = removeAccountLive
  .handler(MAIN)
  .pipe(Effect.andThen(signIn(BO)));

/** Asked on a fresh page and allowed at once: the page's status. */
const allow = Effect.gen(function* allowNow() {
  const { status_code: said } = yield* answer(yield* ask);
  return said;
});

/** That account allowed too: its token, and what the page said. */
const allowedToo = Effect.gen(function* nextAllowed() {
  const token = yield* replaced;
  return { said: yield* allow, token };
});

/** What stands before every step: runs it, at once or once something else happened. */
type Gate = <A, E, R>(step: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

/** Every state call is a step. */
const stateThrough =
  (gate: Gate): Intercept =>
  ({ functionId }, proceed) =>
    functionId.startsWith("state::") ? gate(proceed) : proceed;

/** And so is everything `doing` asks of the secret store, before it and once it is done. */
const secretsThrough =
  (gate: Gate) =>
  <A, E, R>(doing: Effect.Effect<A, E, R>) =>
    Effect.gen(function* throughGate() {
      const store = yield* TokenStore;
      return yield* doing.pipe(
        Effect.provideService(TokenStore, {
          ...store,
          read: (name) => gate(store.read(name)),
          remove: (name) =>
            gate(store.remove(name)).pipe(Effect.tap(() => gate(Effect.void))),
          write: (...what) =>
            gate(store.write(...what)).pipe(
              Effect.tap(() => gate(Effect.void))
            ),
        })
      );
    });

/** What runs is held before its step number `step`, until something else was done. */
const heldAt = (step: number) => {
  const reached = Deferred.makeUnsafe<"held">();
  const goOn = Deferred.makeUnsafe<"replaced">();
  let left: number | undefined;
  let held = false;
  const gate: Gate = (each) =>
    Effect.suspend(() => {
      if (left === undefined) {
        return each;
      }
      left -= 1;
      if (left >= 0) {
        return each;
      }
      left = undefined;
      held = true;
      return Deferred.succeed(reached, "held").pipe(
        Effect.andThen(Deferred.await(goOn)),
        Effect.andThen(each)
      );
    });
  const intercept = stateThrough(gate);
  /** `doing`, held at that step, or done before it. */
  const start = <A, E, R>(doing: Effect.Effect<A, E, R>) =>
    Effect.gen(function* startedAndHeld() {
      left = step;
      const fiber = yield* Effect.forkChild(secretsThrough(gate)(doing));
      // Neither, when it waits for something that is held itself: it has no more steps till then.
      yield* Effect.raceFirst(Deferred.await(reached), Fiber.await(fiber)).pipe(
        Effect.timeoutOption("100 millis")
      );
      left = undefined;
      return { fiber, letGo: Deferred.succeed(goOn, "replaced") };
    });
  /** `doing`, with `meanwhile` done at that step: what each gave. */
  const during = <A, E, R, B, F, S>(
    doing: Effect.Effect<A, E, R>,
    meanwhile: Effect.Effect<B, F, S>
  ) =>
    Effect.gen(function* replacedDuring() {
      const { fiber, letGo } = yield* start(doing);
      const other = yield* Effect.forkChild(meanwhile);
      // What is held may hold what the other one waits for: then it goes on first.
      yield* Fiber.await(other).pipe(Effect.timeoutOption("200 millis"));
      yield* letGo;
      const others = yield* Fiber.join(other);
      return {
        first: held ? ("held" as const) : ("done" as const),
        gave: yield* Fiber.join(fiber),
        others,
      };
    });
  return { during, intercept, isHeld: () => held, start };
};

/** Runs `one` for every step there is, until what it holds ends before the step. */
const atEveryStep = async (
  one: (step: number) => Promise<"done" | "held">,
  step = 0
): Promise<number> => {
  assert.ok(step < 100, "it never ends");
  return (await one(step)) === "held" ? await atEveryStep(one, step + 1) : step;
};

test("an account replaced at any step of an Allow is not handed over", async () => {
  const steps = await atEveryStep(async (step) => {
    const { during, intercept } = heldAt(step);
    const { run, secret } = worldOf(intercept);
    const exit = await run(
      Effect.gen(function* allowing() {
        const ada = yield* signIn(ADA);
        const { first, gave, others } = yield* during(
          answer(yield* ask),
          replaced
        );
        const handed = secret();
        assert.ok(handed === undefined || handed === ada, `step ${step}`);
        assert.equal(yield* slackGets, undefined, `step ${step}`);
        yield* deliverAll();
        // Nobody allowed the one there now, and the one allowed is gone.
        assert.equal(secret(), undefined, `step ${step}`);
        assert.notEqual(ada, others);
        assert.ok([200, 400].includes(gave.status_code), gave.body);
        return first;
      }).pipe(Effect.provide(noSettings))
    );
    assert.ok(Exit.isSuccess(exit), `step ${step}: ${String(exit)}`);
    return exit.value;
  });
  assert.ok(steps > 5, String(steps));
});

test.each(["check", "question"] as const)(
  "an account replaced at any step of a %s gives nobody the other one's token",
  async (what) => {
    const steps = await atEveryStep(async (step) => {
      const { during, intercept } = heldAt(step);
      const { run, secret } = worldOf(intercept);
      const exit = await run(
        Effect.gen(function* keeping() {
          yield* signIn(ADA);
          assert.equal((yield* answer(yield* ask)).status_code, 200);
          // Signed in again: a new token to hand over.
          const ada = yield* signIn(ADA);
          const { first, gave, others } = yield* during(
            what === "check"
              ? deliverAll().pipe(Effect.as(undefined))
              : slackGets,
            replaced
          );
          assert.ok(
            gave === undefined ||
              (gave.token === ada && gave.username === ADA.email),
            `step ${step}`
          );
          assert.notEqual(secret(), others, `step ${step}`);
          assert.equal(yield* slackGets, undefined, `step ${step}`);
          yield* deliverAll();
          assert.equal(secret(), undefined, `step ${step}`);
          return first;
        }).pipe(Effect.provide(noSettings))
      );
      assert.ok(Exit.isSuccess(exit), `step ${step}: ${String(exit)}`);
      return exit.value;
    });
    assert.ok(steps > 3, String(steps));
  }
);

test.each(["an Allow", "a check", "a question"] as const)(
  "the next account, allowed while %s for the one before goes on, keeps what it was allowed",
  async (what) => {
    const steps = await atEveryStep(async (step) => {
      const { during, intercept } = heldAt(step);
      const { run, secret } = worldOf(intercept);
      const exit = await run(
        Effect.gen(function* overlapping() {
          yield* signIn(ADA);
          const early = yield* ask;
          if (what !== "an Allow") {
            yield* answer(yield* ask);
            yield* signIn(ADA);
          }
          const doing = Effect.gen(function* theOneBefore() {
            if (what === "an Allow") {
              yield* answer(early);
            } else if (what === "a check") {
              yield* deliverAll();
            } else {
              yield* slackGets;
            }
          });
          const { first, others } = yield* during(doing, allowedToo);
          const at = `step ${step}`;
          yield* deliverAll();
          if (others.said !== 200) {
            // The one before had just been written there: the check took it back.
            assert.equal(secret(), undefined, at);
            assert.equal(yield* allow, 200, at);
          }
          assert.equal(secret(), others.token, at);
          assert.equal((yield* slackGets)?.token, others.token, at);
          // And it goes with its account: nothing is left that nobody has a record of.
          yield* removeAccountLive.handler(MAIN);
          yield* deliverAll();
          assert.equal(secret(), undefined, at);
          return first;
        }).pipe(Effect.provide(noSettings))
      );
      assert.ok(Exit.isSuccess(exit), `step ${step}: ${String(exit)}`);
      return exit.value;
    });
    assert.ok(steps > 3, String(steps));
  }
);

test.each(["an Allow", "a check"] as const)(
  "%s that is cut off at any step leaves no secret behind once the account goes",
  async (what) => {
    const steps = await atEveryStep(async (step) => {
      const { intercept, isHeld, start } = heldAt(step);
      const { run, secret } = worldOf(intercept);
      const exit = await run(
        Effect.gen(function* cutOff() {
          yield* signIn(ADA);
          const early = yield* ask;
          if (what === "a check") {
            yield* answer(yield* ask);
            yield* signIn(ADA);
          }
          const { fiber, letGo } = yield* start(
            what === "a check"
              ? deliverAll()
              : answer(early).pipe(Effect.asVoid)
          );
          fiber.interruptUnsafe();
          // It ends here, unless it is in the middle of what it finishes.
          yield* Fiber.await(fiber).pipe(Effect.timeoutOption("50 millis"));
          yield* letGo;
          yield* Fiber.await(fiber);
          yield* removeAccountLive.handler(MAIN);
          assert.equal(secret(), undefined, `step ${step}`);
          assert.deepEqual(yield* deliveries.list, [], `step ${step}`);
          return isHeld() ? ("held" as const) : ("done" as const);
        }).pipe(Effect.provide(noSettings))
      );
      assert.ok(Exit.isSuccess(exit), `step ${step}: ${String(exit)}`);
      return exit.value;
    });
    assert.ok(steps > 3, String(steps));
  }
);

/** `doing`, held once it has written a secret and before it does anything more. */
const heldOnceWritten = <A, E, R>(doing: Effect.Effect<A, E, R>) =>
  Effect.gen(function* writtenAndHeld() {
    const written = yield* Deferred.make<"written">();
    const goOn = yield* Deferred.make<"on">();
    const store = yield* TokenStore;
    const fiber = yield* Effect.forkChild(
      doing.pipe(
        Effect.provideService(TokenStore, {
          ...store,
          write: (...what) =>
            store.write(...what).pipe(
              Effect.tap(() => Deferred.succeed(written, "written")),
              Effect.tap(() => Deferred.await(goOn))
            ),
        })
      )
    );
    yield* Deferred.await(written);
    return { fiber, letGo: Deferred.succeed(goOn, "on") };
  });

test.each(["an Allow", "a check"] as const)(
  "a removal at any of its steps while %s has just written the secret leaves nothing behind",
  async (what) => {
    const steps = await atEveryStep(async (step) => {
      const { intercept, isHeld, start } = heldAt(step);
      const { run, secret } = worldOf(intercept);
      const exit = await run(
        Effect.gen(function* crossing() {
          yield* signIn(ADA);
          const early = yield* ask;
          if (what === "a check") {
            yield* answer(yield* ask);
            yield* signIn(ADA);
          }
          const writing = yield* heldOnceWritten(
            what === "a check"
              ? deliverAll()
              : answer(early).pipe(Effect.asVoid)
          );
          const removing = yield* start(removeAccountLive.handler(MAIN));
          yield* writing.letGo;
          yield* Fiber.join(writing.fiber);
          yield* removing.letGo;
          yield* Fiber.join(removing.fiber);
          assert.equal(secret(), undefined, `step ${step}`);
          assert.deepEqual(yield* deliveries.list, [], `step ${step}`);
          return isHeld() ? ("held" as const) : ("done" as const);
        }).pipe(Effect.provide(noSettings))
      );
      assert.ok(Exit.isSuccess(exit), `step ${step}: ${String(exit)}`);
      return exit.value;
    });
    assert.ok(steps > 20, String(steps));
  }
);

test("a check held up at any step never puts an older token back over a newer one", async () => {
  const steps = await atEveryStep(async (step) => {
    const { during, intercept } = heldAt(step);
    const { run, secret } = worldOf(intercept);
    const exit = await run(
      Effect.gen(function* overtaken() {
        yield* signIn(ADA);
        yield* answer(yield* ask);
        yield* signIn(ADA);
        const { first, others: newest } = yield* during(
          deliverAll(),
          Effect.tap(signIn(ADA), () => deliverAll())
        );
        assert.equal(secret(), newest, `step ${step}`);
        return first;
      }).pipe(Effect.provide(noSettings))
    );
    assert.ok(Exit.isSuccess(exit), `step ${step}: ${String(exit)}`);
    return exit.value;
  });
  assert.ok(steps > 3, String(steps));
});

test("a worker gets its token while the secret store keeps a check waiting", async () => {
  const { run } = worldOf();
  const exit = await run(
    Effect.gen(function* waiting() {
      const ada = yield* signIn(ADA);
      yield* answer(yield* ask);
      const asked = yield* Deferred.make<"asked">();
      const answers = yield* Deferred.make<"answers">();
      const store = yield* TokenStore;
      const check = yield* Effect.forkChild(
        deliverAll().pipe(
          Effect.provideService(TokenStore, {
            ...store,
            read: (name) =>
              name === "CHAT_TOKEN"
                ? Deferred.succeed(asked, "asked").pipe(
                    Effect.andThen(Deferred.await(answers)),
                    Effect.andThen(store.read(name))
                  )
                : store.read(name),
          })
        )
      );
      yield* Deferred.await(asked);
      const got = yield* slackGets.pipe(Effect.timeoutOption("2 seconds"));
      yield* Deferred.succeed(answers, "answers");
      yield* Fiber.join(check);
      assert.equal(Option.getOrUndefined(got)?.token, ada);
    }).pipe(Effect.provide(noSettings))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a delivery whose secret could not be deleted with its account never becomes the next one's", async () => {
  const { run, secret, world } = worldOf();
  const exit = await run(
    Effect.gen(function* leftOver() {
      const ada = yield* signIn(ADA);
      yield* answer(yield* ask);
      const late = yield* ask;
      world.refuseRemoves.add("CHAT_TOKEN");
      yield* removeAccountLive.handler(MAIN);
      assert.equal(secret(), ada);
      // Nobody is there: a question still open hands over nothing, and says so.
      assert.equal((yield* answer(late)).status_code, 400);
      const others = yield* signIn(BO);
      assert.equal(yield* slackGets, undefined);
      yield* deliverAll();
      assert.equal(secret(), ada);
      // Allowed for the one there now, it is that one's at once.
      assert.equal(yield* allow, 200);
      assert.equal(secret(), others);
      assert.equal((yield* slackGets)?.username, BO.email);
      world.refuseRemoves.clear();
      yield* deliverAll();
      assert.equal(secret(), others);
      yield* removeAccountLive.handler(MAIN);
      assert.equal(secret(), undefined);
    }).pipe(Effect.provide(noSettings))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("the next account, allowed while a check takes back what the one before left, keeps what it was allowed", async () => {
  const steps = await atEveryStep(async (step) => {
    const { during, intercept } = heldAt(step);
    const { run, secret, world } = worldOf(intercept);
    const exit = await run(
      Effect.gen(function* takingBack() {
        yield* signIn(ADA);
        yield* answer(yield* ask);
        world.refuseRemoves.add("CHAT_TOKEN");
        const others = yield* replaced;
        world.refuseRemoves.clear();
        const { first, others: said } = yield* during(deliverAll(), allow);
        assert.equal(said, 200, `step ${step}`);
        yield* deliverAll();
        if (secret() === undefined) {
          // The check had read the old one there and deleted it as the new one was written.
          assert.equal(yield* allow, 200, `step ${step}`);
        }
        assert.equal(secret(), others, `step ${step}`);
        assert.equal((yield* slackGets)?.token, others, `step ${step}`);
        yield* removeAccountLive.handler(MAIN);
        assert.equal(secret(), undefined, `step ${step}`);
        return first;
      }).pipe(Effect.provide(noSettings))
    );
    assert.ok(Exit.isSuccess(exit), `step ${step}: ${String(exit)}`);
    return exit.value;
  });
  assert.ok(steps > 3, String(steps));
});

test("a delivery allowed before connect kept whose account it was is held to the one there at the next check", async () => {
  const { run, secret, world } = worldOf();
  const exit = await run(
    Effect.gen(function* unbound() {
      const ada = yield* signIn(ADA);
      yield* answer(yield* ask);
      const [stored] = yield* deliveries.list;
      assert.ok(stored !== undefined);
      const { account_id: shown, ...older } = stored;
      yield* deliveries.set(stored.key, older);
      yield* deliverAll();
      assert.equal(secret(), ada);
      const [bound] = yield* deliveries.list;
      assert.ok(shown !== undefined);
      assert.equal(bound?.account_id, shown);
      world.refuseRemoves.add("CHAT_TOKEN");
      yield* replaced;
      world.refuseRemoves.clear();
      yield* deliverAll();
      assert.equal(secret(), undefined);
    }).pipe(Effect.provide(noSettings))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("an answer that comes late says what to do where it hands over nothing, and goes on where the account is the same", async () => {
  const { run, secret } = worldOf();
  const exit = await run(
    Effect.gen(function* late() {
      const ada = yield* signIn(ADA);
      // Renamed since: the same account.
      const renamed = yield* ask;
      yield* renameAccountLive.handler({ ...MAIN, to: "office" });
      assert.equal((yield* answer(renamed)).status_code, 200);
      assert.equal(secret(), ada);
      // Pressed twice, and one of two questions open at once.
      const [one, two] = [yield* ask, yield* ask];
      assert.equal((yield* answer(one)).status_code, 200);
      assert.equal((yield* answer(one)).status_code, 400);
      // Another account is the default since: the page showed this one.
      const showedMain = yield* ask;
      yield* signIn(BO, "work");
      yield* setDefaultAccountLive.handler({ ...MAIN, account: "work" });
      const other = yield* answer(showedMain);
      assert.equal(other.status_code, 400);
      assert.match(other.body, /Open the delivery link again/u);
      yield* removeAccountLive.handler({ ...MAIN, account: "work" });
      // Replaced since, with the second question still open.
      yield* replaced;
      const gone = yield* answer(two);
      assert.equal(gone.status_code, 400);
      assert.match(gone.body, /Nothing was handed over/u);
      assert.match(gone.body, /Open the delivery link again/u);
      assert.equal(secret(), undefined);
    }).pipe(Effect.provide(noSettings))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a delivery without an account's id whose secret stayed never becomes the next account's", async () => {
  const { run, secret, world } = worldOf();
  const exit = await run(
    Effect.gen(function* neverBound() {
      const ada = yield* signIn(ADA);
      yield* answer(yield* ask);
      const [stored] = yield* deliveries.list;
      assert.ok(stored !== undefined);
      const { account_id: _shown, ...older } = stored;
      // Allowed long before the next account was connected.
      yield* deliveries.set(stored.key, {
        ...older,
        confirmed_at: "2026-12-01T00:00:00.000Z",
      });
      world.changeAccount("chat", "main", (record) => ({
        ...record,
        connected_at: "2026-11-01T00:00:00.000Z",
      }));
      assert.equal((yield* slackGets)?.token, ada);
      world.refuseRemoves.add("CHAT_TOKEN");
      yield* replaced;
      world.refuseRemoves.clear();
      assert.equal(yield* slackGets, undefined);
      yield* deliverAll();
      assert.equal(secret(), undefined);
    }).pipe(Effect.provide(noSettings))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

const StoredOffer = Schema.Record(Schema.String, Schema.Json);

test("a question from before an update is asked again", async () => {
  const { run, secret } = worldOf();
  const exit = await run(
    Effect.gen(function* older() {
      yield* signIn(ADA);
      const offer = yield* ask;
      const at = { key: offer, scope: "connect.delivery-offers" };
      const { account_id: _shown, ...value } = Schema.decodeUnknownSync(
        StoredOffer
      )(yield* call(stateGet, at));
      yield* call(stateSet, { ...at, value });
      const old = yield* answer(offer);
      assert.equal(old.status_code, 400);
      assert.match(old.body, /Open the delivery link again/u);
      assert.equal(secret(), undefined);
      assert.equal((yield* answer(yield* ask)).status_code, 200);
    }).pipe(Effect.provide(noSettings))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});
