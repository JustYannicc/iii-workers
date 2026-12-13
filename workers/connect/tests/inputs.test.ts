// A person's input in a request, and an answer's secret kept: filled in only where the service
// declares, for an input the person gave and connect alone reads, never followed elsewhere, and
// absent from the answer, the wide event and the spans.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Option, Redacted, Tracer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { services, storedAccount } from "../src/accounts.ts";
import { request } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { removeInputLive, setInputLive } from "../src/input-functions.ts";
import { inputSecret, whyNotInputs } from "../src/inputs.ts";
import { TokenStore } from "../src/token-store.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const PASSWORD = "the-persons-password-0123456789";

/** The stand-in service, with a text input for /api/body and /api/hop, and a capture at /api/mint. */
const tasks: OAuthService = {
  ...provider.service,
  api: {
    ...provider.service.api,
    captures: [{ field: "token", input: "minted", path: "/api/mint" }],
    inputs: [
      {
        kind: "text",
        label: "Your password",
        name: "password",
        paths: ["/api/body", "/api/hop"],
      },
      {
        kind: "text",
        label: "A one-time code",
        name: "code",
        once: true,
        paths: ["/api/body"],
      },
      {
        kind: "text",
        label: "A minted token",
        name: "minted",
        paths: ["/api/body"],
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
const ready = (made: ReturnType<typeof makeWorld>) =>
  Effect.gen(function* setUp() {
    yield* services.set(tasks.id, tasks);
    yield* connect(provider, "main", tasks);
    const name = inputSecret("tasks", "main", "password");
    made.secrets.set(name, PASSWORD);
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

test("a description's inputs need a path, and a capture a declared input", () => {
  assert.match(
    whyNotInputs({
      ...tasks,
      api: {
        ...tasks.api,
        inputs: [{ kind: "text", label: "x", name: "x", paths: [] }],
      },
    }) ?? "",
    /names no path/u
  );
  assert.match(
    whyNotInputs({
      ...tasks,
      api: {
        ...tasks.api,
        captures: [{ field: "token", input: "nope", path: "/api/mint" }],
      },
    }) ?? "",
    /must be a declared input/u
  );
});
