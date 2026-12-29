// A key that is replaced while a value given for one person waits: the new one can be another customer's,
// whose user of the same id is somebody else, whoever the service says it belongs to. However the account
// gets it, nothing given under the key before goes out with it.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Layer, Struct } from "effect";
import { implement, serve } from "iii-effect";
import { stateSwap } from "iii-effect/state";
import { test } from "vitest";

import { storedAccount } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { recoverKeys } from "../src/check.ts";
import { inputChanged } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { listAccountsLive, requestLive } from "../src/functions.ts";
import { askInputLive } from "../src/input-ask.ts";
import { setInputLive } from "../src/input-functions.ts";
import { aheadSecret, inputSecret } from "../src/input-names.ts";
import { inputFor } from "../src/inputs-ahead.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { destinationsOf } from "../src/key-bindings.ts";
import { linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { linkPageLive } from "../src/routes.ts";
import { registerServiceLive } from "../src/services.ts";
import { inScope, makeWorld, POSTED } from "./harness.ts";
import {
  as,
  BO,
  FOR_BO,
  posted,
  provider,
  saidNo,
  tasks,
} from "./inputs-ahead-world.ts";

const { identity, ...rest } = tasks;
assert.ok(identity !== undefined);
/** The stand-in service with a key in place of a sign-in; it cannot say whose one is. */
const unnamed: Service = {
  ...rest,
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: {
    key_from: { how: "Open Keys.", url: "https://tasks.example.com/keys" },
  },
};
/** The same where the service says whose a key is. */
const named: Service = { ...unnamed, identity };
/** The same with a client of its own, for whose tokens connect asks. */
const client: Service = {
  ...named,
  auth: {
    token_endpoint: `${provider.service.api.base_url}/token`,
    type: "client_credentials",
  },
};
const ONE = "key-of-tenant-one";
const TWO = "key-of-tenant-two";
const CLIENT = "client-1";
const FIRST = "TASKS_KEY_ONE";
const SECOND = "TASKS_KEY_TWO";
const at = { account: "main", service: "tasks" };
const KEPT = aheadSecret("tasks", "main", "password");
const CERTIFICATE = inputSecret("tasks", "main", "certificate");

type World = ReturnType<typeof makeWorld>;

const ask = askInputLive
  .handler({ ...at, for: BO, input: "password" })
  .pipe(as("tasks"));
const give = setInputLive.handler({
  ...at,
  for_id: BO.id,
  input: "password",
  text: FOR_BO,
});
const send = requestLive.handler({
  ...at,
  body: { password: inputFor("password", BO.id) },
  method: "POST",
  params: { user: BO.id },
  path: "/api/users/{user}",
});
const stored: Effect.Effect<
  AccountRecord,
  unknown,
  Effect.Services<ReturnType<typeof storedAccount>>
> = Effect.flatMap(storedAccount(at), Effect.fromOption);

/** What another does right before the next write of an account. */
interface Elsewhere {
  now: Effect.Effect<void> | undefined;
}

/** An account with the first customer's key, and the second's beside it in the store. */
const world = (service: Service = unnamed) => {
  const onWrite: Elsewhere = { now: undefined };
  // One person holds a key for each customer.
  const ada = { email: "ada@example.com", id: "u-1" };
  provider.keys.set(ONE, ada);
  provider.keys.set(TWO, ada);
  const told: string[] = [];
  const made = makeWorld(
    { caller: { worker: "connect" } },
    ({ functionId, payload }, proceed) =>
      Effect.suspend(() => {
        const { now } = onWrite;
        if (
          now === undefined ||
          functionId !== stateSwap.id ||
          !inScope("connect.accounts")(payload)
        ) {
          return proceed;
        }
        onWrite.now = undefined;
        return Effect.andThen(now, proceed);
      })
  );
  const layer = serve(
    // What connect tells an open page of an input.
    implement(inputChanged, ({ input, status }) =>
      Effect.sync(() => {
        told.push(`${input} ${status}`);
        return {};
      })
    )
  ).pipe(Layer.provideMerge(made.layer));
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof layer>>
  ) => {
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* ready() {
        yield* registerServiceLive.handler(service).pipe(as("tasks"));
        for (const [name, key] of [
          [FIRST, ONE],
          [SECOND, TWO],
        ] as const) {
          made.secrets.set(name, key);
          yield* bindKey(name, "tasks", undefined, destinationsOf(service));
        }
        yield* linkKeyLive.handler({
          ...at,
          secret: `secret://${FIRST}`,
          ...(service.auth.type === "client_credentials" && { user: CLIENT }),
        });
        return yield* effect;
      }).pipe(Effect.provide(layer))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  return { made, onWrite, run, told };
};

