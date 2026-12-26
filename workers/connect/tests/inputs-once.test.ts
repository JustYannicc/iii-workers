// An input marked once goes with one request: connect forgets it as that leaves, whatever comes of
// it, and a request that does not leave takes nothing with it.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Layer } from "effect";
import { call, serve } from "iii-effect";
import { stateSwap } from "iii-effect/state";
import { test } from "vitest";

import { services, storedAccount } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { request } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import {
  removeAccountLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { setInputLive } from "../src/input-functions.ts";
import { fillInputs, inputSecret, takeOnce } from "../src/inputs.ts";
import { connect, inScope, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const FIRST = "the-first-code-01234";
const SECOND = "the-second-code-0123";
const KEPT = inputSecret("tasks", "main", "code");

/** Where the stand-in answers with success, refuses, fails, redirects, or does not answer. */
const PATHS = {
  dropped: "/api/dropped",
  failed: "/api/error-page",
  redirected: "/api/hop",
  refused: "/api/refused",
  taken: "/api/body",
  unanswered: "/api/unanswered",
};

/** The stand-in service, with a code and its PIN that each go with one request. */
const tasks: OAuthService = {
  ...provider.service,
  api: {
    ...provider.service.api,
    inputs: ["code", "pin"].map((name) => ({
      fills: Object.values(PATHS).map((path) => ({
        path,
        pointers: [`/${name}`],
      })),
      kind: "text" as const,
      label: `A ${name}`,
      name,
      once: true,
    })),
  },
};

/** What another connect does as this one's write of an account arrives, once or every time. */
interface Elsewhere {
  onWrite: (() => void) | undefined;
}

const world = () => {
  const logged: string[] = [];
  const elsewhere: Elsewhere = { onWrite: undefined };
  const made = makeWorld(
    {
      caller: { worker: "connect" },
      onLog: (_level, message) => {
        logged.push(message);
      },
    },
    ({ functionId, payload }, proceed) =>
      Effect.suspend(() => {
        if (
          functionId === stateSwap.id &&
          inScope("connect.accounts")(payload)
        ) {
          elsewhere.onWrite?.();
        }
        return proceed;
      })
  );
  const live = serve(requestLive).pipe(Layer.provideMerge(made.layer));
  /** Runs with the account signed in and its code given. */
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof live>>
  ) => {
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* ready() {
        yield* services.set(tasks.id, tasks);
        yield* connect(provider, "main", tasks);
        yield* give(FIRST);
        return yield* effect;
      }).pipe(Effect.provide(live))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  return { elsewhere, logged, made, run };
};

const give = (text: string, input = "code") =>
  setInputLive.handler({ account: "main", input, service: "tasks", text });

const record = Effect.flatMap(
  storedAccount({ account: "main", service: "tasks" }),
  Effect.fromOption
);

const send = (
  path: string = PATHS.taken,
  more: Partial<typeof request.input.Type> = {}
) =>
  call(request, {
    body: { code: { $input: "code" } },
    method: "POST",
    path,
    service: "tasks",
    ...more,
  });

const saidNo = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? String(exit.cause) : "";

/** The requests that reached the service since `before`, connect's own reads aside. */
const posted = (before: number) =>
  provider.apiCalls.slice(before).filter((each) => each.startsWith("POST"));

for (const [what, path] of [
  ["succeeded", PATHS.taken],
  ["was refused", PATHS.refused],
  ["failed", PATHS.failed],
  ["was redirected", PATHS.redirected],
  ["got no answer", PATHS.dropped],
] as const) {
  test(`an input used once is forgotten after the request that carried it ${what}`, async () => {
    const { made, run } = world();
    const before = provider.apiCalls.length;
    const seen = await run(
      Effect.gen(function* once() {
        yield* Effect.exit(send(path));
        return yield* record;
      })
    );
    assert.deepEqual(posted(before), [`POST ${path}`]);
    assert.deepEqual(seen.inputs, []);
    assert.equal(made.secrets.has(KEPT), false);
  });
}

test("an input used once is forgotten though its caller stopped waiting for the answer", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* brokenOff() {
      const arrived = yield* Deferred.make<true>();
      provider.onUnanswered = () => {
        Effect.runSync(Deferred.succeed(arrived, true));
      };
      const waiting = yield* Effect.forkChild(send(PATHS.unanswered));
      yield* Deferred.await(arrived);
      yield* Fiber.interrupt(waiting);
      return yield* record;
    })
  );
  assert.deepEqual(seen.inputs, []);
  assert.equal(made.secrets.has(KEPT), false);
});

