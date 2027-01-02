// What a person chose for agents on an account: kept by the account's id beside its record, so what
// rewrites the record cannot lose it, forgotten with the account, and never taken for "nothing
// chosen" when it cannot be read.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet, stateTake } from "iii-effect/state";
import { test } from "vitest";

import { findAccount, keyOf } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { sweepAgentsWays } from "../src/agents-way-left.ts";
import {
  agentsWayOf,
  chooseAgentsWay,
  keptWayOf,
  markWaySeen,
  NEVER_CHOSEN,
} from "../src/agents-way.ts";
import type { AgentsWay } from "../src/agents-way.ts";
import {
  checkAccountsLive,
  removeAccountLive,
  renameAccountLive,
} from "../src/functions.ts";
import { inWorld, press } from "./agents-world.ts";
import { makeWorld } from "./harness.ts";
import type { World } from "./harness.ts";

const WAYS = "connect.agents-way";
const AT = "2026-12-29T12:00:00.000Z";
const TOOLS: AgentsWay = {
  agents_after_untick: "by_date",
  agents_use: "tools",
  without_tool: "refuse",
};

const OTHER_PERSON = { identity: { id: "u-2", name: "bo@example.com" } };

/** Google's account, connected, and its id. */
const connected = Effect.gen(function* connected() {
  yield* press({ service: "mail" });
  const record = yield* findAccount("google", "main");
  const { account_id: id } = record;
  assert.ok(id !== undefined);
  return { id, record };
});
const choose = Effect.fnUntraced(function* choose(id: string, way?: AgentsWay) {
  const account = yield* findAccount("google", "main");
  return yield* chooseAgentsWay(
    { ...account, account_id: id },
    way ?? TOOLS,
    AT
  );
});

/** The ids of the accounts something is kept for. */
const idsIn = (world: World) =>
  Schema.decodeUnknownSync(
    Schema.Array(Schema.Struct({ account_id: Schema.String }))
  )(world.records(WAYS))
    .map(({ account_id: id }) => id)
    .toSorted();

test("nobody has chosen anything until somebody did, and choosing the API again counts", async () => {
  await inWorld(
    Effect.gen(function* chosen() {
      const { id, record } = yield* connected;
      assert.deepEqual(yield* agentsWayOf(record), {
        chosen: false,
        way: NEVER_CHOSEN,
      });
      yield* choose(id);
      assert.deepEqual(yield* agentsWayOf(record), {
        chosen: true,
        way: TOOLS,
      });
      yield* choose(id, NEVER_CHOSEN);
      assert.deepEqual(yield* agentsWayOf(record), {
        chosen: true,
        way: NEVER_CHOSEN,
      });
    })
  );
});

test("a rename, a sign-in again and a connect that drops what it does not know all keep it", async () => {
  await inWorld(
    Effect.gen(function* kept() {
      const { id } = yield* connected;
      yield* choose(id);
      yield* press({ service: "mail" });
      // An older release writes the record back with the fields it knows.
      const at = { key: keyOf("google", "main"), scope: "connect.accounts" };
      const { account, account_id, connected_at, identity, scopes, status } =
        yield* findAccount("google", "main");
      yield* call(stateSet, {
        ...at,
        value: {
          account,
          account_id,
          connected_at,
          identity,
          scopes,
          service: "google",
          status,
        },
      });
      yield* renameAccountLive.handler({
        account: "main",
        service: "google",
        to: "office",
      });
      const { way } = yield* agentsWayOf(
        yield* findAccount("google", "office")
      );
      assert.deepEqual(way, TOOLS);
    })
  );
});

test("a choice that cannot be read fails, and is never taken for none", async () => {
  await inWorld(
    Effect.gen(function* unread() {
      const { id, record } = yield* connected;
      yield* call(stateSet, {
        key: id,
        scope: WAYS,
        value: { agents_use: "something newer" },
      });
      const failure = yield* agentsWayOf(record).pipe(Effect.flip);
      assert.equal(failure._tag, "ServiceUnavailable");
      assert.match(failure.message, /Try again/u);
    })
  );
});

