// A request refused because an input it carries is not given: the account keeps what was asked for,
// by the path its service declared, so the Connections page can ask the person then and not before;
// and it goes once the person gives it or says not now.
import assert from "node:assert/strict";

import { Effect, Exit, Fiber, Layer, Option, Schema } from "effect";
import { call, implement, serve } from "iii-effect";
import { stateSwap } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import {
  AccountRecord,
  keepingInputs,
  publicAccount,
  services,
  storedAccount,
} from "../src/accounts.ts";
import { recover } from "../src/check.ts";
import { inputChanged, request } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import {
  removeAccountLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { removeInputLive, setInputLive } from "../src/input-functions.ts";
import { afterAnswer, fillInputs, inputSecret } from "../src/inputs.ts";
import { listServicesLive } from "../src/services.ts";
import { tokenName } from "../src/token-store.ts";
import { OldAccountRecord, OldService } from "./fixtures/stored-333cef97.ts";
import { connect, inScope, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

/** The stand-in service: a certificate and its password, both for one upload, and one it needs. */
const tasks: OAuthService = {
  ...provider.service,
  api: {
    ...provider.service.api,
    inputs: [
      {
        fills: [
          {
            doing: "add a certificate",
            path: "/api/body",
            pointers: ["/certificate"],
          },
        ],
        kind: "text",
        label: "Your certificate",
        name: "certificate",
        purpose: "Only for signed mail.",
      },
      {
        fills: [{ path: "/api/body", pointers: ["/password"] }],
        kind: "text",
        label: "Its password",
        name: "password",
      },
      {
        fills: [{ path: "/api/reflect", pointers: ["/pin"] }],
        kind: "text",
        label: "Your PIN",
        name: "pin",
        needed: "always",
      },
      {
        fills: [{ path: "/api/body", pointers: ["/code"] }],
        kind: "text",
        label: "A code",
        name: "code",
        once: true,
      },
    ],
  },
};

const CERTIFICATE = { $input: "certificate" };
const PASSWORD = { $input: "password" };

/** What another writer does between two of connect's own steps. */
interface Meanwhile {
  run: (() => void) | undefined;
}

const world = () => {
  const told: (typeof inputChanged.input.Type)[] = [];
  /** Runs once, as the next change of a stored account reaches the state worker. */
  const meanwhile: Meanwhile = { run: undefined };
  const logged: string[] = [];
  const onLog = (_level: string, message: string) => {
    logged.push(message);
  };
  const made = makeWorld(
    { caller: { worker: "connect" }, onLog },
    ({ functionId, payload }, proceed) =>
      Effect.suspend(() => {
        const { run: first } = meanwhile;
        if (
          first !== undefined &&
          functionId === stateSwap.id &&
          inScope("connect.accounts")(payload)
        ) {
          meanwhile.run = undefined;
          first();
        }
        return proceed;
      })
  );
  const live = serve(
    requestLive,
    implement(inputChanged, (event) =>
      Effect.sync(() => {
        told.push(event);
        return {};
      })
    )
  ).pipe(Layer.provideMerge(made.layer));
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof live>>
  ) => {
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* ready() {
        yield* services.set(tasks.id, tasks);
        yield* connect(provider, "main", tasks);
        return yield* effect;
      }).pipe(Effect.provide(live))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  return { logged, made, meanwhile, run, told };
};

const send = (body: typeof request.input.Type.body) =>
  call(request, {
    body,
    method: "POST",
    path: "/api/body",
    service: "tasks",
  }).pipe(Effect.flip);

const record = storedAccount({ account: "main", service: "tasks" }).pipe(
  Effect.map(Option.getOrThrow)
);

/** What the page is told the account was asked for. */
const asked = record.pipe(
  Effect.flatMap(publicAccount),
  Effect.map((account) => account.inputs_asked)
);

const give = (input: string, text: string) =>
  setInputLive.handler({ account: "main", input, service: "tasks", text });

test("nothing is asked of a connected account until a request is refused for want of an input, then all it lacks, once", async () => {
  const { run, told } = world();
  const seen = await run(
    Effect.gen(function* refusedTwice() {
      const before = yield* asked;
      const refusal = yield* send({
        certificate: CERTIFICATE,
        password: PASSWORD,
      });
      const after = yield* asked;
      yield* send({ certificate: CERTIFICATE, password: PASSWORD });
      return { after, before, refusal };
    })
  );
  assert.equal(seen.before, undefined);
  assert.equal(seen.refusal._tag, "RequestRefused");
  assert.match(seen.refusal.message, /Connections page/u);
  assert.deepEqual(seen.after, [
    { doing: "add a certificate", input: "tasks:certificate" },
    { input: "tasks:password" },
  ]);
  // Refused again for the same: said once.
  assert.deepEqual(
    told.map(({ input, status }) => [input, status]),
    [
      ["certificate", "asked"],
      ["password", "asked"],
    ]
  );
});

test("a marker the caller put where no input goes asks the person for nothing", async () => {
  const { run, told } = world();
  const seen = await run(
    send({ note: CERTIFICATE }).pipe(Effect.andThen(asked))
  );
  assert.equal(seen, undefined);
  assert.deepEqual(told, []);
});

test("an input given is asked for no longer, and the request then carries it", async () => {
  const { run, told } = world();
  const seen = await run(
    Effect.gen(function* given() {
      yield* send({ certificate: CERTIFICATE });
      yield* give("certificate", "the-certificate-0123456789");
      const left = yield* asked;
      const answer = yield* call(request, {
        body: { certificate: CERTIFICATE },
        method: "POST",
        path: "/api/body",
        service: "tasks",
      });
      return { answer, left };
    })
  );
  assert.equal(seen.left, undefined);
  assert.equal(seen.answer.status, 200);
  assert.deepEqual(
    told.map(({ status }) => status),
    ["asked", "given"]
  );
});

test("an input given while the request was on its way is not asked for", async () => {
  const { run, told } = world();
  const seen = await run(
    Effect.gen(function* meanwhile() {
      const before = yield* record;
      yield* give("certificate", "the-certificate-0123456789");
      const refusal = yield* fillInputs(tasks, before, {
        body: { certificate: CERTIFICATE },
        path: "/api/body",
      }).pipe(Effect.flip);
      return { left: yield* asked, refusal };
    })
  );
  assert.equal(seen.refusal._tag, "RequestRefused");
  assert.equal(seen.left, undefined);
  assert.deepEqual(
    told.map(({ input, status }) => [input, status]),
    [["certificate", "given"]]
  );
});

test("of two inputs a request lacks, one given meanwhile is neither asked for nor said to be", async () => {
  const { run, told } = world();
  const seen = await run(
    Effect.gen(function* oneMeanwhile() {
      const before = yield* record;
      yield* give("certificate", "the-certificate-0123456789");
      yield* fillInputs(tasks, before, {
        body: { certificate: CERTIFICATE, password: PASSWORD },
        path: "/api/body",
      }).pipe(Effect.flip);
      return yield* asked;
    })
  );
  assert.deepEqual(seen, [{ input: "tasks:password" }]);
  assert.deepEqual(
    told.map(({ input, status }) => [input, status]),
    [
      ["certificate", "given"],
      ["password", "asked"],
    ]
  );
});

test("an account made again under the name is not asked for what the one before it lacked", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* madeAgain() {
      const before = yield* record;
      made.changeAccount("tasks", "main", (stored) => ({
        ...stored,
        account_id: "another-account",
      }));
      yield* fillInputs(tasks, before, {
        body: { certificate: CERTIFICATE },
        path: "/api/body",
      }).pipe(Effect.flip);
      return yield* asked;
    })
  );
  assert.equal(seen, undefined);
});

