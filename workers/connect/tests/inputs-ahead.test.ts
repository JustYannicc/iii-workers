// An input asked for before a request needs it, and given for one person: it goes into a request for
// that person alone, once, and within the hour; and an earlier connect never finds it.
import assert from "node:assert/strict";

import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { stateTake } from "iii-effect/state";
import { test } from "vitest";

import { keyOf } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { request } from "../src/contracts.ts";
import type { OAuthService, ServiceInput } from "../src/contracts.ts";
import { listAccountsLive, removeAccountLive } from "../src/functions.ts";
import { askInputLive } from "../src/input-ask.ts";
import { removeInputLive } from "../src/input-functions.ts";
import { inputSecret } from "../src/input-names.ts";
import { dropPast } from "../src/input-over.ts";
import {
  inputFor,
  isNotGivenFor,
  keptFor,
  whyNotWhom,
} from "../src/inputs-ahead.ts";
import { fillInputs, takeOnce, whyNotInputs } from "../src/inputs.ts";
import { OldAccountRecord } from "./fixtures/stored-333cef97.ts";
import {
  ADA,
  anHourLater,
  as,
  ask,
  BO,
  FOR_ADA,
  FOR_BO,
  give,
  KEPT,
  main,
  NEW,
  password,
  posted,
  provider,
  record,
  saidNo,
  send,
  shown,
  tasks,
  world,
} from "./inputs-ahead-world.ts";

/** A request that makes a user. */
const make = (body: typeof request.input.Type.body) =>
  call(request, { ...main, body, method: "POST", path: NEW });

test("what is asked for one person is given for them, and goes into the one request that names them", async () => {
  const { made, run, told } = world();
  const before = provider.apiCalls.length;
  const seen = await run(
    Effect.gen(function* whole() {
      const asked = yield* ask(BO);
      const asking = yield* shown;
      yield* give(FOR_BO, BO.id);
      const given = yield* ask(BO);
      const kept = yield* shown;
      const answer = yield* send({ password: inputFor("password", BO.id) });
      return { after: yield* record, answer, asked, asking, given, kept };
    })
  );
  assert.equal(seen.asked.status, "asked");
  assert.deepEqual(
    seen.asking.map(({ until: _until, ...each }) => each),
    [{ for: BO, input: "tasks:password" }]
  );
  assert.equal(seen.given.status, "given");
  assert.deepEqual(
    seen.kept.map(({ until: _until, ...each }) => each),
    [{ for: BO, given: true, input: "tasks:password" }]
  );
  assert.equal(seen.answer.status, 200);
  assert.deepEqual(posted(before), [`POST /api/users/${BO.id}`]);
  // The value went, and neither it nor whom it was for is left.
  assert.match(JSON.stringify(seen.answer.body), /withheld/u);
  assert.equal(seen.after.inputs_ahead, undefined);
  assert.equal(made.secrets.has(KEPT), false);
  assert.deepEqual(told, ["asked", "given", "not_given"]);
});

test("an ask and what is given each stand for an hour, counted from when it was asked or given", async () => {
  const { run } = world();
  const HOUR = 60 * 60 * 1000;
  const [asked, given] = await run(
    Effect.gen(function* hours() {
      const from = Date.now();
      const first = yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      const second = yield* ask(BO);
      return [first, second].map(
        ({ until }) => Date.parse(until ?? "") - from - HOUR
      );
    })
  );
  assert.ok(asked !== undefined && asked >= 0 && asked < 30_000);
  assert.ok(given !== undefined && given >= asked && given < 30_000);
});

test("what is given for one person goes to no other, and stays for them", async () => {
  const { made, run } = world();
  const before = provider.apiCalls.length;
  const seen = await run(
    Effect.gen(function* another() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      const refused = yield* Effect.exit(
        send({ password: inputFor("password", ADA.id) }, ADA.id)
      );
      return { after: yield* record, refused };
    })
  );
  assert.match(saidNo(seen.refused), /RequestRefused.*for somebody else/u);
  assert.deepEqual(posted(before), []);
  assert.equal(seen.after.inputs_ahead?.[0]?.given, true);
  assert.equal(made.secrets.get(KEPT)?.includes(FOR_BO), true);
});