test("an account that lost its id keeps its choice, before it has another id and after", async () => {
  const made = makeWorld({ agent_sign_in: true });
  await inWorld(
    Effect.gen(function* lost() {
      const { id, record } = yield* connected;
      const at = { key: keyOf("google", "main"), scope: "connect.accounts" };
      const { account_id: _id, ...without } = record;
      // Nobody chose for any account: one from before ids goes on as it was.
      assert.equal(yield* keptWayOf(without), undefined);
      yield* choose(id);
      // A connect from before ids writes the record back without one.
      yield* call(stateSet, {
        ...at,
        value: Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
          JSON.stringify(without)
        ),
      });
      const unsaid = yield* keptWayOf(without).pipe(Effect.flip);
      assert.equal(unsaid._tag, "ServiceUnavailable");
      // The first read gives it another id: the choice is still its own.
      const now = yield* findAccount("google", "main");
      assert.ok(now.account_id !== undefined && now.account_id !== id);
      assert.deepEqual(yield* agentsWayOf(now), { chosen: true, way: TOOLS });
      yield* sweepAgentsWays;
      assert.deepEqual(idsIn(made), [now.account_id]);
      assert.deepEqual(yield* agentsWayOf(now), { chosen: true, way: TOOLS });
    }),
    { made }
  );
});

/** Writes the account as another connect would: with another id, and more of it changed if asked. */
const rewrite = (record: AccountRecord) =>
  call(stateSet, {
    key: keyOf("google", record.account),
    scope: "connect.accounts",
    value: Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
      JSON.stringify(record)
    ),
  });
const SECOND = "00000000-0000-4000-8000-000000000002";
const THIRD = "00000000-0000-4000-8000-000000000003";
const LATER = "2027-01-02T08:00:00.000Z";

test("an account that lost its id and was connected again is refused until the person chooses", async () => {
  const made = makeWorld({ agent_sign_in: true });
  await inWorld(
    Effect.gen(function* again() {
      const { id, record } = yield* connected;
      yield* choose(id);
      yield* rewrite({ ...record, account_id: SECOND, connected_at: LATER });
      const now = yield* findAccount("google", "main");
      const failure = yield* keptWayOf(now).pipe(Effect.flip);
      assert.equal(failure._tag, "ServiceUnavailable");
      assert.match(failure.message, /Choose again/u);
      // No check settles it, or drops what it is about.
      yield* sweepAgentsWays;
      assert.deepEqual(idsIn(made), [id]);
      assert.equal(
        (yield* keptWayOf(now).pipe(Effect.flip))._tag,
        "ServiceUnavailable"
      );
      // Choosing the API now is a change to see, as from the tools it was held to.
      yield* choose(SECOND, NEVER_CHOSEN);
      const settled = yield* keptWayOf(now);
      assert.equal(settled?.agents_use, "api");
      assert.equal(settled.went_back?.length, 1);
      assert.equal(settled.went_back[0]?.what[0], "agents_use");
      yield* sweepAgentsWays;
      assert.deepEqual(idsIn(made), [SECOND]);
    }),
    { made }
  );
});

test("two accounts connected at the same moment are both refused until the person chooses", async () => {
  const made = makeWorld({ agent_sign_in: true });
  await inWorld(
    Effect.gen(function* twice() {
      const { id, record } = yield* connected;
      yield* choose(id);
      yield* rewrite({ ...record, account_id: SECOND });
      yield* rewrite({ ...record, account: "copy", account_id: THIRD });
      for (const name of ["main", "copy"]) {
        const account = yield* findAccount("google", name);
        const failure = yield* keptWayOf(account).pipe(Effect.flip);
        assert.equal(failure._tag, "ServiceUnavailable", name);
      }
      yield* sweepAgentsWays;
      assert.deepEqual(idsIn(made), [id]);
      yield* choose(SECOND);
      yield* sweepAgentsWays;
      // The other one may still be it.
      assert.deepEqual(idsIn(made), [SECOND, id].toSorted());
      const copy = yield* findAccount("google", "copy");
      yield* chooseAgentsWay({ ...copy, account_id: THIRD }, TOOLS, AT);
      yield* sweepAgentsWays;
      assert.deepEqual(idsIn(made), [SECOND, THIRD]);
    }),
    { made }
  );
});