test("a value given as its account goes is refused and not left in the store", async () => {
  const { made, run, told } = world();
  const name = inputSecret("tasks", "main", "certificate");
  const exit = await run(
    Effect.gen(function* removedMeanwhile() {
      made.afterWrite = (written) => {
        if (written === name) {
          made.changeAccount("tasks", "main", (): undefined => undefined);
        }
      };
      return yield* give("certificate", "the-certificate-0123456789").pipe(
        Effect.exit
      );
    })
  );
  assert.ok(Exit.isFailure(exit));
  assert.equal(made.secrets.has(name), false);
  assert.deepEqual(told, []);
});

test("an input kept for another worker only is replaced when the person gives it again", async () => {
  const { made, run } = world();
  const name = inputSecret("tasks", "main", "certificate");
  await run(
    Effect.gen(function* takenAway() {
      yield* give("certificate", "the-first-0123456789");
      made.forbidden.add(name);
      made.afterRemove = () => {
        made.forbidden.delete(name);
      };
      yield* give("certificate", "the-second-0123456789");
    })
  );
  assert.equal(made.secrets.get(name), "the-second-0123456789");
  assert.deepEqual(made.readersOf.get(name), []);
});

test("an input given while the account's stored sign-in is tried stays given", async () => {
  const { made, meanwhile, run } = world();
  const change = (next: Partial<AccountRecord>) => {
    made.changeAccount("tasks", "main", (stored) => ({ ...stored, ...next }));
  };
  const seen = await run(
    Effect.gen(function* recovering() {
      change({ status: "needs_sign_in" });
      meanwhile.run = () => {
        change({ inputs: ["tasks:password"] });
      };
      yield* recover(tokenName("tasks", "main"), Effect.void);
      return yield* record;
    })
  );
  assert.equal(meanwhile.run, undefined, "it was given in between");
  assert.equal(seen.status, "connected");
  assert.deepEqual(seen.inputs, ["tasks:password"]);
});

