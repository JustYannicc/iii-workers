// A copy of an account's sign-in outside connect goes past the service's own tools, so once the
// account's agents use those, the next check takes it back, and none is written while it is so.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Redacted, Result } from "effect";
import { implement, memoryState, serve } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { findAccount, services, signsInAt } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { chooseAgentsWayLive } from "../src/agents-way-choose.ts";
import { chooseAgentsWay, keptWayOf, NEVER_CHOSEN } from "../src/agents-way.ts";
import type { AgentsWay } from "../src/agents-way.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import { configurationGet, configurationList } from "../src/callees.ts";
import { CallingWorker } from "../src/calling-worker.ts";
import type { OAuthService } from "../src/contracts.ts";
import { reconcileReviews, syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { oneChange, put } from "../src/declared-copy-writes.ts";
import { BegunOnPage } from "../src/declared-gate.ts";
import { registerDeclared } from "../src/declared.ts";
import { confirmDelivery } from "../src/deliver.ts";
import { deliveries } from "../src/delivery-records.ts";
import { takeBackHandedOn } from "../src/functions.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { SignIns } from "../src/sign-in.ts";
import { both, inWorld, press, someoneElse } from "./agents-world.ts";
import { readOf, under } from "./declared-review-world.ts";
import { inScope, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const COPY = "MAIL_COPY";
const mail: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  id: "mail",
  name: "Mail",
  suite: { id: "google", name: "Google" },
};
const declared = readOf({
  description: mail,
  owner: "mail",
  store_as: { readers: ["mail"], secret: COPY },
});

const choose = Effect.fnUntraced(function* choose(way: Partial<AgentsWay>) {
  const { account_id: id = "" } = yield* findAccount("google", "main");
  yield* chooseAgentsWay(
    { account_id: id, service: "google" },
    { ...NEVER_CHOSEN, ...way },
    "2026-12-29T12:00:00.000Z"
  );
});

test("a copy goes once the account's agents use the tools, and comes back with the API", async () => {
  const made = makeWorld({ deliver_to: { mail: ["mail"] } });
  const { close, run } = open(made);
  onTestFinished(close);
  const kept: boolean[] = [];
  const look = syncDeclared().pipe(
    Effect.andThen(Effect.sync(() => kept.push(made.secrets.has(COPY))))
  );
  const exit = await run(
    Effect.gen(function* copied() {
      yield* operatorClients.set("google", {
        client_id: "the-app",
        signs_in_at: signsInAt(mail.auth),
      });
      yield* registerDeclared;
      const signIns = yield* SignIns;
      const { url } = yield* signIns.start(mail, "main", [], undefined, true);
      yield* signIns.finish(provider.consent(url));
      yield* look;
      const permissions = copies.list.pipe(
        Effect.map((rows) =>
          rows.map(
            ({ account, allowed, readers, reviewed, secret, service }) => ({
              account,
              allowed,
              readers,
              reviewed,
              secret,
              service,
            })
          )
        )
      );
      const before = yield* permissions;
      assert.equal(before.length, 1);
      yield* choose({ agents_use: "tools" });
      yield* look;
      // Nor is it written anew while that is so.
      yield* look;
      yield* choose({ agents_use: "api" });
      yield* look;
      assert.deepEqual(yield* permissions, before);
    }).pipe(Effect.provideService(BegunOnPage, true), under(declared))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(kept, [true, false, false, true]);
});

/** The choice arriving in the middle of a write, as the page would store it. */
const choosesDuring = (
  made: ReturnType<typeof makeWorld>,
  state: ReturnType<typeof memoryState>,
  secret: string,
  account: Pick<AccountRecord, "account_id">
) => {
  made.afterWrite = (name) => {
    if (name === secret) {
      made.afterWrite = undefined;
      state(stateSet.id, {
        key: account.account_id,
        scope: "connect.agents-way",
        value: {
          ...NEVER_CHOSEN,
          account_id: account.account_id,
          agents_use: "tools",
          chosen_at: "2026-12-29T12:00:00.000Z",
          suite: "google",
        },
      });
    }
  };
};

test("a copy that was being written as the tools were chosen does not stay", async () => {
  const state = memoryState();
  const made = makeWorld({ deliver_to: { mail: ["mail"] } }, undefined, state);
  const { close, run } = open(made);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* racing() {
      yield* operatorClients.set("google", {
        client_id: "the-app",
        signs_in_at: signsInAt(mail.auth),
      });
      yield* registerDeclared;
      const signIns = yield* SignIns;
      const { url } = yield* signIns.start(mail, "main", [], undefined, true);
      yield* signIns.finish(provider.consent(url));
      const account = yield* findAccount("google", "main");
      yield* syncDeclared();
      // Written anew now, since what is there is gone.
      made.secrets.delete(COPY);
      choosesDuring(made, state, COPY, account);
      // Writes the copies that follow the default account, and looks at none of them afterwards.
      yield* reconcileReviews("google", true);
      return made.afterWrite;
    }).pipe(Effect.provideService(BegunOnPage, true), under(declared))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value, undefined, "nothing was written meanwhile");
  assert.ok(!made.secrets.has(COPY));
});