test("a secret that names somebody else is not sent, whatever the account says", async () => {
  const { made, run } = world();
  const before = provider.apiCalls.length;
  const refused = await run(
    Effect.gen(function* mixed() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      made.secrets.set(KEPT, JSON.stringify({ for: ADA.id, value: FOR_ADA }));
      return yield* Effect.exit(
        send({ password: inputFor("password", BO.id) })
      );
    })
  );
  assert.match(saidNo(refused), /RequestRefused/u);
  assert.deepEqual(posted(before), []);
});

test("a second ask for somebody else changes nothing, and says for whom it is", async () => {
  const { run } = world();
  const seen = await run(
    Effect.gen(function* two() {
      yield* ask(BO);
      const whileAsked = yield* ask(ADA);
      yield* give(FOR_BO, BO.id);
      const whileGiven = yield* ask(ADA);
      return { kept: yield* shown, whileAsked, whileGiven };
    })
  );
  for (const taken of [seen.whileAsked, seen.whileGiven]) {
    assert.equal(taken.status, "taken");
    assert.equal(taken.for_id, BO.id);
  }
  assert.deepEqual(seen.kept[0]?.for, BO);
});

test("a request before anything is given is refused unsent, and asks the person for nothing", async () => {
  const { run } = world();
  const before = provider.apiCalls.length;
  const seen = await run(
    Effect.gen(function* early() {
      const never = yield* Effect.exit(
        send({ password: inputFor("password", BO.id) })
      );
      yield* ask(BO);
      const unanswered = yield* Effect.exit(
        send({ password: inputFor("password", BO.id) })
      );
      return { after: yield* record, never, unanswered };
    })
  );
  for (const refused of [seen.never, seen.unanswered]) {
    assert.match(saidNo(refused), /not given for this one: ask for it first/u);
  }
  assert.deepEqual(posted(before), []);
  assert.equal(seen.after.inputs_asked, undefined);
});

test("a value left in the store is not sent while the person is only asked", async () => {
  const { made, run } = world();
  const before = provider.apiCalls.length;
  const refused = await run(
    Effect.gen(function* left() {
      yield* ask(BO);
      // As one whose hour was over and that the store could not delete then.
      made.secrets.set(KEPT, JSON.stringify({ for: BO.id, value: FOR_BO }));
      return yield* Effect.exit(
        send({ password: inputFor("password", BO.id) })
      );
    })
  );
  assert.match(saidNo(refused), /not given for this one: ask for it first/u);
  assert.deepEqual(posted(before), []);
});

test("whom an input is for is said for one that is for one person, and for no other", async () => {
  const { run } = world();
  const before = provider.apiCalls.length;
  const seen = await run(
    Effect.gen(function* unsaid() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      yield* give("the-certificate-01234", undefined, "certificate");
      const answers = {
        asks: [
          yield* Effect.exit(ask(undefined)),
          yield* Effect.exit(ask(BO, { input: "certificate" })),
        ],
        sent: [
          yield* Effect.exit(send({ password: { $input: "password" } })),
          yield* Effect.exit(
            send({ certificate: inputFor("certificate", BO.id) })
          ),
        ],
      };
      return { ...answers, after: yield* record };
    })
  );
  for (const refused of seen.asks) {
    assert.match(saidNo(refused), /InputRefused/u);
  }
  const [unsaidOne, saidOfNobody] = seen.sent.map(saidNo);
  assert.match(unsaidOne ?? "", /for one person, and it is not said for whom/u);
  assert.match(
    saidOfNobody ?? "",
    /not for one person, and it is said for whom/u
  );
  // Nor is the person asked for it, since the request does not say for whom.
  assert.equal(seen.after.inputs_asked, undefined);
  assert.deepEqual(posted(before), []);
});

test("the page gives only for whom it showed, while that is still asked for", async () => {
  const { made, run } = world();
  const refused = await run(
    Effect.gen(function* late() {
      const never = yield* Effect.exit(give(FOR_BO, BO.id));
      yield* ask(BO);
      const forAnother = yield* Effect.exit(give(FOR_BO, ADA.id));
      const forNobody = yield* Effect.exit(give(FOR_BO));
      yield* anHourLater(made);
      const over = yield* Effect.exit(give(FOR_BO, BO.id));
      return [never, forAnother, forNobody, over];
    })
  );
  for (const each of refused) {
    assert.match(saidNo(each), /InputRefused.*not asked for any more/u);
  }
  assert.equal(made.secrets.has(KEPT), false);
});

