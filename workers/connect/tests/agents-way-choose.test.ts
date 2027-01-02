// The choice of how agents reach an account's services, as the Connections page makes it: kept for
// that account, refused where it would leave agents with nothing that works, and always undone.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, CallFailed, implement, serve } from "iii-effect";
import { stateList, stateSet } from "iii-effect/state";
import { test } from "vitest";

import { findAccount, keyOf } from "../src/accounts.ts";
import {
  agentsWayLayer,
  chooseAgentsWayLive,
} from "../src/agents-way-choose.ts";
import { agentsWayOf, keptWayOf, NEVER_CHOSEN } from "../src/agents-way.ts";
import type { AgentsWay } from "../src/agents-way.ts";
import { notifyPerson, withdrawNotice } from "../src/callees.ts";
import {
  agentsWaySeen,
  chooseAgentsWay,
  listAccounts,
} from "../src/contracts.ts";
import { getAccountLive, listAccountsLive } from "../src/functions.ts";
import { tellPerson } from "../src/notices.ts";
import { Operator } from "../src/operator.ts";
import { both, inWorld, press } from "./agents-world.ts";
import { inScope, makeWorld } from "./harness.ts";

const TOOLS: AgentsWay = {
  agents_after_untick: "refuse",
  agents_use: "tools",
  without_tool: "api",
};
const main = findAccount("google", "main");
const input = Effect.fnUntraced(function* input(way: AgentsWay) {
  const { account, account_id } = yield* main;
  assert.ok(account_id !== undefined);
  return { account, account_id, service: "google", ...way };
});
const choose = (way: AgentsWay) =>
  input(way).pipe(Effect.flatMap(chooseAgentsWayLive.handler));
const page = () =>
  makeWorld({ agent_sign_in: true, caller: { worker: "browser:tab" } });
const saved = (way: AgentsWay) => ({
  ...way,
  still_out: { copies: 0, deliveries: 0 },
});
const kept = findAccount("google", "main").pipe(Effect.flatMap(agentsWayOf));

test("what the person chose is kept for the account, and can be taken back", async () => {
  await inWorld(
    Effect.gen(function* chosen() {
      yield* both;
      assert.deepEqual(
        yield* call(chooseAgentsWay, yield* input(TOOLS)),
        saved(TOOLS)
      );
      assert.deepEqual(yield* kept, { chosen: true, way: TOOLS });
      // The service's worker learns it with the account.
      const seen = getAccountLive.handler({ service: "mail" });
      assert.ok("agents_use" in (yield* seen));
      assert.deepEqual(
        yield* call(chooseAgentsWay, yield* input(NEVER_CHOSEN)),
        saved(NEVER_CHOSEN)
      );
      assert.deepEqual(yield* kept, { chosen: true, way: NEVER_CHOSEN });
      assert.ok(!("agents_use" in (yield* seen)));
    }).pipe(Effect.provide(agentsWayLayer)),
    { made: page() }
  );
});

test("without a sign-in for agents the tools cannot be chosen, and nothing is kept", async () => {
  await inWorld(
    Effect.gen(function* none() {
      yield* press({ service: "mail" });
      const { message } = yield* choose(TOOLS).pipe(Effect.flip);
      assert.match(message, /no sign-in for agents that works/u);
      assert.equal((yield* kept).chosen, false);
    })
  );
});

test("a choice for an old account id leaves the account with that name alone", async () => {
  await inWorld(
    Effect.gen(function* changed() {
      yield* both;
      yield* choose(TOOLS);
      const failure = yield* chooseAgentsWayLive
        .handler({
          ...(yield* input(NEVER_CHOSEN)),
          account_id: "00000000-0000-4000-8000-000000000001",
        })
        .pipe(Effect.flip);
      assert.match(failure.message, /different account.*Nothing was changed/u);
      assert.deepEqual((yield* kept).way, TOOLS);
    })
  );
});

const pageChoice = Effect.gen(function* pageChoice() {
  const listed = yield* listAccountsLive.handler({
    service: "google",
    delivery: false,
  });
  const row = listed.accounts.find((each) => each.account === "main");
  const choice = row?.agents_way;
  assert.ok(choice !== undefined && choice !== "unknown");
  assert.equal(row?.account_id, choice.account_id);
  return choice;
});

