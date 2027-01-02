// A service that works in part without an account (connecting.without): what a description may say of
// it, whose read is asked, and that connect's own page alone is told what came of it.
import assert from "node:assert/strict";

import { Deferred, Effect, Fiber, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { CallFailed, defineFunction, implement, serve } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import { listServices, registerService } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { Declared, judge, NOTHING_DECLARED } from "../src/declared-entries.ts";
import { registerDeclared } from "../src/declared.ts";
import { listServicesLive } from "../src/services.ts";
import { makeWorld } from "./harness.ts";
import { caller, notes, PAGE, refused, register } from "./refusal-fixture.ts";

const HAS = "This server's own notes";
const PRIVATE = "PRIVATE_WORDS";
const partly: Service = {
  ...notes,
  connecting: {
    adds: "sharing and search",
    key_from: { url: "https://notes.example.com/keys" },
    without: { has: HAS, read: "notes::own" },
  },
};
/** The same service as it is listed for a worker that says nothing of it. */
const plain: Service = {
  ...notes,
  connecting: {
    adds: "sharing and search",
    key_from: { url: "https://notes.example.com/keys" },
  },
};

class Stopped extends Schema.TaggedError<Stopped>()("Stopped", {
  detail: Schema.String,
}) {}

const read = (id: string) =>
  defineFunction({
    description: "Succeeds only while the notes kept here can be read.",
    error: Stopped,
    id,
    input: Schema.Struct({}),
    output: Schema.Struct({ words: Schema.String }),
    readOnly: true,
  });

/** What the list says once the workers have answered. */
const listedBy = (worker: string) =>
  listServicesLive.handler({ fresh: true }).pipe(
    caller(listServices.id, worker),
    Effect.map((answer) => {
      const listed = Schema.decodeUnknownSync(listServices.output)(answer);
      return new Map(listed.services.map((service) => [service.id, service]));
    })
  );

type Connect = Layer.Success<ReturnType<typeof makeWorld>["layer"]>;
type Answer = Effect.Effect<{ words: string }, Stopped>;

/**
 * Runs on an engine where each of `answers` is a read, noting every call connect sends.
 */
const onEngine = async <A, E>(
  answers: Readonly<Record<string, Answer>>,
  body: (asked: readonly string[]) => Effect.Effect<A, E, Connect>,
  /** The code a call fails with before its function is reached. */
  codes: Readonly<Record<string, string>> = {}
) => {
  const asked: string[] = [];
  const world = makeWorld({}, ({ functionId }, proceed) => {
    asked.push(functionId);
    const code = codes[functionId];
    return code === undefined
      ? proceed
      : Effect.fail(new CallFailed({ code, functionId, message: PRIVATE }));
  });
  const reads = Object.entries(answers).map(([id, answer]) =>
    serve(implement(read(id), () => answer))
  );
  const [first = Layer.empty, ...more] = reads;
  return await Effect.runPromise(
    body(asked).pipe(
      Effect.provide(
        Layer.mergeAll(first, ...more, TestClock.layer()).pipe(
          Layer.provideMerge(world.layer)
        )
      )
    )
  );
};

const words = Effect.succeed({ words: PRIVATE });

test.each([
  ["working", words],
  ["not_working", Effect.fail(new Stopped({ detail: PRIVATE }))],
  ["not_working", Effect.die(new Error(PRIVATE))],
] as const)(
  "the page is told that it is %s, with nothing of what the read said",
  async (state, answer) => {
    await onEngine({ "notes::own": answer }, () =>
      Effect.gen(function* told() {
        yield* register(partly);
        const listed = (yield* listedBy(PAGE)).get("notes");
        assert.deepEqual(listed?.without, { has: HAS, state });
        assert.doesNotMatch(JSON.stringify(listed), /PRIVATE_WORDS|own"/u);
      })
    );
  }
);

test.each([
  ["node_stopped", "not_working"],
  ["invocation_failed", "not_working"],
  ["invocation_stopped", "cant_check"],
  ["channel_send_failed", "cant_check"],
  ["function_not_found", "cant_check"],
  ["function_not_invokable", "cant_check"],
  ["FORBIDDEN", "cant_check"],
  ["denied", "cant_check"],
  ["held", "cant_check"],
  ["rules_unavailable", "cant_check"],
  ["invalid_input", "cant_check"],
  ["TIMEOUT", "cant_check"],
] as const)(
  "a read that fails with the code %s alone is %s: only those of the call itself say nothing of it",
  async (code, state) => {
    await onEngine(
      {},
      () =>
        Effect.gen(function* byCode() {
          yield* register(partly);
          const listed = (yield* listedBy(PAGE)).get("notes");
          assert.deepEqual(listed?.without, { has: HAS, state });
        }),
      { "notes::own": code }
    );
  }
);

test("a read that is not there could not be checked", async () => {
  await onEngine({}, () =>
    Effect.gen(function* missing() {
      yield* register(partly);
      const listed = (yield* listedBy(PAGE)).get("notes");
      assert.deepEqual(listed?.without, { has: HAS, state: "cant_check" });
    })
  );
});

test("a worker that never answers is given up after four seconds, and the others keep their answer", async () => {
  const started = Effect.runSync(Deferred.make<undefined>());
  const never = Deferred.succeed(started, undefined).pipe(
    Effect.andThen(Effect.never)
  );
  await onEngine({ "notes::own": never, "tasks::own": words }, () =>
    Effect.gen(function* slow() {
      yield* register(partly);
      yield* register(
        {
          ...partly,
          connecting: {
            ...partly.connecting,
            without: { has: HAS, read: "tasks::own" },
          },
          id: "tasks",
          name: "Tasks",
        },
        "tasks"
      );
      const list = yield* Effect.forkChild(listedBy(PAGE));
      yield* Deferred.await(started);
      yield* TestClock.adjust("4 seconds");
      const listed = yield* Fiber.join(list);
      assert.equal(listed.get("notes")?.without?.state, "cant_check");
      assert.equal(listed.get("tasks")?.without?.state, "working");
    })
  );
});

test("another caller gets the list as it is without the field, and nothing is asked for it", async () => {
  await onEngine({ "notes::own": words }, (asked) =>
    Effect.gen(function* others() {
      yield* register(plain);
      const before = yield* listedBy("mcp-apps");
      const onPage = yield* listedBy(PAGE);
      assert.deepEqual(onPage, before);
      yield* register(partly);
      for (const worker of ["mcp-apps", "notes", ""]) {
        assert.deepEqual(yield* listedBy(worker), before, worker);
      }
      assert.ok(!asked.includes("notes::own"));
    })
  );
});

test("a read of another worker's is refused, and one that is stored all the same is never called", async () => {
  await onEngine({ "others::own": words }, (asked) =>
    Effect.gen(function* foreign() {
      const theirs: Service = {
        ...partly,
        connecting: {
          ...partly.connecting,
          without: { has: HAS, read: "others::own" },
        },
      };
      const failure = yield* refused(theirs);
      assert.equal(failure.said?.id, "connecting.without-read");
      yield* register(plain);
      yield* services.set("notes", theirs);
      const listed = (yield* listedBy(PAGE)).get("notes");
      assert.equal(listed?.without?.state, "cant_check");
      assert.ok(!asked.includes("others::own"));
    })
  );
});

test("a description that says it wrongly is refused, with why", async () => {
  await onEngine({}, () =>
    Effect.gen(function* wrong() {
      const without = { has: HAS, read: "notes::own" };
      const adds = "sharing and search";
      for (const [connecting, said] of [
        [{ without }, "without-adds"],
        [{ adds, part_of: "tasks", without }, "without-part-of"],
        [{ adds, without: { ...without, has: `${HAS}.` } }, "without-words"],
        [{ adds, without: { ...without, has: " " } }, "without-words"],
        [
          { adds, without: { ...without, has: "Notes at www.example.com" } },
          "without-words",
        ],
        [
          { adds, without: { ...without, has: "Notes at example.com" } },
          "without-words",
        ],
        [
          { adds, without: { ...without, has: "Own\u202Enotes" } },
          "without-words",
        ],
        [{ adds, without: { ...without, has: "Own\nnotes" } }, "without-words"],
        [
          { adds, without: { ...without, read: "notes-too::own" } },
          "without-read",
        ],
      ] as const) {
        const failure = yield* refused({ ...notes, connecting });
        assert.equal(failure.said?.id, `connecting.${said}`);
      }
      const takes = Schema.is(registerService.input);
      assert.ok(takes(partly));
      for (const bad of [
        { ...without, has: "" },
        { ...without, has: "a".repeat(61) },
        { ...without, read: "notes" },
        { ...without, read: "notes::own now" },
        { has: HAS },
      ]) {
        assert.ok(
          !takes({ ...notes, connecting: { adds, without: bad } }),
          JSON.stringify(bad)
        );
      }
    })
  );
});

test("a service of a suite cannot say it, nor can another join the sign-in of one that does", async () => {
  await onEngine({}, () =>
    Effect.gen(function* shared() {
      const suite = { id: "office", name: "Office" };
      const own = yield* refused({ ...partly, suite });
      assert.equal(own.said?.id, "connecting.without-suite");
      yield* register(partly);
      const joining = yield* refused({
        ...notes,
        id: "notes-extra",
        name: "More notes",
        suite: { id: "notes", name: "Notes" },
      });
      assert.equal(joining.said?.id, "connecting.without-joined");
      // It is still its own to register again.
      yield* register(partly);
    })
  );
});

test("a declared service cannot say it: its worker registers nothing", async () => {
  const declarations: Declarations = {
    ...NOTHING_DECLARED,
    entries: judge([{ description: partly, owner: "notes" }]),
    file: "read",
    outcomes: new Map(),
    workerRefused: new Set<string>(),
  };
  await onEngine({}, () =>
    registerDeclared.pipe(Effect.provideService(Declared, declarations))
  );
  assert.equal(
    declarations.outcomes.get(0)?.phrase,
    "connecting.without-declared"
  );
});

const checksOfNotes = (asked: readonly string[]) =>
  asked.filter((id) => id === "notes::own").length;

test("fresh changes neither the services nor the cached check for callers outside the page", async () => {
  await onEngine({ "notes::own": words }, (asked) =>
    Effect.gen(function* freshOnlyOnPage() {
      yield* register(partly);
      const first = yield* listedBy(PAGE);
      assert.equal(first.get("notes")?.without?.state, "working");
      assert.equal(checksOfNotes(asked), 1);
      for (const worker of ["notes", "mcp-apps", ""]) {
        const list = (fresh: boolean) =>
          listServicesLive
            .handler({ fresh })
            .pipe(caller(listServices.id, worker));
        const before = yield* list(false);
        assert.deepEqual(yield* list(true), before);
        assert.equal(
          before.services.find(({ id }) => id === "notes")?.without,
          undefined
        );
      }
      assert.equal(checksOfNotes(asked), 1);
      yield* listedBy(PAGE);
      assert.equal(checksOfNotes(asked), 2);
    })
  );
});