test("a choice left from another person's account is nobody else's, and a check forgets it", async () => {
  const made = makeWorld({ agent_sign_in: true });
  await inWorld(
    Effect.gen(function* others() {
      const { id, record } = yield* connected;
      yield* choose(id);
      yield* rewrite({ ...record, ...OTHER_PERSON, account_id: SECOND });
      const now = yield* findAccount("google", "main");
      assert.deepEqual(yield* agentsWayOf(now), {
        chosen: false,
        way: NEVER_CHOSEN,
      });
      yield* sweepAgentsWays;
      assert.deepEqual(idsIn(made), []);
    }),
    { made }
  );
});

test("a choice left that cannot be read refuses who it may be from, and stays", async () => {
  await inWorld(
    Effect.gen(function* damaged() {
      const { record } = yield* connected;
      yield* call(stateSet, { key: SECOND, scope: WAYS, value: {} });
      const failure = yield* keptWayOf(record).pipe(Effect.flip);
      assert.equal(failure._tag, "ServiceUnavailable");
      yield* sweepAgentsWays;
      const left = yield* call(stateGet, { key: SECOND, scope: WAYS });
      assert.deepEqual(left, {});
    })
  );
});

test("removing the account forgets it", async () => {
  await inWorld(
    Effect.gen(function* removed() {
      const { id } = yield* connected;
      yield* choose(id);
      yield* removeAccountLive.handler({ account: "main", service: "google" });
      const left = yield* call(stateGet, { key: id, scope: WAYS });
      assert.ok(left === null || left === undefined);
    })
  );
});

test("a check forgets what is left of an account that is gone, and nothing while it cannot tell", async () => {
  const made = makeWorld({ agent_sign_in: true });
  await inWorld(
    Effect.gen(function* swept() {
      const { id, record } = yield* connected;
      const gone = "00000000-0000-4000-8000-000000000001";
      yield* choose(id);
      yield* chooseAgentsWay(
        { ...record, ...OTHER_PERSON, account_id: gone, connected_at: AT },
        TOOLS,
        AT
      );
      const broken = { key: "google:broken", scope: "connect.accounts" };
      yield* call(stateSet, { ...broken, value: { service: "google" } });
      yield* sweepAgentsWays;
      assert.deepEqual(idsIn(made), [gone, id].toSorted());
      yield* call(stateTake, broken);
      yield* checkAccountsLive.handler({});
      assert.deepEqual(idsIn(made), [id]);
      assert.deepEqual((yield* agentsWayOf(record)).way, TOOLS);
    }),
    { made }
  );
});

test("a stored choice naming a different account or suite stays unreadable through a sweep", async () => {
  await inWorld(
    Effect.gen(function* mismatched() {
      const { id, record } = yield* connected;
      for (const different of [{ account_id: "another" }, { suite: "other" }]) {
        yield* call(stateSet, {
          key: id,
          scope: WAYS,
          value: {
            ...NEVER_CHOSEN,
            account_id: id,
            chosen_at: AT,
            connected_at: record.connected_at,
            identity: { id: record.identity.id, name: record.identity.name },
            suite: "google",
            ...different,
          },
        });
        yield* sweepAgentsWays;
        const failure = yield* agentsWayOf(record).pipe(Effect.flip);
        assert.equal(failure._tag, "ServiceUnavailable");
      }
    })
  );
});

test("the newest twenty changes have distinct times even on one clock tick, with the rest counted until seen", async () => {
  await inWorld(
    Effect.gen(function* many() {
      const { id, record } = yield* connected;
      for (let i = 0; i < 22; i += 1) {
        yield* choose(id);
        yield* choose(id, NEVER_CHOSEN);
      }
      const before = yield* keptWayOf(record);
      assert.equal(before?.older, 2);
      const entries = before?.went_back ?? [];
      assert.equal(entries.length, 20);
      const times = entries.map(({ at }) => at);
      assert.deepEqual(times, [...new Set(times)].toSorted());
      const at = entries[2]?.at;
      assert.ok(at !== undefined);
      yield* markWaySeen(id, record.service, at);
      const after = yield* keptWayOf(record);
      assert.deepEqual(after?.went_back, entries.slice(3));
      assert.equal(after?.older, undefined);
    })
  );
});