const HANDED = { secret: "MAIL_KEY", worker: "reader" };
/** The engine's settings, with no entry reading anything: nothing stands in a delivery's way. */
const noSettings = serve(
  implement(configurationList, () => Effect.succeed({ configurations: [] })),
  implement(configurationGet, ({ id }) => Effect.succeed({ id, value: null }))
);
const allows = Effect.gen(function* allows() {
  const service = Option.getOrThrow(yield* services.get("mail"));
  yield* services.set("mail", { ...service, deliver: HANDED });
  const account = yield* findAccount("google", "main");
  return yield* confirmDelivery(
    { ...service, deliver: HANDED },
    { ...HANDED, account: account.account, suite: "google" },
    []
  ).pipe(Effect.provide(noSettings), Effect.result);
});

const chooseTools = Effect.gen(function* chooseTools() {
  const { account, account_id } = yield* findAccount("google", "main");
  assert.ok(account_id !== undefined);
  return yield* chooseAgentsWayLive.handler({
    ...NEVER_CHOSEN,
    account,
    account_id,
    agents_use: "tools",
    service: "google",
  });
});

test("choosing the tools takes back a delivery the person allowed before", async () => {
  const made = makeWorld({
    agent_sign_in: true,
    deliver_to: { mail: [HANDED.worker] },
  });
  await inWorld(
    Effect.gen(function* allowedThenChosen() {
      yield* both;
      assert.ok(Result.isSuccess(yield* allows));
      assert.ok(made.secrets.has(HANDED.secret));
      assert.deepEqual((yield* chooseTools).still_out, {
        copies: 0,
        deliveries: 0,
      });
      assert.ok(!made.secrets.has(HANDED.secret));
    }).pipe(Effect.provide(noSettings)),
    { made }
  );
});

test("a delivery that was being handed over as the tools were chosen does not stay", async () => {
  const state = memoryState();
  const made = makeWorld(
    { agent_sign_in: true, deliver_to: { mail: [HANDED.worker] } },
    undefined,
    state
  );
  await inWorld(
    Effect.gen(function* racing() {
      yield* both;
      choosesDuring(
        made,
        state,
        HANDED.secret,
        yield* findAccount("google", "main")
      );
      const allowed = yield* allows;
      assert.ok(Result.isFailure(allowed));
      assert.equal(made.afterWrite, undefined, "nothing was handed over");
      assert.ok(!made.secrets.has(HANDED.secret));
    }),
    { made }
  );
});

test("the answer counts outstanding copies and deliveries until the next successful check", async () => {
  const made = makeWorld({
    agent_sign_in: true,
    deliver_to: { mail: [HANDED.worker] },
  });
  await inWorld(
    Effect.gen(function* pending() {
      yield* both;
      assert.ok(Result.isSuccess(yield* allows));
      const record = yield* findAccount("google", "main");
      const forms = Option.getOrThrow(yield* services.get("forms"));
      yield* oneChange(
        put(
          forms,
          { readers: ["forms"], secret: COPY },
          record,
          Redacted.make("test-sign-in"),
          undefined
        )
      );
      assert.ok(made.secrets.has(COPY));
      made.refuseRemoves.add(HANDED.secret);
      made.refuseRemoves.add(COPY);
      assert.deepEqual((yield* chooseTools).still_out, {
        copies: 1,
        deliveries: 1,
      });
      assert.ok(made.secrets.has(COPY) && made.secrets.has(HANDED.secret));
      made.refuseRemoves.clear();
      yield* takeBackHandedOn;
      assert.ok(!made.secrets.has(COPY) && !made.secrets.has(HANDED.secret));
    }).pipe(Effect.provide(noSettings)),
    { made }
  );
});

test("an unreadable count is unknown and leaves the saved choice in place", async () => {
  const state = memoryState();
  const made = makeWorld({ agent_sign_in: true }, undefined, state);
  await inWorld(
    Effect.gen(function* unreadable() {
      yield* both;
      state(stateSet.id, {
        key: "broken",
        scope: "connect.declared-copies",
        value: {},
      });
      assert.deepEqual((yield* chooseTools).still_out, {
        copies: null,
        deliveries: 0,
      });
      assert.equal(made.records("connect.agents-way").length, 1);
    }),
    { made }
  );
});

