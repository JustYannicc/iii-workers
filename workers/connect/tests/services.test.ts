// A service belongs to the worker that registered it, and is offered only while a worker serves
// it: what the console's Accounts page and the sign-in page list is what can be used now.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";

import { services } from "../src/accounts.ts";
import { workersList } from "../src/callees.ts";
import type { OAuthService } from "../src/contracts.ts";
import { homePageLive } from "../src/routes.ts";
import { removeServiceLive } from "../src/service-owners.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

const chat: OAuthService = { ...provider.service, id: "chat", name: "Chat" };
const notes: OAuthService = { ...provider.service, id: "notes", name: "Notes" };

/** Call as this worker, as the engine names a caller. */
const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "test",
      within: undefined,
    });

/** The engine's workers, as engine::workers::list answers. */
const running = (...names: readonly string[]) =>
  serve(
    implement(workersList, () =>
      Effect.succeed({
        workers: [
          ...names.map((name) => ({ name, status: "connected" })),
          { name: "gone", status: "disconnected" },
          { name: "configuration", status: "available" },
          { name: null, status: "connected" },
        ],
      })
    )
  );

const ids = (list: { services: readonly { id: string }[] }) =>
  list.services.map((service) => service.id);

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit));
  const found = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(found?._tag === "Fail");
  return found.error;
};

await test("a service id belongs to its worker while that worker runs", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* owned() {
      const first = yield* registerServiceLive
        .handler(chat)
        .pipe(asWorker("chat-worker"));
      const again = yield* registerServiceLive
        .handler(chat)
        .pipe(asWorker("chat-worker"));
      // Another worker re-registering it, into another suite, to choose where its token goes.
      const taken = yield* Effect.exit(
        registerServiceLive
          .handler({ ...chat, suite: { id: "elsewhere", name: "Elsewhere" } })
          .pipe(
            asWorker("someone-else"),
            Effect.provide(running("chat-worker"))
          )
      );
      // A call from no worker may not change it either; nor may anyone when the engine cannot
      // say who runs.
      const nobody = yield* Effect.exit(registerServiceLive.handler(chat));
      const unsure = yield* Effect.exit(
        registerServiceLive.handler(chat).pipe(asWorker("someone-else"))
      );
      // Its worker gone (renamed, stopped), the next worker to register it takes it over.
      const moved = yield* registerServiceLive
        .handler(chat)
        .pipe(
          asWorker("chat-renamed"),
          Effect.provide(running("someone-else"))
        );
      const back = yield* Effect.exit(
        registerServiceLive
          .handler(chat)
          .pipe(
            asWorker("chat-worker"),
            Effect.provide(running("chat-renamed"))
          )
      );
      yield* removeServiceLive.handler({ service: "chat" });
      const freed = yield* registerServiceLive
        .handler(chat)
        .pipe(
          asWorker("someone-else"),
          Effect.provide(running("chat-renamed"))
        );
      const unknown = yield* Effect.exit(
        removeServiceLive.handler({ service: "nothing" })
      );
      return {
        again,
        back,
        first,
        freed,
        moved,
        nobody,
        taken,
        unknown,
        unsure,
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { value } = exit;
  assert.equal(value.first.service, "chat");
  assert.equal(value.again.service, "chat");
  assert.match(
    failure(value.taken).message,
    /belongs to the worker chat-worker, which is running/u
  );
  assert.match(failure(value.nobody).message, /a call from no worker/u);
  assert.match(failure(value.unsure).message, /belongs to the worker/u);
  assert.equal(value.moved.service, "chat");
  assert.match(failure(value.back).message, /the worker chat-renamed/u);
  assert.equal(value.freed.service, "chat");
  assert.equal(failure(value.unknown)._tag, "UnknownService");
});

await test("an owner left without its description is freed by removing the id", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* stuck() {
      yield* registerServiceLive.handler(chat).pipe(asWorker("chat-worker"));
      // The description went; the owner stayed.
      yield* services.remove("chat");
      const removed = yield* removeServiceLive.handler({ service: "chat" });
      const again = yield* registerServiceLive
        .handler(chat)
        .pipe(asWorker("someone-else"), Effect.provide(running("chat-worker")));
      return { again, removed };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.removed.service, "chat");
  assert.equal(exit.value.again.service, "chat");
});

await test("only a service a running worker serves is listed, on the list and the page", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* listed() {
      yield* registerServiceLive.handler(chat).pipe(asWorker("chat-worker"));
      yield* registerServiceLive.handler(notes).pipe(asWorker("gone"));
      const both = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("chat-worker", "gone")));
      const one = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("chat-worker")));
      const page = yield* homePageLive
        .handler({ headers: {}, query_params: {} })
        .pipe(Effect.provide(running("chat-worker")));
      // The engine cannot say which workers run: nothing is hidden.
      const unsure = yield* listServicesLive.handler({});
      return { both, one, page, unsure };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(ids(exit.value.both), ["chat", "notes"]);
  assert.deepEqual(ids(exit.value.one), ["chat"]);
  assert.match(exit.value.page.body, /Chat/u);
  assert.doesNotMatch(exit.value.page.body, /Notes/u);
  assert.deepEqual(ids(exit.value.unsure), ["chat", "notes"]);
  assert.equal(exit.value.one.services[0]?.suite_name, "Chat");
});

await test("a service registered before owners were kept shows while its worker runs or it has accounts", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* older() {
      yield* services.set(notes.id, notes);
      yield* services.set(chat.id, chat);
      const before = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("other")));
      // A worker named for the service runs: it is offered, accounts or not.
      const named = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("chat")));
      yield* connect(provider, "main", notes);
      const after = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("other")));
      return { after, before, named };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(ids(exit.value.before), []);
  assert.deepEqual(ids(exit.value.named), ["chat"]);
  assert.deepEqual(ids(exit.value.after), ["notes"]);
});