for (const prior of ["none", "api", "tools", "unreadable", "unseen"] as const) {
  test(`with agent sign-in off and the saved choice ${prior}, the account can return to the API only when needed`, async () => {
    await inWorld(
      Effect.gen(function* off() {
        yield* both;
        const api = yield* input(NEVER_CHOSEN);
        const tools = yield* input(TOOLS);
        if (prior === "unreadable") {
          yield* call(stateSet, {
            key: api.account_id,
            scope: "connect.agents-way",
            value: {},
          });
        } else if (prior === "unseen") {
          yield* choose(TOOLS);
          yield* choose(NEVER_CHOSEN);
        } else if (prior !== "none") {
          yield* choose(prior === "api" ? NEVER_CHOSEN : TOOLS);
        }
        const operator = yield* Operator;
        yield* Effect.gen(function* atStart() {
          if (prior === "none" || prior === "api") {
            const absent = yield* call(chooseAgentsWay, api).pipe(Effect.flip);
            assert.equal(
              absent._tag === "CallFailed" && absent.code,
              "function_not_found"
            );
            const missing = yield* call(agentsWaySeen, {
              ...api,
              at: "gone",
            }).pipe(Effect.flip);
            assert.equal(
              missing._tag === "CallFailed" && missing.code,
              "function_not_found"
            );
            return;
          }
          const denied = yield* call(chooseAgentsWay, tools).pipe(Effect.flip);
          assert.equal(denied._tag, "SignInFailed");
          if (prior === "unseen") {
            const [change] = (yield* pageChoice).went_back ?? [];
            assert.ok(change);
            yield* call(agentsWaySeen, { ...api, at: change.at });
            assert.equal((yield* pageChoice).went_back, undefined);
          }
          if (prior === "tools") {
            assert.deepEqual((yield* kept).way, TOOLS);
          }
          assert.deepEqual(
            yield* call(chooseAgentsWay, api),
            saved(NEVER_CHOSEN)
          );
          assert.equal((yield* kept).way.agents_use, "api");
        }).pipe(
          Effect.provide(agentsWayLayer),
          Effect.provideService(Operator, { ...operator, agentSignIn: false })
        );
      }),
      { made: page() }
    );
  });
}

test("switching back twice keeps both changes until the person sees them, even across another choice of tools", async () => {
  await inWorld(
    Effect.gen(function* switchTwice() {
      yield* both;
      const tools = yield* input(TOOLS);
      const api = yield* input(NEVER_CHOSEN);
      const { account, account_id, service } = api;
      const seen = (at: string) =>
        call(agentsWaySeen, { account, account_id, service, at });
      yield* call(chooseAgentsWay, tools);
      yield* call(chooseAgentsWay, api);
      const [first] = (yield* pageChoice).went_back ?? [];
      assert.ok(first);
      assert.equal(first.by, "browser:tab");
      assert.equal(first.without_tool, "api");
      yield* call(chooseAgentsWay, { ...tools, without_tool: "refuse" });
      assert.deepEqual((yield* pageChoice).went_back, [first]);
      yield* call(chooseAgentsWay, api);
      yield* call(chooseAgentsWay, api);
      const changes = (yield* pageChoice).went_back;
      assert.equal(changes?.length, 2);
      const next = changes?.[1];
      assert.ok(next);
      assert.ok(Date.parse(next.at) > Date.parse(first.at));
      assert.equal(next.without_tool, "refuse");
      const unknown = yield* seen("2000-01-01T00:00:00.000Z").pipe(Effect.flip);
      assert.equal(unknown._tag, "NotInList");
      assert.deepEqual((yield* pageChoice).went_back, changes);
      yield* seen(first.at);
      assert.deepEqual((yield* pageChoice).went_back, [next]);
      assert.equal((yield* seen(first.at).pipe(Effect.flip))._tag, "NotInList");
      yield* seen(next.at);
      assert.equal((yield* pageChoice).went_back, undefined);
    }).pipe(Effect.provide(agentsWayLayer)),
    { made: page() }
  );
});

test("the account list leaves the saved choice and its history off an ordinary listing", async () => {
  await inWorld(
    Effect.gen(function* reading() {
      yield* both;
      yield* choose(TOOLS);
      yield* choose(NEVER_CHOSEN);
      assert.equal((yield* pageChoice).went_back?.length, 1);
      const { accounts } = yield* call(listAccounts, {
        service: "google",
        delivery: false,
      });
      assert.equal(accounts.length, 1);
      assert.equal(accounts[0]?.agents_way, undefined);
      assert.equal(accounts[0]?.account_id, undefined);
    }).pipe(Effect.provide(serve(listAccountsLive))),
    { made: makeWorld({ agent_sign_in: true, caller: { worker: "mail" } }) }
  );
});

test("a failed notice of a switch back is retried with the same id and only the label in its details", async () => {
  const sent: (typeof notifyPerson.input.Type)[] = [];
  const withdrawn: string[] = [];
  const notices = serve(
    implement(notifyPerson, (message) => {
      sent.push(message);
      return sent.length === 1
        ? Effect.fail({ _tag: "TooFast" as const })
        : Effect.succeed({});
    }),
    implement(withdrawNotice, ({ deliveryId }) => {
      withdrawn.push(deliveryId);
      return Effect.succeed({ status: "withdrawn" });
    })
  );
  await inWorld(
    Effect.gen(function* telling() {
      yield* both;
      const api = yield* input(NEVER_CHOSEN);
      yield* call(chooseAgentsWay, api);
      yield* call(chooseAgentsWay, yield* input(TOOLS));
      assert.equal(sent.length, 0);
      yield* call(chooseAgentsWay, api);
      assert.equal((yield* kept).way.agents_use, "api");
      assert.equal(sent.length, 1);
      const [first] = sent;
      assert.ok(first);
      assert.equal(
        first.details,
        "Agents may use the API more than before for google (main)."
      );
      assert.doesNotMatch(first.title + first.body, /main/u);
      assert.doesNotMatch(
        JSON.stringify(first),
        /browser:|@example|without_tool/u
      );
      const check = tellPerson(() => "google");
      yield* check;
      assert.deepEqual(sent, [first, first]);
      yield* check;
      assert.equal(sent.length, 2);
      const change = (yield* pageChoice).went_back?.[0];
      assert.ok(change);
      yield* call(agentsWaySeen, { ...api, at: change.at });
      yield* check;
      assert.deepEqual(withdrawn, [first.deliveryId]);
    }).pipe(Effect.provide(Layer.merge(agentsWayLayer, notices))),
    { made: page() }
  );
});

