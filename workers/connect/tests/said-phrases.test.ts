// A `Said` is only ever one of connect's phrases with typed arguments. One carried as data (a
// failure's `said`, a stored reason) is checked against the table again, a failure from the bus
// never has its words reused, and a reason stored as free text before phrases is never read back.
import assert from "node:assert/strict";

import { Effect, Exit, Schema, Struct } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import { AccountRecord, needsSignIn, services } from "../src/accounts.ts";
import { fromSaid, unavailable } from "../src/failures.ts";
import {
  getAccountLive,
  listAccountsLive,
  renameAccountLive,
} from "../src/functions.ts";
import {
  EARLIER,
  forgetService,
  fromSaying,
  kindSaid,
  knowService,
  knowServices,
  nameOf,
  say,
  sayingOf,
  statusSaid,
} from "../src/said.ts";
import { ServiceUnavailable } from "../src/service-contract.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

const TASKS = { id: "tasks", name: "Tasks" };
// The registry holds Tasks, as connect's would once it registered.
knowService(TASKS);
const GENERIC = "it did not go through, for a reason connect cannot repeat";

test("a phrase renders from its id and typed arguments, and carries both", () => {
  const said = say("check.answered", {
    answer: statusSaid(404),
    service: nameOf(TASKS),
  });
  assert.equal(said.text, "Tasks answered HTTP 404, has nothing there");
  assert.equal(String(said), said.text);
  assert.equal(JSON.stringify({ said }), JSON.stringify({ said: said.text }));
  assert.deepEqual(sayingOf(said), {
    args: {
      answer: {
        args: { meant: { args: {}, id: "said.status.404" }, status: 404 },
        id: "said.status",
      },
      service: "tasks",
    },
    id: "check.answered",
  });
  assert.equal(fromSaying(sayingOf(said)).text, said.text);
});

test("a name argument is an id, said by the name registered under it now, or as a service", () => {
  // A name that is not a registered one's shape is said as its id.
  knowService({ id: "odd", name: "Evil<script>" });
  assert.equal(
    say("check.answered", {
      answer: statusSaid(404),
      service: nameOf({ id: "odd" }),
    }).text,
    "odd answered HTTP 404, has nothing there"
  );
  // An id nothing is registered under, or no longer, says no name.
  forgetService("odd");
  assert.equal(
    say("check.answered", {
      answer: statusSaid(404),
      service: nameOf({ id: "odd" }),
    }).text,
    "a service answered HTTP 404, has nothing there"
  );
  // A carried or stored phrase whose name argument is not an id at all is said generically.
  assert.equal(
    fromSaying({
      args: {
        answer: sayingOf(statusSaid(404)),
        service: "approval code 739201",
      },
      id: "check.answered",
    }).text,
    GENERIC
  );
});

test("a carried phrase that does not fit connect's table is said generically", () => {
  const answer = sayingOf(statusSaid(404));
  for (const saying of [
    { args: {}, id: "nope.not-a-phrase" },
    // An argument the template does not take, or one it takes left out.
    { args: { answer, extra: 1, service: "Tasks" }, id: "check.answered" },
    { args: { service: "Tasks" }, id: "check.answered" },
    // A name of a shape no registered name has.
    { args: { answer, service: "Evil<script>" }, id: "check.answered" },
    // Text where a phrase goes, and a number where a name goes.
    {
      args: { answer: "approval code 739201", service: "Tasks" },
      id: "check.answered",
    },
    { args: { answer, service: 7 }, id: "check.answered" },
    // A code connect does not know.
    { args: { code: "sk_live_0123456789", why: answer }, id: "oauth.failed" },
  ]) {
    assert.equal(fromSaying(saying).text, GENERIC, JSON.stringify(saying));
  }
});

test("a failure from the bus is never said again, whatever it carries; one connect built is", () => {
  const built = unavailable("tasks", kindSaid("transport"));
  assert.equal(fromSaid(built).text, "it could not be reached");
  // Decoded as it would be from another worker's answer: a fitting phrase, a forged reason.
  const decoded = Schema.decodeUnknownSync(ServiceUnavailable)({
    _tag: "ServiceUnavailable",
    reason: "approval code 739201",
    said: sayingOf(kindSaid("transport")),
    service: "tasks",
  });
  assert.equal(fromSaid(decoded).text, GENERIC);
  // The very failure connect built, once it has crossed the bus, is not the one it built.
  const crossed = Schema.decodeUnknownSync(ServiceUnavailable)(
    Schema.encodeSync(ServiceUnavailable)(built)
  );
  assert.equal(fromSaid(crossed).text, GENERIC);
});

test("a stored reason from before phrases reads back as one fixed phrase", () => {
  const decoded = Schema.decodeUnknownSync(AccountRecord)({
    account: "main",
    connected_at: "2026-01-01T00:00:00.000Z",
    identity: { id: "u-1", name: "ada@example.com" },
    last_error: "invalid_grant: token sk_live_0123456789 expired",
    reason: "Your key approval code 739201 was refused",
    scopes: [],
    service: "tasks",
    status: "needs_sign_in",
  });
  assert.deepEqual(decoded.reason, EARLIER);
  assert.deepEqual(decoded.last_error, EARLIER);
  assert.equal(fromSaying(decoded.reason).text, "unknown earlier failure");
});