test("a caller that stops waiting while the input is being deleted leaves nothing of it in the store", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* brokenOff() {
      const deleting = yield* Deferred.make<true>();
      made.whileRemoving = () =>
        Deferred.succeed(deleting, true).pipe(
          Effect.andThen(Effect.repeat(Effect.yieldNow, { times: 100 })),
          Effect.asVoid
        );
      const waiting = yield* Effect.forkChild(send());
      yield* Deferred.await(deleting);
      yield* Fiber.interrupt(waiting);
      return yield* record;
    })
  );
  assert.deepEqual(seen.inputs, []);
  assert.equal(made.secrets.has(KEPT), false);
});

test("a request refused before it leaves keeps the input for the next one", async () => {
  const { made, run } = world();
  const before = provider.apiCalls.length;
  const seen = await run(
    Effect.gen(function* unsent() {
      const refused = yield* Effect.exit(
        send(PATHS.taken, { headers: { "x-not-declared": "1" } })
      );
      return { account: yield* record, refused };
    })
  );
  assert.match(saidNo(seen.refused), /RequestRefused/u);
  assert.deepEqual(posted(before), []);
  assert.deepEqual(seen.account.inputs, ["tasks:code"]);
  assert.equal(made.secrets.get(KEPT), FIRST);
});

test("a request sent again with a renewed sign-in still carries the input", async () => {
  const { made, run } = world();
  const before = provider.apiCalls.length;
  const answer = await run(
    Effect.gen(function* renewed() {
      provider.expireAccessToken();
      return yield* send();
    })
  );
  assert.equal(answer.status, 200);
  assert.equal(posted(before).length, 2);
  assert.equal(made.secrets.has(KEPT), false);
});

test("of two requests that carry the same input at once, one is sent and the other refused", async () => {
  const { run } = world();
  const before = provider.apiCalls.length;
  const both = await run(
    Effect.all([Effect.exit(send()), Effect.exit(send())], {
      concurrency: "unbounded",
    })
  );
  assert.deepEqual(posted(before), ["POST /api/body"]);
  assert.equal(both.filter(Exit.isSuccess).length, 1);
  assert.match(both.map(saidNo).join(""), /RequestRefused/u);
});

test("a value given while the one before it is being deleted stays", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* slow() {
      const env =
        yield* Effect.context<Effect.Services<ReturnType<typeof give>>>();
      made.whileRemoving = () => {
        made.whileRemoving = undefined;
        // All there is here answers at once, so the new value is written by then unless it waits.
        return give(SECOND).pipe(
          Effect.provide(env),
          Effect.forkDetach,
          Effect.andThen(Effect.repeat(Effect.yieldNow, { times: 500 })),
          Effect.asVoid
        );
      };
      yield* send();
      // Whoever gives a value has the lock next, so it is there once this has it.
      yield* give(FIRST, "pin");
      return yield* record;
    })
  );
  assert.deepEqual(seen.inputs, ["tasks:code", "tasks:pin"]);
  assert.equal(made.secrets.get(KEPT), SECOND);
});

/** Whether a request that read what it carries leaves, once `meanwhile` is done. */
const leaves = <A, E, R>(
  meanwhile: Effect.Effect<A, E, R>,
  names: readonly string[] = ["code"]
) =>
  Effect.gen(function* leaving() {
    const before = yield* record;
    const filled = yield* fillInputs(tasks, before, {
      body: Object.fromEntries(names.map((name) => [name, { $input: name }])),
      path: PATHS.taken,
    });
    yield* meanwhile;
    const leave = Effect.exit(takeOnce(tasks, before, filled.once));
    const exit = yield* leave;
    const after: AccountRecord = yield* record;
    return { after, before, exit, second: yield* leave };
  });