const rename = renameAccountLive.handler({
  account: "main",
  service: "tasks",
  to: "home",
});

test("a value given while the account is renamed is refused, not left under the old name", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* renamedMeanwhile() {
      yield* give("password", "the-password-0123456789");
      const fork = Effect.runForkWith(
        yield* Effect.context<Effect.Services<ReturnType<typeof give>>>()
      );
      const given: Fiber.Fiber<unknown, unknown>[] = [];
      made.afterWrite = (written) => {
        if (written === inputSecret("tasks", "home", "password")) {
          given.push(fork(give("certificate", "the-certificate-0123456789")));
        }
      };
      yield* rename;
      const [giving] = given;
      assert.ok(giving, "it was given during the rename");
      return yield* Fiber.await(giving);
    })
  );
  assert.ok(Exit.isFailure(seen), "the page said it was kept");
  assert.equal(
    made.secrets.has(inputSecret("tasks", "main", "certificate")),
    false
  );
});

/** A request that carried the code, answered once `meanwhile` is done. */
const codeSent = <A, E, R>(meanwhile: Effect.Effect<A, E, R>) =>
  Effect.gen(function* sent() {
    const before = yield* record;
    const filled = yield* fillInputs(tasks, before, {
      body: { code: { $input: "code" } },
      path: "/api/body",
    });
    yield* meanwhile;
    yield* afterAnswer(
      tasks,
      before,
      "/api/body",
      { body: {}, status: 200 },
      filled.once
    );
  });

test("an input used once is forgotten under the account's new name when it was renamed meanwhile", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* renamed() {
      yield* give("code", "the-first-code-01234");
      yield* codeSent(rename);
      return yield* storedAccount({ account: "home", service: "tasks" });
    })
  );
  assert.deepEqual(Option.getOrThrow(seen).inputs, []);
  assert.equal(made.secrets.has(inputSecret("tasks", "home", "code")), false);
});

test("a new value given while the one used once was on its way is kept", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* givenAgain() {
      yield* give("code", "the-first-code-01234");
      yield* codeSent(give("code", "the-second-code-0123"));
      return yield* record;
    })
  );
  assert.deepEqual(seen.inputs, ["tasks:code"]);
  assert.equal(
    made.secrets.get(inputSecret("tasks", "main", "code")),
    "the-second-code-0123"
  );
});

test("an account removed and connected again under its name meanwhile keeps the value it was given", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* connectedAgain() {
      yield* give("code", "the-first-code-01234");
      const before = yield* record;
      yield* codeSent(
        Effect.gen(function* again() {
          yield* removeAccountLive.handler({
            account: "main",
            service: "tasks",
          });
          yield* connect(provider, "main", tasks);
          // The same value on purpose: only the account's id says it is not the one sent.
          yield* give("code", "the-first-code-01234");
        })
      );
      return { after: yield* record, before };
    })
  );
  // Another account, told apart by its id alone: the name and the person are the same.
  assert.notEqual(seen.after.account_id, seen.before.account_id);
  assert.deepEqual(seen.after.identity, seen.before.identity);
  assert.deepEqual(seen.after.inputs, ["tasks:code"]);
  assert.equal(
    made.secrets.get(inputSecret("tasks", "main", "code")),
    "the-first-code-01234"
  );
});

test("an input used once is deleted though the store cannot read it back", async () => {
  const { made, run } = world();
  const name = inputSecret("tasks", "main", "code");
  const seen = await run(
    Effect.gen(function* unreadable() {
      yield* give("code", "the-first-code-01234");
      yield* codeSent(Effect.sync(() => made.refuseReads.add(name)));
      return yield* record;
    })
  );
  assert.deepEqual(seen.inputs, []);
  assert.equal(made.secrets.has(name), false);
});