test("a legacy record's prose is never shown, nor carried on when the account is renamed", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* legacy() {
      const { record } = yield* connect(provider, "main");
      yield* services.set("tasks", provider.service);
      yield* needsSignIn(record, "Tasks", say("said.generic"));
      // The record as connect wrote it before phrases: its reasons free text, no phrase beside them.
      const key = "tasks:main";
      const stored = Struct.omit(
        Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown))(
          yield* call(stateGet, { key, scope: "connect.accounts" })
        ),
        ["last_error_said", "reason_said"]
      );
      yield* call(stateSet, {
        key,
        scope: "connect.accounts",
        value: {
          ...stored,
          last_error: "invalid_grant: token sk_live_0123456789 expired",
          reason: "Your key approval code 739201 was refused",
        },
      });
      const shown = yield* getAccountLive.handler({
        account: "main",
        service: "tasks",
      });
      yield* renameAccountLive.handler({
        account: "main",
        service: "tasks",
        to: "personal",
      });
      const moved = yield* call(stateGet, {
        key: "tasks:personal",
        scope: "connect.accounts",
      });
      return { moved, shown };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { moved, shown } = exit.value;
  // Answers leave out a reason connect cannot say; the account's status still says it needs a person.
  assert.equal(shown.reason, undefined);
  assert.equal(shown.last_error, undefined);
  assert.equal(shown.status, "needs_sign_in");
  const renamed = world.events.find((event) => event.account === "personal");
  assert.equal(renamed?.reason, "unknown earlier failure");
  assert.ok(
    renamed?.message.endsWith("unknown earlier failure"),
    renamed?.message
  );
  // What the rename wrote back is the phrase and its sentence, not the prose it read.
  assert.deepEqual(
    Schema.decodeUnknownSync(
      Schema.Struct({ reason: Schema.Unknown, reason_said: Schema.Unknown })
    )(moved),
    { reason: "unknown earlier failure", reason_said: EARLIER }
  );
  for (const text of [JSON.stringify(moved), JSON.stringify(world.events)]) {
    assert.equal(text.includes("739201"), false, text);
    assert.equal(text.includes("sk_live"), false, text);
  }
});

test("a stored phrase naming something never registered says no name, in get, list, rename and its event", async () => {
  const PLANTED = "approval code 739201";
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* planted() {
      const { record } = yield* connect(provider, "main");
      yield* services.set("tasks", provider.service);
      yield* needsSignIn(record, "Tasks", say("said.generic"));
      const key = "tasks:main";
      const stored = Schema.decodeUnknownSync(
        Schema.Record(Schema.String, Schema.Unknown)
      )(yield* call(stateGet, { key, scope: "connect.accounts" }));
      // Written into connect's state by something other than connect, beside the sentences connect
      // wrote: a phrase whose name argument is text, which does not fit connect's table, and one
      // naming an id nothing is registered under.
      yield* call(stateSet, {
        key,
        scope: "connect.accounts",
        value: {
          ...stored,
          last_error_said: {
            args: { service: "approval-code-739201" },
            id: "service-owners.named",
          },
          reason_said: {
            args: { service: PLANTED },
            id: "service-owners.named",
          },
        },
      });
      const shown = yield* getAccountLive.handler({
        account: "main",
        service: "tasks",
      });
      const listed = yield* listAccountsLive.handler({});
      yield* renameAccountLive.handler({
        account: "main",
        service: "tasks",
        to: "personal",
      });
      return { listed, shown };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { listed, shown } = exit.value;
  // A stored phrase that does not fit is a reason connect cannot vouch for: left out of the answer.
  assert.equal(shown.reason, undefined);
  assert.equal(shown.last_error, "a service");
  for (const text of [
    JSON.stringify(shown),
    JSON.stringify(listed),
    JSON.stringify(world.events),
  ]) {
    assert.equal(text.includes("739201"), false, text);
  }
});

test("a stored phrase is said with the name registered now, read with the account even in a fresh process", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* fresh() {
      const { record } = yield* connect(provider, "main");
      yield* services.set("tasks", { ...provider.service, name: "Tasks" });
      yield* needsSignIn(
        record,
        "Tasks",
        say("service-owners.named", { service: nameOf({ id: "tasks" }) })
      );
      // A connect that has just started has read nothing of its registry yet.
      knowServices([]);
      const shown = yield* getAccountLive.handler({
        account: "main",
        service: "tasks",
      });
      knowServices([]);
      const listed = yield* listAccountsLive.handler({});
      return { listed, shown };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.shown.reason, "Tasks");
  assert.equal(exit.value.listed.accounts[0]?.reason, "Tasks");
});