/** Every way an account gets another key, and whether connect sees it happen. */
const WAYS = {
  "changed in the store while the account waits for its person": {
    isSeen: true,
    replace: (made: World) =>
      Effect.suspend(() => {
        made.changeAccount("tasks", "main", (record) => ({
          ...record,
          status: "needs_sign_in",
        }));
        made.secrets.set(FIRST, TWO);
        return recoverKeys(FIRST);
      }),
  },
  "changed in the store while the account works": {
    isSeen: false,
    replace: (made: World) =>
      Effect.sync(() => {
        made.secrets.set(FIRST, TWO);
      }),
  },
  "linked by its reference": {
    isSeen: true,
    replace: () => linkKeyLive.handler({ ...at, secret: `secret://${SECOND}` }),
  },
  "linked on the link page": {
    isSeen: true,
    replace: () =>
      Effect.map(
        linkPageLive.handler({
          ...POSTED,
          query_params: { ...at, secret: `secret://${SECOND}` },
        }),
        ({ status_code }) => {
          assert.equal(status_code, 200);
        }
      ),
  },
  pasted: {
    isSeen: true,
    replace: () => linkNewKeyLive.handler({ ...at, key: TWO }),
  },
};

for (const [way, { isSeen, replace }] of Object.entries(WAYS)) {
  test.each([
    ["nobody can say whose it is", unnamed],
    ["the service says it is the same person's", named],
  ] as const)(
    `a key ${way} takes nothing given for one person along, though %s`,
    async (_, service) => {
      const { made, run, told } = world(service);
      const seen = await run(
        Effect.gen(function* replaced() {
          yield* ask;
          yield* give;
          yield* setInputLive.handler({
            ...at,
            input: "certificate",
            text: "the-certificate-01234",
          });
          assert.ok(made.secrets.has(KEPT));
          yield* replace(made);
          const { inputs_ahead: left } = yield* stored;
          const before = provider.apiCalls.length;
          const sent = yield* Effect.exit(send);
          return {
            left,
            posted: posted(before),
            record: yield* stored,
            sent,
          };
        })
      );
      assert.equal(seen.left === undefined, isSeen);
      assert.match(saidNo(seen.sent), /ask for it first/u);
      assert.deepEqual(seen.posted, []);
      assert.equal(made.secrets.has(KEPT), false);
      assert.deepEqual(made.records("connect.inputs-kept"), []);
      assert.equal(seen.record.status, "connected");
      assert.equal(seen.record.inputs_ahead, undefined);
      assert.equal(told.at(-1), "password not_given");
      // What is given for nobody in particular stays the account's, as it always did.
      assert.equal(made.secrets.has(CERTIFICATE), true);
      assert.deepEqual(seen.record.inputs, ["tasks:certificate"]);
    }
  );
}

test("under the key it was asked for it goes out, and no list shows that key's mark", async () => {
  const { run } = world();
  const seen = await run(
    Effect.gen(function* sends() {
      yield* ask;
      yield* give;
      const { accounts } = yield* listAccountsLive.handler({
        service: "tasks",
      });
      const before = provider.apiCalls.length;
      yield* send;
      return { posted: posted(before), row: accounts[0]?.inputs_ahead?.[0] };
    })
  );
  assert.deepEqual(seen.posted, [`POST /api/users/${BO.id}`]);
  assert.equal(seen.row?.for?.id, BO.id);
  assert.ok(!("key" in seen.row));
});

test("a store that does not delete it then is tried again, and the account has it no more", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* silent() {
      yield* ask;
      yield* give;
      made.refuseRemoves.add(KEPT);
      yield* linkNewKeyLive.handler({ ...at, key: TWO });
      const before = provider.apiCalls.length;
      yield* Effect.exit(send);
      return { posted: posted(before), record: yield* stored };
    })
  );
  assert.deepEqual(seen.posted, []);
  assert.equal(made.secrets.has(KEPT), true);
  assert.equal(made.records("connect.inputs-kept").length, 1);
  assert.equal(seen.record.inputs_ahead, undefined);
});

test("what was asked for under one key is not given under another, and is asked for anew", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* changed() {
      yield* ask;
      made.secrets.set(FIRST, TWO);
      const gave = yield* Effect.exit(give);
      const { inputs_ahead: left } = yield* stored;
      const again = yield* ask;
      yield* give;
      made.secrets.set(FIRST, ONE);
      // Given under the key before: a request could not carry it, so it is asked for.
      return { again, gave, left, once: yield* ask };
    })
  );
  assert.match(saidNo(seen.gave), /it is not asked for any more/u);
  assert.equal(seen.left, undefined);
  assert.equal(seen.again.status, "asked");
  assert.equal(seen.once.status, "asked");
  assert.equal(made.secrets.has(KEPT), false);
});

/** The certificate, which is for nobody in particular. */
const askForCertificate = askInputLive
  .handler({ ...at, input: "certificate" })
  .pipe(as("tasks"));

test("asking for what is for nobody takes nothing that waits for one person", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* both() {
      yield* ask;
      yield* give;
      const asked = yield* askForCertificate;
      const kept = made.secrets.has(KEPT);
      const before = provider.apiCalls.length;
      yield* send;
      return { asked, kept, posted: posted(before) };
    })
  );
  assert.equal(seen.asked.status, "asked");
  assert.equal(seen.kept, true);
  assert.deepEqual(seen.posted, [`POST /api/users/${BO.id}`]);
});

