// An input asked for before a request needs it, and given for one person: it goes into a request for
// that person alone, once, and within the hour; and an earlier connect never finds it.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Option, Schema } from "effect";
import { call, CurrentInvocation, implement, serve } from "iii-effect";
import type { Recognition } from "iii-effect";
import { test } from "vitest";

import { storedAccount } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { askInput, inputChanged, request } from "../src/contracts.ts";
import type { OAuthService, ServiceInput } from "../src/contracts.ts";
import {
  listAccountsLive,
  removeAccountLive,
  requestLive,
} from "../src/functions.ts";
import { askInputLive } from "../src/input-ask.ts";
import { removeInputLive, setInputLive } from "../src/input-functions.ts";
import { aheadSecret, inputSecret } from "../src/input-names.ts";
import { dropPast, sweepAhead } from "../src/input-over.ts";
import { inputFor } from "../src/inputs-ahead.ts";
import { whyNotInputs } from "../src/inputs.ts";
import { registerServiceLive } from "../src/services.ts";
import { OldAccountRecord } from "./fixtures/stored-333cef97.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const FOR_BO = "the-password-for-bo-01";
const FOR_ADA = "the-password-for-ada-1";
const BO = { id: "1002", name: "Bo Lee (bo@example.com)" };
const ADA = { id: "1001", name: "Ada Lovelace (ada@example.com)" };
const KEPT = aheadSecret("tasks", "main", "password");
const PATH = "/api/body";

const password: ServiceInput = {
  fills: [{ path: PATH, pointers: ["/password"] }],
  for_whom: true,
  kind: "text",
  label: "New password",
  name: "password",
  once: true,
};
const certificate: ServiceInput = {
  fills: [{ path: PATH, pointers: ["/certificate"] }],
  kind: "text",
  label: "Your certificate",
  name: "certificate",
  once: true,
};
/** The stand-in service, with a password that is for one person and a certificate for nobody. */
const tasks: OAuthService = {
  ...provider.service,
  api: { ...provider.service.api, inputs: [password, certificate] },
};

/** Runs `effect` as if `worker` called it. */
const as =
  (worker: string, recognised: Recognition = "recognised") =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "test",
      invocationId: "test",
      recognised: Effect.succeed(recognised),
      within: undefined,
    });

const world = () => {
  const told: (typeof inputChanged.input.Type)["status"][] = [];
  const made = makeWorld({ caller: { worker: "connect" } });
  const live = serve(
    requestLive,
    // What connect tells an open page of an input.
    implement(inputChanged, ({ status }) =>
      Effect.sync(() => {
        told.push(status);
        return {};
      })
    )
  ).pipe(Layer.provideMerge(made.layer));
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof live>>
  ) => {
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* ready() {
        yield* registerServiceLive.handler(tasks).pipe(as("tasks"));
        yield* connect(provider, "main", tasks);
        return yield* effect;
      }).pipe(Effect.provide(live))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  return { made, run, told };
};

const main = { account: "main", service: "tasks" };
const record = Effect.flatMap(storedAccount(main), Effect.fromOption);

const ask = (
  whom: typeof BO | undefined,
  more: { readonly input?: string; readonly refused?: true } = {}
) =>
  askInputLive
    .handler({
      ...main,
      input: "password",
      ...(whom !== undefined && { for: whom }),
      ...more,
    })
    .pipe(as("tasks"));

/** The person gives it on the page, which showed whom it is for. */
const give = (text: string, for_id?: string, input = "password") =>
  setInputLive.handler({
    ...main,
    input,
    text,
    ...(for_id !== undefined && { for_id }),
  });

const send = (body: typeof request.input.Type.body) =>
  call(request, { ...main, body, method: "POST", path: PATH });

/** What the account's row on the page is told. */
const shown = listAccountsLive
  .handler({ service: "tasks" })
  .pipe(Effect.map(({ accounts: [row] }) => row?.inputs_ahead ?? []));

const saidNo = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? String(exit.cause) : "";
const posted = (before: number) =>
  provider.apiCalls.slice(before).filter((each) => each.startsWith("POST"));

/** The account as if this much of the hour were over. */
const anHourLater = (made: ReturnType<typeof world>["made"]) =>
  Effect.sync(() => {
    made.changeAccount("tasks", "main", (stored) => ({
      ...stored,
      inputs_ahead: (stored.inputs_ahead ?? []).map((each) => ({
        ...each,
        until: new Date(0).toISOString(),
      })),
    }));
  });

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
  assert.deepEqual(posted(before), [`POST ${PATH}`]);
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
        send({ password: inputFor("password", ADA.id) })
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

test("whom it is for is one line that reads as it is written", () => {
  const isTaken = Schema.is(askInput.input);
  const asked = { ...main, for: BO, input: "password" };
  assert.ok(isTaken(asked));
  // Persian joins letters with one that shows nothing.
  assert.ok(
    isTaken({ ...asked, for: { ...BO, name: "\u0645\u06CC\u200C\u062E" } })
  );
  for (const name of [
    "",
    "Bo\nLee",
    "\u202Eada",
    "\u2066ada",
    "a".repeat(321),
  ]) {
    assert.ok(!isTaken({ ...asked, for: { ...BO, name } }));
  }
  for (const id of ["", "a b", "1/2", "1:2"]) {
    assert.ok(!isTaken({ ...asked, for: { ...BO, id } }));
  }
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

test("at start a value no account names is deleted, and one that is named stays", async () => {
  const { made, run } = world();
  const orphan = aheadSecret("tasks", "gone", "password");
  await run(
    Effect.gen(function* start() {
      yield* ask(BO);
      yield* give(FOR_BO, BO.id);
      made.secrets.set(orphan, "left by an earlier connect");
      yield* sweepAhead(0);
    })
  );
  assert.equal(made.secrets.has(orphan), false);
  assert.ok(made.secrets.has(KEPT));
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