test("an input used once is forgotten when the account was renamed meanwhile", async () => {
  const { made, run } = world();
  const { after, exit } = await run(
    leaves(
      renameAccountLive.handler({
        account: "main",
        service: "tasks",
        to: "home",
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(after.title, "home");
  assert.deepEqual(after.inputs, []);
  assert.equal(made.secrets.has(KEPT), false);
});

test("a request does not leave with a value the person has replaced, and the new one stays", async () => {
  const { made, run } = world();
  const { after, exit } = await run(leaves(give(SECOND)));
  assert.match(saidNo(exit), /was given again or was deleted just before/u);
  assert.deepEqual(after.inputs, ["tasks:code"]);
  assert.equal(made.secrets.get(KEPT), SECOND);
});

test("a request with two inputs that lost one does not leave, and keeps the other", async () => {
  const { made, run } = world();
  const { after, exit } = await run(
    Effect.gen(function* two() {
      yield* give(FIRST, "pin");
      return yield* leaves(give(SECOND, "pin"), ["code", "pin"]);
    })
  );
  assert.ok(Exit.isFailure(exit));
  assert.deepEqual(after.inputs, ["tasks:code", "tasks:pin"]);
  assert.equal(made.secrets.get(KEPT), FIRST);
});

test("of two connects that send the same input at once, the one whose write comes second does not", async () => {
  const { elsewhere, made, run } = world();
  const { after, exit } = await run(
    leaves(
      Effect.sync(() => {
        elsewhere.onWrite = () => {
          elsewhere.onWrite = undefined;
          made.changeAccount("tasks", "main", (stored) => ({
            ...stored,
            inputs: [],
          }));
        };
      })
    )
  );
  assert.match(saidNo(exit), /went with another one/u);
  assert.deepEqual(after.inputs, []);
});

test("of two inputs another connect takes one just then, and the other stays with the request unsent", async () => {
  const { elsewhere, made, run } = world();
  const { after, exit } = await run(
    Effect.gen(function* two() {
      yield* give(FIRST, "pin");
      return yield* leaves(
        Effect.sync(() => {
          elsewhere.onWrite = () => {
            elsewhere.onWrite = undefined;
            made.changeAccount("tasks", "main", (stored) => ({
              ...stored,
              inputs: ["tasks:code"],
            }));
          };
        }),
        ["code", "pin"]
      );
    })
  );
  assert.match(saidNo(exit), /went with another one/u);
  assert.deepEqual(after.inputs, ["tasks:code"]);
  assert.equal(made.secrets.get(KEPT), FIRST);
});

test("an account made again under the name just then keeps what it was given", async () => {
  const { elsewhere, made, run } = world();
  const { after, exit } = await run(
    leaves(
      Effect.sync(() => {
        elsewhere.onWrite = () => {
          elsewhere.onWrite = undefined;
          made.changeAccount("tasks", "main", (stored) => ({
            ...stored,
            account_id: "another-one",
          }));
        };
      })
    )
  );
  assert.ok(Exit.isFailure(exit));
  assert.equal(after.account_id, "another-one");
  assert.deepEqual(after.inputs, ["tasks:code"]);
  assert.equal(made.secrets.get(KEPT), FIRST);
});

test("a request whose input cannot be taken off the account does not leave, though the store deletes nothing", async () => {
  const { elsewhere, made, run } = world();
  const { after, exit } = await run(
    leaves(
      Effect.sync(() => {
        made.refuseRemoves.add(KEPT);
        // Another write comes first, every time.
        let count = 0;
        elsewhere.onWrite = () => {
          count += 1;
          const title = `name ${count}`;
          made.changeAccount("tasks", "main", (stored) => ({
            ...stored,
            title,
          }));
        };
      })
    )
  );
  assert.match(saidNo(exit), /was not sent/u);
  assert.deepEqual(after.inputs, ["tasks:code"]);
});

test("a request of an account removed and connected again under its name does not leave with its input", async () => {
  const { made, run } = world();
  const { after, before, exit } = await run(
    leaves(
      Effect.gen(function* again() {
        yield* removeAccountLive.handler({ account: "main", service: "tasks" });
        yield* connect(provider, "main", tasks);
        // The same value on purpose: only the account's id says it is not the one read.
        yield* give(FIRST);
      })
    )
  );
  assert.ok(Exit.isFailure(exit));
  // Another account, told apart by its id alone: the name and the person are the same.
  assert.notEqual(after.account_id, before.account_id);
  assert.deepEqual(after.identity, before.identity);
  assert.deepEqual(after.inputs, ["tasks:code"]);
  assert.equal(made.secrets.get(KEPT), FIRST);
});

test("a request does not leave while the store cannot say whether its input is still there", async () => {
  const { made, run } = world();
  const { after, exit } = await run(
    leaves(Effect.sync(() => made.refuseReads.add(KEPT)))
  );
  assert.match(saidNo(exit), /did not answer/u);
  assert.deepEqual(after.inputs, ["tasks:code"]);
  assert.equal(made.secrets.get(KEPT), FIRST);
});

test("an input used once that cannot be deleted comes off the account, and connect says so", async () => {
  const { logged, made, run } = world();
  const { after, exit, second } = await run(
    leaves(Effect.sync(() => made.refuseRemoves.add(KEPT)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // Another request that had read it by then does not leave, though the store still holds it.
  assert.ok(Exit.isFailure(second));
  assert.deepEqual(after.inputs, []);
  const said = logged.filter((line) => line.includes("could not be deleted"));
  assert.equal(said.length, 1);
  assert.match(said[0] ?? "", /tasks, main, code/u);
  assert.doesNotMatch(said[0] ?? "", /the-first-code/u);
});