test("an input used once that cannot be deleted comes off the account, and connect says so", async () => {
  const { logged, made, run } = world();
  const name = inputSecret("tasks", "main", "code");
  const seen = await run(
    Effect.gen(function* undeletable() {
      yield* give("code", "the-first-code-01234");
      yield* codeSent(Effect.sync(() => made.refuseRemoves.add(name)));
      return yield* record;
    })
  );
  assert.deepEqual(seen.inputs, []);
  const said = logged.filter((line) => line.includes("could not be deleted"));
  assert.equal(said.length, 1);
  assert.match(said[0] ?? "", /tasks, main, code/u);
  assert.doesNotMatch(said[0] ?? "", /the-first-code/u);
});

/** An answer that brings a secret the certificate is kept as, once `meanwhile` is done. */
const captured = <A, E, R>(meanwhile: Effect.Effect<A, E, R>) =>
  Effect.gen(function* brought() {
    const before = yield* record;
    yield* meanwhile;
    return yield* afterAnswer(
      {
        ...tasks,
        api: {
          ...tasks.api,
          captures: [
            { field: "token", input: "certificate", path: "/api/mint" },
          ],
        },
      },
      before,
      "/api/mint",
      { body: { token: "brought-0123456789" }, status: 200 },
      []
    );
  });

test("a secret an answer brings is kept under a renamed account's new name", async () => {
  const { made, run } = world();
  const body = await run(captured(rename));
  assert.deepEqual(body, { token: CERTIFICATE });
  assert.equal(
    made.secrets.get(inputSecret("tasks", "home", "certificate")),
    "brought-0123456789"
  );
  assert.equal(
    made.secrets.has(inputSecret("tasks", "main", "certificate")),
    false
  );
});

test("a secret an answer brings for an account removed meanwhile is blanked and kept nowhere", async () => {
  const { made, run } = world();
  const body = await run(
    captured(
      Effect.sync(() => {
        made.changeAccount("tasks", "main", (): undefined => undefined);
      })
    )
  );
  assert.deepEqual(body, { token: CERTIFICATE });
  assert.equal(
    made.secrets.has(inputSecret("tasks", "main", "certificate")),
    false
  );
});

test("not now stops asking and deletes nothing that is given", async () => {
  const { made, run } = world();
  const name = inputSecret("tasks", "main", "certificate");
  const seen = await run(
    Effect.gen(function* notNow() {
      yield* give("certificate", "the-certificate-0123456789");
      made.readersOf.set(name, ["someone-else"]);
      yield* send({ certificate: CERTIFICATE });
      const whileShared = yield* asked;
      yield* removeInputLive.handler({
        account: "main",
        asked_only: true,
        input: "certificate",
        service: "tasks",
      });
      return { left: yield* record, whileShared };
    })
  );
  // Given, but no longer connect's alone: the person is asked for it again.
  assert.deepEqual(seen.whileShared, [
    { doing: "add a certificate", input: "tasks:certificate" },
  ]);
  assert.equal(seen.left.inputs_asked, undefined);
  assert.deepEqual(seen.left.inputs, ["tasks:certificate"]);
  assert.ok(made.secrets.has(name), "what was given is still kept");
});

const forget = (input: string) =>
  removeInputLive.handler({ account: "main", input, service: "tasks" });

test("deleting an input deletes connect's own copy, whoever may read it by then, and no secret of the person's own", async () => {
  const { made, run } = world();
  const name = inputSecret("tasks", "main", "certificate");
  await run(
    Effect.gen(function* sharedSince() {
      yield* give("certificate", "the-certificate-0123456789");
      made.readersOf.set(name, ["someone-else"]);
      made.secrets.set("MY_CERTIFICATE", "the-certificate-0123456789");
      yield* forget("certificate");
    })
  );
  assert.equal(made.secrets.has(name), false);
  assert.equal(made.secrets.has("MY_CERTIFICATE"), true);
});

