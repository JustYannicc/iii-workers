// What a service names in api.secret_answers stays protected after connect::services::remove
// forgets its description: connect keeps the last set it took, by service id, and refuses a later
// registration that drops or narrows it while accounts use the service.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Option } from "effect";
import { call, CurrentInvocation, serve } from "iii-effect";
import { test } from "vitest";

import { registerService } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import {
  PinnedOwners,
  recordedOwnerOf,
  removeServiceLive,
} from "../src/service-owners.ts";
import { registerServiceLive } from "../src/services.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

const LICENCE = "/api/1.0/content/*/licenserequest";
const KEYS = "/api/keys";
const KEPT = "connect.secret-answers";
const OWNER = "books-worker";

/** The stand-in service, naming these paths' answers as key material. */
const naming = (entries: readonly string[]): OAuthService => ({
  ...provider.service,
  api: { ...provider.service.api, secret_answers: [...entries] },
  id: "books",
  name: "Books",
});

/** Runs `effect` as if `worker` called it. */
const as =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "test",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const found = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(found?._tag === "Fail", String(exit));
  return found.error;
};

/** A world where books's worker registers, signs `main` in when asked, and removes it. */
const world = () => {
  const said: string[] = [];
  const made = makeWorld({
    caller: { worker: OWNER },
    onEvent: (event) => {
      said.push(JSON.stringify(event));
    },
    onLog: (_level, message) => {
      said.push(message);
    },
  });
  const register = async (
    entries: readonly string[],
    worker = OWNER,
    pins: Readonly<Record<string, string>> = {}
  ) =>
    await Effect.runPromiseExit(
      registerServiceLive
        .handler(naming(entries))
        .pipe(
          as(worker),
          Effect.provideService(PinnedOwners, pins),
          Effect.provide(made.layer)
        )
    );
  /** Registers through the engine, as books's worker calls it: its wide event and logs recorded. */
  const served = serve(registerServiceLive).pipe(
    Layer.provideMerge(made.layer)
  );
  const registerServed = async (entries: readonly string[]) =>
    await Effect.runPromiseExit(
      call(registerService, naming(entries)).pipe(Effect.provide(served))
    );
  const remove = async () =>
    await Effect.runPromiseExit(
      removeServiceLive
        .handler({ service: "books" })
        .pipe(as(OWNER), Effect.provide(made.layer))
    );
  const signIn = async (entries: readonly string[]) =>
    await Effect.runPromiseExit(
      connect(provider, "main", naming(entries)).pipe(
        Effect.provide(made.layer)
      )
    );
  /** The set kept for books, as stored. */
  const kept = () => made.records(KEPT);
  return { kept, made, register, registerServed, remove, said, signIn };
};

const taken = (exit: Exit.Exit<unknown, unknown>) => {
  assert.ok(Exit.isSuccess(exit), String(exit));
};

test("removed, then registered without its secret_answers while an account exists, a service is refused, naming no path", async () => {
  const { kept, register, registerServed, remove, said, signIn } = world();
  taken(await register([LICENCE, KEYS]));
  taken(await signIn([LICENCE, KEYS]));
  taken(await remove());
  const from = said.length;
  const attempts: readonly (readonly string[])[] = [
    [],
    [LICENCE],
    [`${KEYS}/own`, LICENCE],
  ];
  // Each refused, so none changes what the next is judged against.
  const exits = await Promise.all(
    attempts.map(async (entries) => await registerServed(entries))
  );
  for (const [at, exit] of exits.entries()) {
    const refused = failure(exit);
    assert.equal(refused._tag, "ServiceRejected", attempts[at]?.join(" "));
    assert.equal(refused.said?.id, "secret-answers.narrowed");
    // Its one argument is the service, by its registered name.
    assert.deepEqual(refused.said?.args, { service: "books" });
    assert.doesNotMatch(refused.message, /licenserequest|keys|content|api/u);
  }
  // Nothing connect logged or put on a wide event about the refusals names a path.
  const logged = said.slice(from).join("\n");
  // One wide event per refusal, saying it was refused.
  assert.equal(logged.match(/"failure":"ServiceRejected"/gu)?.length, 3);
  assert.doesNotMatch(logged, /licenserequest|\/api\/keys|1\.0\/content/u);
  // A refused registration leaves the kept set as it was.
  assert.deepEqual(kept(), [{ paths: [LICENCE, KEYS] }]);
});

test("removed, then registered without its secret_answers with no accounts, a service is taken and the kept set replaced", async () => {
  const { kept, register, remove } = world();
  taken(await register([LICENCE, KEYS, "/api/vouchers"]));
  // With no accounts, a stored description may be narrowed too.
  taken(await register([LICENCE, KEYS]));
  assert.deepEqual(kept(), [{ paths: [LICENCE, KEYS] }]);
  taken(await remove());
  // Removing a service keeps its set.
  assert.deepEqual(kept(), [{ paths: [LICENCE, KEYS] }]);
  taken(await register([KEYS]));
  assert.deepEqual(kept(), [{ paths: [KEYS] }]);
  taken(await remove());
  taken(await register([]));
  assert.deepEqual(kept(), [{ paths: [] }]);
});

test("adding entries is always taken, after a remove and while accounts use it, and the kept set grows", async () => {
  const { kept, register, remove, signIn } = world();
  taken(await register([LICENCE]));
  taken(await register([LICENCE, KEYS]));
  assert.deepEqual(kept(), [{ paths: [LICENCE, KEYS] }]);
  taken(await signIn([LICENCE, KEYS]));
  taken(await remove());
  // Keeping the protected paths and adding another.
  taken(await register([LICENCE, KEYS, "/api/vouchers"]));
  assert.deepEqual(kept(), [{ paths: [LICENCE, KEYS, "/api/vouchers"] }]);
  taken(await remove());
  // A broader entry standing for one it replaces keeps it covered.
  taken(await register(["/api/*", "/api/vouchers"]));
  assert.deepEqual(kept(), [{ paths: ["/api/*", "/api/vouchers"] }]);
  taken(await remove());
  assert.equal(
    failure(await register([LICENCE, KEYS]))._tag,
    "ServiceRejected"
  );
});

test("a pinned id keeps its set across the pin change, though its owner record is deleted", async () => {
  const { kept, made, register, remove, signIn } = world();
  const pins = { books: "books-two" };
  taken(await register([LICENCE]));
  taken(await signIn([LICENCE]));
  taken(await remove());
  // The worker the operator pins is held to the set kept before the pin.
  assert.equal(
    failure(await register([], "books-two", pins))._tag,
    "ServiceRejected"
  );
  taken(await register([LICENCE], "books-two", pins));
  // The pinned registration forgot the stored owner; the set stays.
  const owner = await Effect.runPromise(
    recordedOwnerOf("books").pipe(Effect.provide(made.layer))
  );
  assert.ok(Option.isNone(owner), String(owner));
  assert.deepEqual(kept(), [{ paths: [LICENCE] }]);
  assert.equal(
    failure(await register([], "books-two", pins))._tag,
    "ServiceRejected"
  );
});
