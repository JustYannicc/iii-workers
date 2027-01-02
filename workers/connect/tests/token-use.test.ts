// On an account whose agents use Google's own tools, its ordinary sign-in goes nowhere unless the
// use is said and is allowed: not with a request, not handed on, and not before anything is read.
import assert from "node:assert/strict";

import { Effect, Redacted } from "effect";
import { call } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { chooseAgentsWay } from "../src/agents-way.ts";
import type { AgentsWay } from "../src/agents-way.ts";
import type { InsteadOfTools } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { freshToken } from "../src/deliver.ts";
import { checkAccountsLive, getAccountLive } from "../src/functions.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import { allowsApi, mayTakeOut, TokenUseNow } from "../src/token-use.ts";
import { both, inWorld, OWN } from "./agents-world.ts";

const TOOLS: AgentsWay = {
  agents_after_untick: "by_date",
  agents_use: "tools",
  without_tool: "undecided",
};
const NO_TOOL: InsteadOfTools = {
  function: "mail::labels::list",
  reason: "no_tool",
};
const OFF: InsteadOfTools = { reason: "tools_off" };

const google = findAccount("google", "main");
/** What a service's worker is told of the account. */
const seen = getAccountLive.handler({ service: "mail" });
const choose = Effect.fnUntraced(function* choose(way: Partial<AgentsWay>) {
  const record = yield* google;
  yield* chooseAgentsWay(
    { ...record, account_id: record.account_id ?? "" },
    { ...TOOLS, ...way },
    "2026-12-29T12:00:00.000Z"
  );
});
/** Whether the ordinary sign-in is handed out, or the tag of why not. */
const taken = Effect.fnUntraced(function* taken(why?: InsteadOfTools) {
  const service = yield* services
    .get("mail")
    .pipe(Effect.flatMap(Effect.fromOption));
  const record: AccountRecord = yield* google;
  return yield* (yield* Credentials).token(service, record).pipe(
    why === undefined
      ? (read) => read
      : Effect.provideService(TokenUseNow, { for: "request", why }),
    Effect.match({
      onFailure: ({ _tag }) => _tag,
      onSuccess: (token) => Redacted.value(token).length > 0,
    })
  );
});

test("where nobody chose the tools, everything is as it was", async () => {
  await inWorld(
    Effect.gen(function* before() {
      yield* both;
      assert.equal(yield* taken(), true);
      yield* choose({ agents_use: "api", without_tool: "refuse" });
      assert.equal(yield* taken(), true);
    })
  );
});

test("on the tools, a use nobody said is refused, and so is a sign-in handed on", async () => {
  await inWorld(
    Effect.gen(function* unsaid() {
      yield* both;
      yield* choose({});
      assert.equal(yield* taken(), "RequestRefused");
      const service = yield* services
        .get("mail")
        .pipe(Effect.flatMap(Effect.fromOption));
      const handed = yield* freshToken(service, yield* google).pipe(
        Effect.flip
      );
      assert.equal(handed._tag, "RequestRefused");
      assert.match(handed.message, /own tools on this account/u);
      // The account is well, and connect still looks after it.
      yield* checkAccountsLive.handler({ force: true });
      assert.equal((yield* google).status, "connected");
    })
  );
});

test("a function without a tool goes to the API unless that was refused for the account", async () => {
  await inWorld(
    Effect.gen(function* without() {
      yield* both;
      for (const [without_tool, answer] of [
        ["undecided", true],
        ["api", true],
        ["refuse", "RequestRefused"],
      ] as const) {
        yield* choose({ without_tool });
        assert.equal(yield* taken(NO_TOOL), answer, without_tool);
      }
    })
  );
});

test("a watch keeps checking for changes when agents use tools", async () => {
  await inWorld(
    Effect.gen(function* watching() {
      yield* both;
      yield* choose({ agents_after_untick: "refuse", without_tool: "refuse" });
      assert.equal(yield* taken({ reason: "watch" }), true);
    })
  );
});

test("tools turned off are a reason only where the person turned them off", async () => {
  await inWorld(
    Effect.gen(function* off() {
      yield* both;
      yield* choose({ agents_after_untick: "api" });
      assert.equal(yield* taken(OFF), "RequestRefused", "nobody turned it off");
      yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: [OWN],
        service: "google",
      });
      assert.equal(yield* taken(OFF), true);
      // For a function without a tool too, whatever was chosen for those while the tools were on.
      yield* choose({ agents_after_untick: "api", without_tool: "refuse" });
      assert.equal(yield* taken(NO_TOOL), true);
      // And the service's worker goes to the API, as it learns with the account.
      assert.ok(!("agents_use" in (yield* seen)));
      yield* choose({ agents_after_untick: "refuse" });
      assert.equal(yield* taken(OFF), "RequestRefused");
      assert.equal("agents_use" in (yield* seen), true);
      yield* choose({ agents_after_untick: "refuse", without_tool: "api" });
      assert.equal(yield* taken(NO_TOOL), "RequestRefused");
    })
  );
});

test("by the date, turned off means the API until the end of January and nothing after it", () => {
  const off = {
    left_out: [OWN],
    left_out_marks: { [OWN]: "this time" },
    service: "google",
  };
  const at = (time: string, way: Partial<AgentsWay> = {}) =>
    allowsApi(
      OFF,
      { ...TOOLS, off_listed: "this time", ...way },
      off,
      Date.parse(time)
    );
  const EVENING = "2027-01-31T23:59:59+01:00";
  const MORNING = "2027-02-01T00:00:00+01:00";
  assert.equal(at(EVENING), true);
  assert.equal(at(MORNING), false);
  assert.equal(at(MORNING, { agents_after_untick: "api" }), true);
  assert.equal(at(EVENING, { agents_after_untick: "refuse" }), false);
  // Another time than the one in the list of changes, or one that is not in it, opens nothing.
  for (const off_listed of ["an earlier time", undefined]) {
    assert.equal(
      allowsApi(
        OFF,
        { ...TOOLS, agents_after_untick: "api", off_listed },
        off,
        Date.parse(EVENING)
      ),
      false
    );
  }
});

test("an account without an id gets nothing while a choice is kept that may be its own", async () => {
  await inWorld(
    Effect.gen(function* lost() {
      yield* both;
      const { account_id: _id, ...without } = yield* google;
      const allowed = Effect.match(
        mayTakeOut(without).pipe(
          Effect.provideService(TokenUseNow, { for: "request", why: NO_TOOL })
        ),
        { onFailure: ({ _tag }) => _tag, onSuccess: () => true as const }
      );
      assert.equal(yield* allowed, true);
      yield* choose({});
      assert.equal(yield* allowed, "ServiceUnavailable");
    })
  );
});

test("a choice that cannot be read hands out nothing, and says to try again", async () => {
  await inWorld(
    Effect.gen(function* unread() {
      yield* both;
      const { account_id: id = "" } = yield* google;
      yield* call(stateSet, {
        key: id,
        scope: "connect.agents-way",
        value: { agents_use: "newer" },
      });
      assert.equal(yield* taken(NO_TOOL), "ServiceUnavailable");
      // Said to the service's worker as what it is, never as the API.
      const row = yield* seen;
      assert.equal("agents_use" in row && row.agents_use, "unknown");
    })
  );
});