test("an hour after it was given it goes into no request, is shown nowhere, and is deleted", async () => {
  const { made, run, told } = world();
  const before = provider.apiCalls.length;
  const seen = await run(
    Effect.gen(function* over() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      yield* anHourLater(made);
      const refused = yield* Effect.exit(
        send({ password: inputFor("password", BO.id) })
      );
      const row = yield* shown;
      yield* dropPast(yield* record);
      const stored = yield* record;
      return { next: yield* ask(ADA), refused, row, stored };
    })
  );
  assert.match(saidNo(seen.refused), /RequestRefused/u);
  assert.deepEqual(posted(before), []);
  assert.deepEqual(seen.row, []);
  assert.equal(seen.stored.inputs_ahead, undefined);
  assert.equal(made.secrets.has(KEPT), false);
  assert.equal(seen.next.status, "asked");
  assert.deepEqual(told, ["asked", "given", "not_given", "asked"]);
});

test("asking for somebody else after the hour leaves nothing of the value before", async () => {
  const { made, run } = world();
  const next = await run(
    Effect.gen(function* after() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      yield* anHourLater(made);
      return yield* ask(ADA);
    })
  );
  assert.equal(next.status, "asked");
  assert.equal(made.secrets.has(KEPT), false);
});

/** Why whom it is for is not taken; nothing when it is. */
const whyWrong = (whom: Partial<typeof BO>) =>
  whyNotWhom(true, { ...BO, ...whom })?.text ?? "";

test("whatever a service may use as an id is taken, and a name that reads as it is written", () => {
  const ids = [
    "o'brien@example.com",
    "b\u00FCro@example.com",
    "1:2",
    "a b",
    "org/7",
    "cn=Bo,dc=example",
    "\u738B",
    "a".repeat(512),
  ];
  assert.deepEqual(
    ids.filter((id) => whyWrong({ id }) !== ""),
    []
  );
  for (const id of ["", "a\nb", "a".repeat(513)]) {
    assert.match(whyWrong({ id }), /an id of 1 to 512 characters/u);
  }
  const names = [
    // Persian joins letters with one that shows nothing.
    "\u0645\u06CC\u200C\u062E",
    // A Japanese name with a variant of its first letter.
    "\u8FBB\u{E0100}",
    "Sean O'Brien \u2764\uFE0F (o'brien@example.com)",
  ];
  assert.deepEqual(
    names.filter((name) => whyWrong({ name }) !== ""),
    []
  );
  for (const name of [
    "",
    "Bo\nLee",
    "Bo\u2028Lee",
    "\u202Eada",
    "\u2066ada",
    "\u061Cada",
    "a\u200Bda",
    "\uFEFFada",
    "ada\u{E0041}",
    "\u3164",
    "   ",
    "()",
    "a".repeat(321),
  ]) {
    assert.match(whyWrong({ name }), /a name of 1 to 320 characters/u);
  }
});

test("a worker is told what is wrong with whom it asks for", async () => {
  const { run } = world();
  const seen = await run(
    Effect.gen(function* wrong() {
      const irish = { ...BO, id: "o'brien@example.com" };
      return {
        id: yield* Effect.exit(ask({ ...BO, id: "" })),
        name: yield* Effect.exit(ask({ ...BO, name: "\u200B" })),
        taken: (yield* ask(irish)).status,
      };
    })
  );
  assert.equal(seen.taken, "asked");
  assert.match(saidNo(seen.id), /InputRefused.*needs an id/u);
  assert.match(saidNo(seen.name), /InputRefused.*needs a name/u);
});

