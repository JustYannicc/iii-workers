// A person's input in a request, and an answer's secret kept: filled in only where the service
// declares, for an input the person gave and connect alone reads, never followed elsewhere, and
// absent from the answer, the wide event and the spans.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Option, Redacted, Tracer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { services, storedAccount, updateAccount } from "../src/accounts.ts";
import { request } from "../src/contracts.ts";
import type { OAuthService, ServiceInput } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { removeInputLive, setInputLive } from "../src/input-functions.ts";
import {
  dropStaleInputs,
  inputSecret,
  moveInputs,
  whyNotInputs,
} from "../src/inputs.ts";
import { TokenStore } from "../src/token-store.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const PASSWORD = "the-persons-password-0123456789";

/**
 * The stand-in service: a text input filling /password at /api/body, /api/hop and /api/reflect,
 * and captures at the three /api/mint paths.
 */
const tasks: OAuthService = {
  ...provider.service,
  api: {
    ...provider.service.api,
    captures: [
      { field: "token", input: "minted", path: "/api/mint" },
      { field: "token", input: "minted", path: "/api/mint-object" },
      { field: "token", input: "minted", path: "/api/mint-text" },
      { field: "token", input: "minted", path: "/api/mint-huge" },
    ],
    inputs: [
      {
        fills: [
          { path: "/api/body", pointers: ["/password"] },
          { path: "/api/hop", pointers: ["/password"] },
          { path: "/api/reflect", pointers: ["/password"] },
        ],
        kind: "text",
        label: "Your password",
        name: "password",
      },
      {
        fills: [{ path: "/api/body", pointers: ["/code"] }],
        kind: "text",
        label: "A one-time code",
        name: "code",
        once: true,
      },
      {
        fills: [{ path: "/api/body", pointers: ["/minted"] }],
        kind: "text",
        label: "A minted token",
        name: "minted",
      },
    ],
  },
};

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

/** A world with connect::request served, its wide events and spans recorded. */
const world = () => {
  const events: WideEvent[] = [];
  const spans: Tracer.Span[] = [];
  const made = makeWorld({
    onEvent: (event) => {
      events.push(event);
    },
  });
  const live = serve(requestLive).pipe(Layer.provideMerge(made.layer));
  const tracer = Tracer.make({
    span: (options) => {
      const span = Tracer.nativeTracer.span(options);
      spans.push(span);
      return span;
    },
  });
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof live>>
  ) =>
    await Effect.runPromiseExit(
      effect.pipe(
        Effect.provide(live),
        Effect.provideService(Tracer.Tracer, tracer)
      )
    );
  return { events, made, run, spans };
};

/** Sign main in at the stand-in and give it the password, as the Accounts page does. */
const ready = (made: ReturnType<typeof makeWorld>, password = PASSWORD) =>
  Effect.gen(function* setUp() {
    yield* services.set(tasks.id, tasks);
    yield* connect(provider, "main", tasks);
    const name = inputSecret("tasks", "main", "password");
    made.secrets.set(name, password);
    yield* setInputLive.handler({
      account: "main",
      input: "password",
      secret: `secret://${name}`,
      service: "tasks",
    });
  });

const send = (body: typeof request.input.Type.body, path = "/api/body") =>
  call(request, { body, method: "POST", path, service: "tasks" });