test("deleting one input leaves the others and other accounts alone, and a request asks for it again", async () => {
  const { made, run, told } = world();
  const { person } = provider;
  onTestFinished(() => {
    provider.person = person;
  });
  const kept = (account: string, input: string) =>
    made.secrets.has(inputSecret("tasks", account, input));
  const seen = await run(
    Effect.gen(function* deleted() {
      provider.person = { email: "bo@example.com", id: "u-2" };
      yield* connect(provider, "work", tasks);
      yield* give("certificate", "the-certificate-0123456789");
      yield* give("password", "the-password-0123456789");
      yield* setInputLive.handler({
        account: "work",
        input: "certificate",
        service: "tasks",
        text: "another-certificate-0123456789",
      });
      yield* forget("certificate");
      const left = yield* record;
      yield* send({ certificate: CERTIFICATE });
      return { asked: yield* asked, left };
    })
  );
  assert.deepEqual(seen.left.inputs, ["tasks:password"]);
  assert.equal(kept("main", "certificate"), false);
  assert.equal(kept("main", "password"), true);
  assert.equal(kept("work", "certificate"), true);
  assert.deepEqual(seen.asked, [
    { doing: "add a certificate", input: "tasks:certificate" },
  ]);
  assert.deepEqual(
    told.filter(({ status }) => status === "not_given"),
    [
      {
        account: "main",
        input: "certificate",
        service: "tasks",
        status: "not_given",
      },
    ]
  );
});

test("an input the store does not delete stays on the account, and nobody is told it went", async () => {
  const { made, run, told } = world();
  const name = inputSecret("tasks", "main", "certificate");
  const seen = await run(
    Effect.gen(function* undeletable() {
      yield* give("certificate", "the-certificate-0123456789");
      made.refuseRemoves.add(name);
      const exit = yield* forget("certificate").pipe(Effect.exit);
      return { exit, left: yield* record };
    })
  );
  assert.ok(Exit.isFailure(seen.exit));
  assert.deepEqual(seen.left.inputs, ["tasks:certificate"]);
  assert.ok(made.secrets.has(name));
  assert.deepEqual(
    told.map(({ status }) => status),
    ["given"]
  );
});

test("a secret store that does not answer is no reason to ask the person again", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* silent() {
      yield* give("certificate", "the-certificate-0123456789");
      // Away altogether, its answers on who may read a secret included.
      made.readsDown = true;
      const refusal = yield* send({ certificate: CERTIFICATE });
      made.readsDown = false;
      return { left: yield* asked, refusal };
    })
  );
  assert.equal(seen.refusal._tag, "RequestRefused");
  assert.equal(seen.left, undefined);
});

test("signing the account in again keeps what was given and what was asked for", async () => {
  const { run } = world();
  const seen = await run(
    Effect.gen(function* signedInAgain() {
      yield* give("password", "the-password-0123456789");
      yield* send({ certificate: CERTIFICATE });
      yield* connect(provider, "main", tasks);
      return yield* record;
    })
  );
  assert.deepEqual(seen.inputs, ["tasks:password"]);
  assert.deepEqual(seen.inputs_asked, [
    { input: "tasks:certificate", path: "/api/body" },
  ]);
});

test("the list says which input is needed always, what each is for and does, and no path", async () => {
  const { run } = world();
  const { services: listed } = await run(listServicesLive.handler({}));
  assert.deepEqual(listed.find(({ id }) => id === "tasks")?.inputs, [
    {
      does: ["add a certificate"],
      kind: "text",
      label: "Your certificate",
      name: "certificate",
      purpose: "Only for signed mail.",
    },
    { kind: "text", label: "Its password", name: "password" },
    { kind: "text", label: "Your PIN", name: "pin", needed: "always" },
    { kind: "text", label: "A code", name: "code", once: true },
  ]);
});

test("an earlier connect reads an account that was asked and a service that says what its inputs are for", () => {
  const base: AccountRecord = {
    account: "main",
    connected_at: "2026-01-01T00:00:00.000Z",
    identity: { id: "u-1", name: "ada@example.com" },
    scopes: [],
    service: "tasks",
    status: "connected",
  };
  const stored = Schema.encodeSync(AccountRecord)(
    keepingInputs(base, {
      inputs: ["tasks:password"],
      inputs_asked: [{ input: "tasks:certificate", path: "/api/body" }],
    })
  );
  const old = Schema.decodeUnknownOption(OldAccountRecord)(stored);
  assert.ok(Option.isSome(old), "the older connect drops the account");
  assert.deepEqual(old.value.inputs, ["tasks:password"]);
  const service: Service = tasks;
  const oldService = Schema.decodeUnknownOption(OldService)(service);
  assert.ok(Option.isSome(oldService), "the older connect drops the service");
  assert.equal(oldService.value.api.inputs?.length, 4);
});