test("what is given for one goes into no request that is about another", async () => {
  const { made, run } = world();
  const before = provider.apiCalls.length;
  const mine = { password: inputFor("password", BO.id) };
  const seen = await run(
    Effect.gen(function* mixed() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      const refused = [
        yield* Effect.exit(send(mine, ADA.id)),
        // The address of the same person is not the id it was asked for with.
        yield* Effect.exit(send(mine, "bo@example.com")),
        // One that is only being made is named by the body.
        yield* Effect.exit(make({ ...mine, primaryEmail: ADA.id })),
        yield* Effect.exit(make({ ...mine, user: BO.id })),
        yield* Effect.exit(make({ ...mine, primaryEmail: { id: BO.id } })),
      ];
      return { after: yield* record, refused };
    })
  );
  for (const each of seen.refused) {
    assert.match(saidNo(each), /RequestRefused.*the request is for another/u);
  }
  assert.deepEqual(posted(before), []);
  assert.equal(seen.after.inputs_ahead?.[0]?.given, true);
  assert.ok(made.secrets.has(KEPT));
});

test("one who is only being made is given a password by their new address", async () => {
  const { made, run } = world();
  const before = provider.apiCalls.length;
  const id = "o'brien@example.com";
  const answer = await run(
    Effect.gen(function* first() {
      yield* ask({ id, name: `Sean O'Brien (${id})` });
      yield* give(FOR_BO, id);
      return yield* make({
        password: inputFor("password", id),
        primaryEmail: id,
      });
    })
  );
  assert.equal(answer.status, 200);
  assert.deepEqual(posted(before), [`POST ${NEW}`]);
  assert.equal(made.secrets.has(KEPT), false);
});

test("letting go of what is over leaves what is not", async () => {
  const { made, run } = world();
  const after = await run(
    Effect.gen(function* early() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      yield* dropPast(yield* record);
      return yield* record;
    })
  );
  assert.equal(after.inputs_ahead?.length, 1);
  assert.ok(made.secrets.has(KEPT));
});

test("only the worker that registered the service asks", async () => {
  const { run } = world();
  const seen = await run(
    Effect.gen(function* others() {
      const asked = { ...main, for: BO, input: "password" };
      return {
        after: yield* record,
        refused: [
          yield* Effect.exit(
            askInputLive.handler(asked).pipe(as("another-worker"))
          ),
          // One the engine does not recognise by that name, such as an agent's session.
          yield* Effect.exit(
            askInputLive.handler(asked).pipe(as("tasks", "elsewhere"))
          ),
        ],
      };
    })
  );
  for (const refused of seen.refused) {
    assert.match(saidNo(refused), /NotOwner/u);
  }
  assert.equal(seen.after.inputs_ahead, undefined);
});

test("whom it is for is told to the page alone", async () => {
  const { run } = world();
  const seen = await run(
    Effect.gen(function* told() {
      yield* ask(BO);
      return {
        elsewhere: yield* listAccountsLive
          .handler({ service: "tasks" })
          .pipe(as("another-worker")),
        page: yield* shown,
      };
    })
  );
  assert.equal(seen.page.length, 1);
  assert.doesNotMatch(JSON.stringify(seen.elsewhere), /inputs_ahead|Bo Lee/u);
});

/** The person stops the asking alone, or deletes what they gave. */
const stop = (how: "asking" | "all") =>
  removeInputLive.handler({
    ...main,
    input: "password",
    ...(how === "asking" && { asked_only: true as const }),
  });

test("the person stops the asking, or deletes what they gave", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* stopping() {
      yield* ask(BO);
      yield* stop("asking");
      const stopped = yield* shown;
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      // Given in the meantime: only the asking stops.
      yield* stop("asking");
      const kept = yield* shown;
      yield* stop("all");
      return { deleted: yield* shown, kept, stopped };
    })
  );
  assert.deepEqual(seen.stopped, []);
  assert.equal(seen.kept.length, 1);
  assert.deepEqual(seen.deleted, []);
  assert.equal(made.secrets.has(KEPT), false);
});

test("it goes with the account", async () => {
  const { made, run } = world();
  await run(
    Effect.gen(function* removed() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      assert.ok(made.secrets.has(KEPT));
      yield* removeAccountLive.handler(main);
    })
  );
  assert.equal(made.secrets.has(KEPT), false);
});