test("an ask of a connect from before is for the key its value is given under", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* before() {
      yield* ask;
      made.changeAccount("tasks", "main", (record) => ({
        ...record,
        inputs_ahead: (record.inputs_ahead ?? []).map((each) =>
          Struct.omit(each, ["key"])
        ),
      }));
      yield* give;
      made.secrets.set(FIRST, TWO);
      const sentBefore = provider.apiCalls.length;
      const sent = yield* Effect.exit(send);
      return { posted: posted(sentBefore), sent };
    })
  );
  assert.match(saidNo(seen.sent), /ask for it first/u);
  assert.deepEqual(seen.posted, []);
});

test("what was asked for while the key was not in the store is not given under the one that comes", async () => {
  const { made, run } = world();
  const gave = await run(
    Effect.gen(function* missing() {
      made.secrets.delete(FIRST);
      yield* ask;
      made.secrets.set(FIRST, TWO);
      return yield* Effect.exit(give);
    })
  );
  assert.match(saidNo(gave), /it is not asked for any more/u);
  assert.equal(made.secrets.has(KEPT), false);
});

test("a client whose token was refused is not sent again with a secret that was put there meanwhile", async () => {
  // The one kind of key connect asks again with: it makes a token of its own from it.
  const person = { email: "ada@example.com", id: "u-1" };
  provider.clients.set(CLIENT, { person, secret: ONE });
  const { made, onWrite, run } = world(client);
  const seen = await run(
    Effect.gen(function* stale() {
      yield* ask;
      yield* give;
      const before = provider.apiCalls.length;
      // After the secret was looked at, and before the request arrives.
      onWrite.now = Effect.sync(() => {
        provider.expireAccessToken();
        provider.clients.set(CLIENT, { person, secret: TWO });
        made.secrets.set(FIRST, TWO);
      });
      return { answer: yield* send, posted: posted(before) };
    })
  );
  assert.equal(seen.answer.status, 401);
  assert.deepEqual(seen.posted, [`POST /api/users/${BO.id}`]);
});

test("where the store cannot say which key it is before a second try, the first answer is what is told", async () => {
  const person = { email: "ada@example.com", id: "u-1" };
  provider.clients.set(CLIENT, { person, secret: ONE });
  const { made, onWrite, run } = world(client);
  const seen = await run(
    Effect.gen(function* silent() {
      yield* ask;
      yield* give;
      const before = provider.apiCalls.length;
      onWrite.now = Effect.sync(() => {
        provider.expireAccessToken();
        // What the marks are made with: the client's own secret still reads.
        made.refuseReads.add("connect.delivery-fingerprint-key");
      });
      return { answer: yield* send, posted: posted(before) };
    })
  );
  assert.equal(seen.answer.status, 401);
  assert.deepEqual(seen.posted, [`POST /api/users/${BO.id}`]);
});

/** Long enough for whatever does not wait to be done. */
const forWhatever = Effect.forEach(
  Array.from({ length: 500 }),
  () => Effect.yieldNow,
  { discard: true }
);

for (const way of [
  "linked by its reference",
  "linked on the link page",
] as const) {
  test(`nothing is given while a key is ${way}`, async () => {
    const { made, onWrite, run } = world();
    const seen = await run(
      Effect.gen(function* together() {
        yield* ask;
        const linking = yield* Deferred.make<true>();
        let isGivenMeanwhile = false;
        onWrite.now = Deferred.succeed(linking, true).pipe(
          Effect.andThen(forWhatever),
          Effect.andThen(
            Effect.sync(() => {
              isGivenMeanwhile = made.secrets.has(KEPT);
            })
          )
        );
        const [, gave] = yield* Effect.all(
          [
            WAYS[way].replace(),
            Deferred.await(linking).pipe(Effect.andThen(Effect.exit(give))),
          ],
          { concurrency: "unbounded" }
        );
        return { gave, isGivenMeanwhile, record: yield* stored };
      })
    );
    assert.equal(seen.isGivenMeanwhile, false);
    assert.match(saidNo(seen.gave), /it is not asked for any more/u);
    assert.equal(seen.record.inputs_ahead, undefined);
    assert.equal(made.secrets.has(KEPT), false);
  });
}

test("what is asked for and given while a changed key is taken up is not deleted with what was before", async () => {
  const { made, run } = world();
  const way = "changed in the store while the account waits for its person";
  const seen = await run(
    Effect.gen(function* meanwhile() {
      yield* ask;
      yield* give;
      const deleting = yield* Deferred.make<true>();
      made.whileRemoving = (name) =>
        name === KEPT
          ? Deferred.succeed(deleting, true).pipe(Effect.andThen(forWhatever))
          : Effect.void;
      yield* Effect.all(
        [
          WAYS[way].replace(made),
          Deferred.await(deleting).pipe(
            Effect.andThen(ask),
            Effect.andThen(give)
          ),
        ],
        { concurrency: "unbounded" }
      );
      made.whileRemoving = undefined;
      const before = provider.apiCalls.length;
      yield* send;
      return posted(before);
    })
  );
  assert.deepEqual(seen, [`POST /api/users/${BO.id}`]);
});