test("a given input is filled in at its path, and is in neither the answer, the wide event nor a span", async () => {
  const { events, made, run, spans } = world();
  const exit = await run(
    Effect.gen(function* filled() {
      yield* ready(made);
      return yield* send({ password: { $input: "password" } });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // The service got the value; what came back has it blanked.
  assert.equal(exit.value.status, 200);
  assert.ok(
    !JSON.stringify(exit.value).includes(PASSWORD),
    "the answer echoed it"
  );
  assert.match(JSON.stringify(exit.value.body), /withheld/u);
  assert.ok(!JSON.stringify(events).includes(PASSWORD), "a wide event held it");
  const spanText = JSON.stringify(
    spans.map((span) => [span.name, [...span.attributes]])
  );
  assert.ok(!spanText.includes(PASSWORD), "a span held it");
});

test("an undeclared input, a path outside its templates, or one not given is refused with no request", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* refused() {
      yield* ready(made);
      const before = provider.apiCalls.length;
      const undeclared = yield* send({ x: { $input: "nothing" } }).pipe(
        Effect.exit
      );
      const elsewhere = yield* send(
        { password: { $input: "password" } },
        "/api/echo"
      ).pipe(Effect.exit);
      const ungiven = yield* send({ code: { $input: "code" } }).pipe(
        Effect.exit
      );
      return { before, elsewhere, undeclared, ungiven };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const refused of [
    exit.value.undeclared,
    exit.value.elsewhere,
    exit.value.ungiven,
  ]) {
    assert.equal(failure(refused)._tag, "RequestRefused");
  }
  assert.equal(
    provider.apiCalls.length,
    exit.value.before,
    "the service saw a request"
  );
});

test("a secret that gained another reader is refused with no request", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* shared() {
      yield* ready(made);
      made.readersOf.set(inputSecret("tasks", "main", "password"), ["gateway"]);
      const before = provider.apiCalls.length;
      const sent = yield* send({ password: { $input: "password" } }).pipe(
        Effect.exit
      );
      return { before, sent };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(failure(exit.value.sent)._tag, "RequestRefused");
  assert.equal(provider.apiCalls.length, exit.value.before);
});

test("a request carrying an input follows no redirect: the redirect is the answer", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* hop() {
      yield* ready(made);
      const before = provider.apiCalls.length;
      const answer = yield* send(
        { password: { $input: "password" } },
        "/api/hop"
      );
      return { answer, calls: provider.apiCalls.slice(before) };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.answer.status, 302);
  assert.deepEqual(exit.value.calls, ["POST /api/hop"]);
});

test("a once input is forgotten after the request that carried it succeeds", async () => {
  const { made, run } = world();
  const name = inputSecret("tasks", "main", "code");
  const exit = await run(
    Effect.gen(function* once() {
      yield* ready(made);
      made.secrets.set(name, "one-time-code-0123456789");
      yield* setInputLive.handler({
        account: "main",
        input: "code",
        secret: `secret://${name}`,
        service: "tasks",
      });
      yield* send({ code: { $input: "code" } });
      return yield* storedAccount({ account: "main", service: "tasks" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isSome(exit.value));
  assert.ok(!(exit.value.value.inputs ?? []).includes("tasks:code"));
  assert.equal(made.secrets.has(name), false);
});

test("an answer's declared secret is kept for connect alone and handed back as its marker", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* mint() {
      yield* ready(made);
      const answer = yield* call(request, {
        method: "POST",
        path: "/api/mint",
        service: "tasks",
      });
      const kept = yield* (yield* TokenStore).read(
        inputSecret("tasks", "main", "minted")
      );
      const record = yield* storedAccount({
        account: "main",
        service: "tasks",
      });
      return { answer, kept, record };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(!JSON.stringify(exit.value.answer).includes("minted-secret"));
  assert.deepEqual(exit.value.answer.body, {
    id: "t-1",
    token: { $input: "minted" },
  });
  assert.ok(Option.isSome(exit.value.kept));
  assert.equal(
    Redacted.value(exit.value.kept.value),
    "minted-secret-0123456789"
  );
  assert.ok(
    Option.isSome(exit.value.record) &&
      (exit.value.record.value.inputs ?? []).includes("tasks:minted")
  );
});

test("an input is given only as the page keeps it, and removed with its secret", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* give() {
      yield* ready(made);
      made.secrets.set("SOMEONE_ELSES", "x");
      const foreign = yield* setInputLive
        .handler({
          account: "main",
          input: "password",
          secret: "secret://SOMEONE_ELSES",
          service: "tasks",
        })
        .pipe(Effect.exit);
      yield* removeInputLive.handler({
        account: "main",
        input: "password",
        service: "tasks",
      });
      const record = yield* storedAccount({
        account: "main",
        service: "tasks",
      });
      return { foreign, record };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(failure(exit.value.foreign)._tag, "InputRefused");
  assert.ok(Option.isSome(exit.value.record));
  assert.deepEqual(exit.value.record.value.inputs, []);
  assert.equal(
    made.secrets.has(inputSecret("tasks", "main", "password")),
    false
  );
});

/** What connect says of a description whose one input fills as `fills` says. */
const whyNotFills = (fills: ServiceInput["fills"]) =>
  whyNotInputs({
    ...tasks,
    api: {
      ...tasks.api,
      captures: [],
      inputs: [{ fills, kind: "text", label: "x", name: "x" }],
    },
  })?.text ?? "";

test("a description's inputs need a path, and a capture a declared input", () => {
  assert.match(whyNotFills([]), /names no path/u);
  assert.match(
    whyNotInputs({
      ...tasks,
      api: {
        ...tasks.api,
        captures: [{ field: "token", input: "nope", path: "/api/mint" }],
      },
    })?.text ?? "",
    /must be a declared input/u
  );
});

test("an input's path is exactly one the service declares, and its pointers point into the body", () => {
  for (const path of ["/api/{+rest}", "/api/{rest*}", "api/body"]) {
    assert.match(
      whyNotFills([{ path, pointers: ["/password"] }]),
      /without \{\+name\} or \{name\*\}/u,
      path
    );
  }
  assert.match(
    whyNotFills([{ path: "/api/body", pointers: [] }]),
    /names no place/u
  );
  for (const pointer of ["", "password", "/a~2b"]) {
    assert.match(
      whyNotFills([{ path: "/api/body", pointers: [pointer] }]),
      /is not a JSON pointer/u,
      pointer
    );
  }
  assert.equal(
    whyNotFills([{ path: "/api/body", pointers: ["/a~0b/c~1d/0"] }]),
    ""
  );
});

test("a marker anywhere but where its input fills is refused unsent, the declared one beside it included", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* misplaced() {
      yield* ready(made);
      const before = provider.apiCalls.length;
      const bodies = [
        // Free-form data a caller passed, beside the marker the worker put where it goes.
        {
          notes: { kept: { $input: "password" } },
          password: { $input: "password" },
        },
        { list: [{ $input: "password" }] },
        { $input: "password" },
        { "pass/word": { $input: "password" } },
      ];
      const refused = [];
      for (const body of bodies) {
        refused.push(yield* send(body).pipe(Effect.exit));
      }
      return { before, refused };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const refused of exit.value.refused) {
    const error = failure(refused);
    assert.equal(error._tag, "RequestRefused");
    assert.match(
      error.message,
      /goes only at the places its description names/u
    );
  }
  assert.equal(provider.apiCalls.length, exit.value.before);
});

/** What came back from sending the password plainly and to the route that \u-escapes it. */
const echoed = async (password: string) => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* blanked() {
      yield* ready(made, password);
      const plain = yield* send({ password: { $input: "password" } });
      const escaped = yield* send(
        { password: { $input: "password" } },
        "/api/reflect"
      );
      return { escaped, plain };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

test("a filled value is blanked in the answer whatever its length, and as JSON escapes it", async () => {
  const passwords = ["pw", 'pa"s/s\\é😀'];
  const answers = await Promise.all(passwords.map(echoed));
  for (const [index, password] of passwords.entries()) {
    const shown = JSON.stringify(answers[index]);
    for (const form of [password, JSON.stringify(password).slice(1, -1)]) {
      assert.ok(!shown.includes(form), `the answer holds ${form}`);
    }
    assert.deepEqual(answers[index]?.escaped.body, { password: "[withheld]" });
  }
});

test("inputs are kept under names no two of them share", () => {
  const names = [
    inputSecret("google-admin", "main", "user-password"),
    inputSecret("google", "admin-main", "user-password"),
    inputSecret("google-admin-main", "user", "password"),
    inputSecret("a--b", "c", "d"),
    inputSecret("a", "b", "c-d"),
    inputSecret("a-", "b", "c"),
  ];
  assert.equal(new Set(names).size, names.length);
  assert.equal(
    inputSecret("google-admin", "main", "user-password"),
    "INPUT__GOOGLE_HADMIN__MAIN__USER_HPASSWORD"
  );
});

test("a rename whose copy of an input fails keeps every input under the old name, and the new name as it was", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* rename() {
      yield* ready(made);
      made.secrets.set(inputSecret("tasks", "main", "code"), "code-0123456789");
      yield* setInputLive.handler({
        account: "main",
        input: "code",
        secret: `secret://${inputSecret("tasks", "main", "code")}`,
        service: "tasks",
      });
      // The new name already holds something of its own, which the rename must leave as it was.
      made.secrets.set(inputSecret("tasks", "home", "password"), "held-before");
      // The first copy lands; the second write fails.
      made.afterWrite = () => {
        made.failNextWrite = true;
        made.afterWrite = undefined;
      };
      const record = yield* storedAccount({
        account: "main",
        service: "tasks",
      });
      assert.ok(Option.isSome(record));
      return yield* moveInputs(record.value, "home").pipe(Effect.exit);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isFailure(exit.value), "the move went through");
  for (const name of ["password", "code"]) {
    assert.ok(made.secrets.has(inputSecret("tasks", "main", name)), name);
  }
  assert.equal(
    made.secrets.get(inputSecret("tasks", "home", "password")),
    "held-before"
  );
  assert.ok(!made.secrets.has(inputSecret("tasks", "home", "code")));
});

/** A request to one of the stand-in's minting paths, as its exit. */
const mint = (path: string) =>
  call(request, { method: "POST", path, service: "tasks" }).pipe(Effect.exit);

test("a capture that is not text, or an answer that is not JSON, is refused and never passed back", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* odd() {
      yield* ready(made);
      return [yield* mint("/api/mint-object"), yield* mint("/api/mint-text")];
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const refused of exit.value) {
    const error = failure(refused);
    assert.equal(error._tag, "RequestRefused");
    assert.ok(!JSON.stringify(error).includes("minted-secret"));
  }
  assert.ok(!made.secrets.has(inputSecret("tasks", "main", "minted")));
});

test("an input recorded as given whose secret is gone comes off the account at start", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* stale() {
      yield* ready(made);
      const record = yield* storedAccount({
        account: "main",
        service: "tasks",
      });
      assert.ok(Option.isSome(record));
      // Given once under a name connect no longer derives: recorded, with nothing behind it.
      yield* updateAccount(record.value, (current) => ({
        ...current,
        inputs: [...(current.inputs ?? []), "tasks:code"],
      }));
      yield* dropStaleInputs;
      return yield* storedAccount({ account: "main", service: "tasks" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isSome(exit.value));
  assert.deepEqual(exit.value.value.inputs, ["tasks:password"]);
});

/** What connect says of one input called `name` of a service with a 32-character id. */
const long = (name: string) =>
  whyNotInputs({
    ...tasks,
    api: {
      ...tasks.api,
      captures: [],
      inputs: [
        {
          fills: [{ path: "/api/body", pointers: ["/password"] }],
          kind: "text",
          label: "x",
          name,
        },
      ],
    },
    id: "a-very-long-service-name-here-xx",
  })?.text ?? "";

test("an input whose secret name could pass the console's 128 characters is refused at registration", () => {
  assert.match(long("a-much-too-long-input-name-here"), /longer than the 128/u);
  assert.equal(long("pw"), "");
});

test("a capture is kept beside a number too large for a double, and the answer passed on as JSON", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* huge() {
      yield* ready(made);
      return yield* call(request, {
        method: "POST",
        path: "/api/mint-huge",
        service: "tasks",
      });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.body, {
    id: "t-3",
    n: null,
    token: { $input: "minted" },
  });
  assert.equal(
    made.secrets.get(inputSecret("tasks", "main", "minted")),
    "minted-secret-0123456789"
  );
});