for (const [during, scope] of [
  ["auth::get_token", "connect.agents-way"],
  ["delivery", "connect.deliveries"],
  ["copy", "connect.declared-copies"],
] as const) {
  test(`choosing tools stops a pending ${during} before any sign-in leaves`, async () => {
    const state = memoryState();
    let waiting: string | undefined;
    const read = during === "auth::get_token";
    const made = makeWorld(
      { agent_sign_in: true, deliver_to: { mail: [HANDED.worker] } },
      ({ functionId, payload }, proceed) => {
        if (
          functionId !== (read ? stateGet.id : stateSet.id) ||
          !inScope(scope)(payload)
        ) {
          return proceed;
        }
        return proceed.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (waiting === undefined) {
                return;
              }
              state(stateSet.id, {
                key: waiting,
                scope: "connect.agents-way",
                value: {
                  ...NEVER_CHOSEN,
                  agents_use: "tools",
                  account_id: waiting,
                  suite: "google",
                  chosen_at: "2026-12-29T12:00:00.000Z",
                },
              });
              waiting = undefined;
            })
          )
        );
      },
      state
    );
    await inWorld(
      Effect.gen(function* pending() {
        yield* both;
        const record = yield* findAccount("google", "main");
        if (read) {
          assert.ok(Result.isSuccess(yield* allows));
        }
        // The first delivery also makes Connect's own fingerprint key.
        // Observe every attempt to write a shared secret, even one that would be removed again.
        const attempts: string[] = [];
        made.beforeWrite = (name) => {
          if (name === HANDED.secret || name === COPY) {
            attempts.push(name);
          }
        };
        waiting = record.account_id;
        if (read) {
          const failure = yield* authGetTokenLive
            .handler({ provider: "mail" })
            .pipe(
              Effect.provideService(CallingWorker, {
                now: Effect.succeed({
                  _tag: "worker" as const,
                  name: HANDED.worker,
                }),
              }),
              Effect.flip
            );
          assert.equal(failure._tag, "RequestRefused");
        } else if (during === "delivery") {
          const delivery = yield* allows;
          assert.ok(Result.isFailure(delivery));
          assert.equal(delivery.failure._tag, "RequestRefused");
        } else {
          const forms = Option.getOrThrow(yield* services.get("forms"));
          const failure = yield* oneChange(
            put(
              forms,
              { readers: ["forms"], secret: COPY },
              record,
              Redacted.make("test-sign-in"),
              undefined
            )
          ).pipe(Effect.flip);
          assert.equal(failure._tag, "RequestRefused");
        }
        assert.equal(waiting, undefined);
        assert.deepEqual(attempts, []);
      }).pipe(Effect.provide(noSettings)),
      { made }
    );
  });
}

test("returning one account to the API keeps both sign-ins, scopes, services and copy permissions unchanged", async () => {
  const made = makeWorld({ agent_sign_in: true });
  await inWorld(
    Effect.gen(function* twoAccounts() {
      yield* both;
      someoneElse();
      yield* press({ account: "work", service: "mail", services: ["mail"] });
      const other = yield* findAccount("google", "work");
      const { account, account_id, service } = yield* findAccount(
        "google",
        "main"
      );
      assert.ok(account_id !== undefined && account_id !== other.account_id);
      const snapshot = Effect.gen(function* snapshot() {
        return {
          accounts: made.records("connect.accounts"),
          defaults: made.records("connect.defaults"),
          copies: yield* copies.list,
          deliveries: yield* deliveries.list,
          grants: new Map(made.secrets),
          readers: new Map(made.readersOf),
          services: made.records("connect.services"),
        };
      });
      const before = yield* snapshot;
      yield* chooseTools;
      yield* chooseAgentsWayLive.handler({
        ...NEVER_CHOSEN,
        account,
        account_id,
        service,
      });
      assert.deepEqual(yield* snapshot, before);
      assert.equal(made.records("connect.agents-way").length, 1);
      assert.equal(yield* keptWayOf(other), undefined);
      assert.equal(
        (yield* keptWayOf({ account_id, service }))?.agents_use,
        "api"
      );
    }),
    { made }
  );
});

test("returning to the API does not give back a withdrawn delivery", async () => {
  const made = makeWorld({
    agent_sign_in: true,
    deliver_to: { mail: [HANDED.worker] },
  });
  await inWorld(
    Effect.gen(function* previousDelivery() {
      yield* both;
      assert.ok(Result.isSuccess(yield* allows));
      assert.ok(made.secrets.has(HANDED.secret));
      yield* chooseTools;
      const { account, account_id, service } = yield* findAccount(
        "google",
        "main"
      );
      assert.ok(account_id !== undefined);
      yield* chooseAgentsWayLive.handler({
        ...NEVER_CHOSEN,
        account,
        account_id,
        service,
      });
      yield* takeBackHandedOn;
      assert.equal(made.secrets.has(HANDED.secret), false);
      assert.deepEqual(yield* deliveries.list, []);
    }).pipe(Effect.provide(noSettings)),
    { made }
  );
});