test("any other input can be asked for ahead as well, and is kept as it always is", async () => {
  const { run } = world();
  const seen = await run(
    Effect.gen(function* plain() {
      const asked = yield* ask(undefined, {
        input: "certificate",
        refused: true,
      });
      const asking = yield* shown;
      yield* give("the-certificate-01234", undefined, "certificate");
      const given = yield* ask(undefined, { input: "certificate" });
      return { after: yield* record, asked, asking, given };
    })
  );
  assert.equal(seen.asked.status, "asked");
  assert.equal(seen.asking[0]?.refused, true);
  assert.equal(seen.given.status, "given");
  assert.deepEqual(seen.after.inputs, ["tasks:certificate"]);
  assert.equal(seen.after.inputs_ahead, undefined);
});

test("that the service refused the last one is said until another is given", async () => {
  const { run } = world();
  const seen = await run(
    Effect.gen(function* refused() {
      yield* ask(BO, { refused: true });
      yield* ask(BO);
      const asking = yield* shown;
      yield* give(FOR_BO, BO.id);
      return { asking, kept: yield* shown };
    })
  );
  assert.equal(seen.asking[0]?.refused, true);
  assert.equal(seen.kept[0]?.refused, undefined);
});

test("an earlier connect does not find it: it says the input is not given, and has no secret of that name", async () => {
  const { made, run } = world();
  const stored: AccountRecord = await run(
    Effect.gen(function* earlier() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      return yield* record;
    })
  );
  const old = Schema.decodeUnknownOption(OldAccountRecord)(stored);
  assert.ok(Option.isSome(old), "the older connect drops the account");
  assert.deepEqual(old.value.inputs ?? [], []);
  assert.equal(
    made.secrets.has(inputSecret("tasks", "main", "password")),
    false
  );
  // It knows inputs by their bare names alone, so the marker names none there.
  assert.notEqual(inputFor("password", BO.id).$input, "password");
});

/** Why a description with this input alone is refused; nothing when it is not. */
const why = (
  input: ServiceInput,
  captures: NonNullable<OAuthService["api"]["captures"]> = []
) =>
  whyNotInputs({ ...tasks, api: { ...tasks.api, captures, inputs: [input] } })
    ?.text ?? "";

test("an input for one person goes with one request, is never always needed, and comes from no answer", () => {
  const { once: _once, ...lasting } = password;
  assert.equal(why(password), "");
  assert.match(why(lasting), /goes with one request/u);
  assert.match(why({ ...password, needed: "always" }), /not always needed/u);
  assert.match(
    why(password, [{ field: "token", input: "password", path: "/api/mint" }]),
    /api\.captures/u
  );
});

test("an input for one person says at each path where the request names them, and no other does", () => {
  const { for_whom: _forWhom, ...forNobody } = password;
  const at = (path: string, whom?: string) =>
    why({
      ...password,
      fills: [
        { path, pointers: ["/password"], ...(whom !== undefined && { whom }) },
      ],
    });
  assert.equal(at("/users/{user}", "user"), "");
  assert.equal(at("/users", "/primaryEmail"), "");
  assert.match(at("/users/{user}"), /says at each path/u);
  assert.match(why(forNobody), /no other input does/u);
  for (const wrong of [
    at("/users/{user}", "person"),
    // The path says who is changed: a field in the body may say what they become.
    at("/users/{user}", "/primaryEmail"),
    at("/users", "user"),
    at("/users", "/password"),
  ]) {
    assert.match(wrong, /is a parameter of that path/u);
  }
});

/** Another connect has the account ask for Ada, or give for her, in place of what stood there for Bo. */
const forAdaNow = (
  { elsewhere, made }: ReturnType<typeof world>,
  isGiven: boolean
) => {
  elsewhere.onWrite = () => {
    made.changeAccount("tasks", "main", (stored) => ({
      ...stored,
      inputs_ahead: (stored.inputs_ahead ?? []).map(
        ({ given: _given, ...each }) => ({
          ...each,
          for: ADA,
          ...(isGiven && { given: true as const }),
        })
      ),
    }));
  };
};

test("a request about one does not take off the account what another connect was just given for somebody else", async () => {
  const at = world();
  const calls = await at.run(
    Effect.gen(function* taken() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      const before = provider.apiCalls.length;
      forAdaNow(at, true);
      const sent = yield* Effect.exit(
        send({ password: inputFor("password", BO.id) })
      );
      return { posted: posted(before), row: yield* record, sent };
    })
  );
  assert.match(saidNo(calls.sent), /another request took it/u);
  assert.deepEqual(calls.posted, []);
  assert.deepEqual(
    calls.row.inputs_ahead?.map(({ for: whom, given }) => [whom?.id, given]),
    [[ADA.id, true]]
  );
});