test("the page's list gives an account that lost its id another, and the person can choose by it", async () => {
  await inWorld(
    Effect.gen(function* lost() {
      yield* both;
      yield* choose(TOOLS);
      const { account_id: before, ...without } = yield* main;
      // Connected again by a connect from before ids.
      yield* call(stateSet, {
        key: keyOf("google", "main"),
        scope: "connect.accounts",
        value: Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
          JSON.stringify({
            ...without,
            connected_at: "2027-01-02T08:00:00.000Z",
          })
        ),
      });
      const { accounts } = yield* listAccountsLive.handler({
        delivery: false,
        service: "google",
      });
      const row = accounts.find((each) => each.account === "main");
      assert.equal(row?.agents_way, "unknown");
      assert.ok(row.account_id !== undefined && row.account_id !== before);
      yield* call(chooseAgentsWay, {
        ...TOOLS,
        account: "main",
        account_id: row.account_id,
        agents_use: "api",
        service: "google",
      });
      assert.equal((yield* pageChoice).agents_use, "api");
    }).pipe(Effect.provide(agentsWayLayer)),
    { made: page() }
  );
});

test("a choice that is damaged is settled by the person's next one, as a change from the tools", async () => {
  await inWorld(
    Effect.gen(function* damaged() {
      yield* both;
      const { account_id = "" } = yield* main;
      const damage = call(stateSet, {
        key: account_id,
        scope: "connect.agents-way",
        value: { agents_use: "something else" },
      });
      const refuse = { ...TOOLS, without_tool: "refuse" } as const;
      for (const [way, listed] of [
        [refuse, 0],
        [NEVER_CHOSEN, 1],
      ] as const) {
        yield* damage;
        const { accounts } = yield* listAccountsLive.handler({
          delivery: false,
          service: "google",
        });
        const row = accounts.find((each) => each.account === "main");
        assert.equal(row?.agents_way, "unknown");
        assert.equal(row.account_id, account_id);
        yield* call(chooseAgentsWay, yield* input(way));
        const choice = yield* pageChoice;
        assert.equal(choice.agents_use, way.agents_use);
        assert.equal(choice.went_back?.length ?? 0, listed);
      }
    }).pipe(Effect.provide(agentsWayLayer)),
    { made: page() }
  );
});

test("while the store does not answer, no choice is taken and the list says it cannot tell", async () => {
  let away: string | undefined;
  const made = makeWorld(
    { agent_sign_in: true, caller: { worker: "browser:tab" } },
    ({ functionId, payload }, proceed) =>
      away !== undefined &&
      functionId !== stateList.id &&
      inScope(away)(payload)
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId,
              message: "state did not answer",
            })
          )
        : proceed
  );
  const shown = listAccountsLive
    .handler({ delivery: false, service: "google" })
    .pipe(
      Effect.map(({ accounts }) =>
        accounts.find((each) => each.account === "main")
      )
    );
  await inWorld(
    Effect.gen(function* storeAway() {
      yield* both;
      yield* choose(TOOLS);
      const api = yield* input(NEVER_CHOSEN);
      away = "connect.agents-way";
      const failure = yield* call(chooseAgentsWay, api).pipe(Effect.flip);
      assert.equal(failure._tag, "ServiceUnavailable");
      assert.equal((yield* shown)?.agents_way, "unknown");
      away = undefined;
      assert.deepEqual((yield* kept).way, TOOLS);
      // Nor for an account nobody chose for, while another choice is kept.
      const other = { ...(yield* main), account_id: "another" };
      away = "connect.agents-way";
      const unsaid = yield* keptWayOf(other).pipe(Effect.flip);
      assert.equal(unsaid._tag, "ServiceUnavailable");
      away = undefined;
      // An account without an id, which cannot be given one either.
      const { account_id: _id, ...without } = yield* main;
      yield* call(stateSet, {
        key: keyOf("google", "main"),
        scope: "connect.accounts",
        value: Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
          JSON.stringify(without)
        ),
      });
      away = "connect.accounts";
      const row = yield* shown;
      assert.equal(row?.agents_way, "unknown");
      assert.equal(row.account_id, undefined);
    }).pipe(Effect.provide(agentsWayLayer)),
    { made }
  );
});