/** What a request about Bo is refused with when this happens between its reading the value and leaving. */
const leavesAfter = async (
  meanwhile: (at: ReturnType<typeof world>) => Effect.Effect<unknown, unknown>
) => {
  const at = world();
  return await at.run(
    Effect.gen(function* leaving() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      const before = yield* record;
      const { once } = yield* fillInputs(tasks, before, {
        body: { password: inputFor("password", BO.id) },
        params: { user: BO.id },
        path: "/api/users/{user}",
      });
      yield* meanwhile(at);
      return yield* Effect.flip(takeOnce(tasks, before, once));
    })
  );
};

test("one given again for the same person since it was read does not leave, and that is said", async () => {
  const refused = await leavesAfter(({ made }) =>
    Effect.sync(() => {
      made.secrets.set(KEPT, keptFor(BO.id, "another-password-01"));
    })
  );
  assert.match(refused.reason, /given again just before\. Ask for it again/u);
  assert.ok(isNotGivenFor(refused.said));
});

test("the same is said where the account is gone by then", async () => {
  const refused = await leavesAfter(({ state }) =>
    Effect.sync(() =>
      state(stateTake.id, {
        key: keyOf("tasks", "main"),
        scope: "connect.accounts",
      })
    )
  );
  assert.match(refused.reason, /not there any more/u);
  assert.ok(isNotGivenFor(refused.said));
});

test("an account made again under the name just then is asked for nothing", async () => {
  const at = world();
  const seen = await at.run(
    Effect.gen(function* again() {
      at.elsewhere.onWrite = () => {
        at.made.changeAccount("tasks", "main", (stored) => ({
          ...stored,
          account_id: "another-one",
        }));
      };
      const asked = yield* Effect.exit(ask(BO));
      return { asked, row: yield* record };
    })
  );
  assert.match(saidNo(seen.asked), /ServiceUnavailable/u);
  assert.equal(seen.row.account_id, "another-one");
  assert.equal(seen.row.inputs_ahead, undefined);
});

test("what is given for one is not kept where another connect asks for somebody else by then", async () => {
  const at = world();
  const seen = await at.run(
    Effect.gen(function* given() {
      yield* ask(BO);
      forAdaNow(at, false);
      const gave = yield* Effect.exit(give(FOR_BO, BO.id));
      return { gave, row: yield* record };
    })
  );
  assert.match(saidNo(seen.gave), /ServiceUnavailable/u);
  assert.deepEqual(
    seen.row.inputs_ahead?.map(({ for: whom, given }) => [whom?.id, given]),
    [[ADA.id, undefined]]
  );
  assert.equal(at.made.secrets.has(KEPT), false);
});

/** What the page asks connect to do about the one it showed. */
const removeFor = (for_id: string, more: { readonly asked_only?: true } = {}) =>
  removeInputLive.handler({ ...main, ...more, for_id, input: "password" });

for (const [what, more] of [
  ["Delete", {}],
  ["Stop asking", { asked_only: true as const }],
] as const) {
  test(`${what} meant for one person changes nothing once it is another's`, async () => {
    const at = world();
    const seen = await at.run(
      Effect.gen(function* passedOn() {
        yield* ask(ADA);
        if (what === "Delete") {
          yield* give(FOR_ADA, ADA.id);
        }
        const before = yield* record;
        const told = at.told.length;
        const refused = yield* Effect.exit(removeFor(BO.id, more));
        const after = yield* record;
        const said = at.told.length - told;
        const kept = at.made.secrets.has(KEPT);
        yield* removeFor(ADA.id, more);
        return { after, before, gone: yield* record, kept, refused, said };
      })
    );
    assert.match(saidNo(seen.refused), /InputRefused.*for somebody else/u);
    assert.deepEqual(seen.after, seen.before);
    assert.equal(seen.kept, what === "Delete");
    assert.equal(seen.said, 0);
    // The same for the very one it is for goes through.
    assert.equal(seen.gone.inputs_ahead, undefined);
    assert.equal(at.made.secrets.has(KEPT), false);
  });
}
