// A web account whose sign-in could not be confirmed: how connect keeps it, and Check again and
// Discard from its row, asked of the worker that keeps web sessions by its codes alone.
import assert from "node:assert/strict";

import type { Layer } from "effect";
import { Effect, Exit, Option, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { modifyAccount, services } from "../src/accounts.ts";
import { functionsList, workersList } from "../src/callees.ts";
import type { WebState } from "../src/callees.ts";
import type { Service } from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import { applyWebState } from "../src/web-accounts.ts";
import { keepWaitingWebAccount } from "../src/web-session-custody.ts";
import { webContinueLive } from "../src/web-sign-in.ts";
import { webCheckLive, webDiscardLive } from "../src/web-unconfirmed.ts";
import { makeWorld, open } from "./harness.ts";

const network: Service = {
  api: { base_url: "https://network.example.com" },
  auth: { site: "network", type: "web_session" },
  id: "network",
  name: "Network",
};
const key = { account: "home", service: "network" };
/** web-sessions' own words, which connect never repeats. */
const PLANTED = "text another worker wrote";

class TooFast extends Schema.TaggedError<TooFast>()("TooFast", {
  retry_after_ms: Schema.Int,
  site: Schema.String,
}) {}
const At = Schema.Struct({ account: Schema.String, site: Schema.String });

// As web-sessions declares them (workers/web-sessions/src/account-contracts.ts).
const theirCheck = defineFunction({
  description: "web-sessions' check, as it answers.",
  error: TooFast,
  id: "web-sessions::accounts::check",
  input: At,
  output: Schema.Struct({
    ...At.fields,
    fix: Schema.optionalKey(Schema.String),
    state: Schema.Literals(["connected", "needs_person", "signing_in"]),
    why: Schema.optionalKey(Schema.String),
  }),
});
const theirDiscard = defineFunction({
  description: "web-sessions' discard, as it answers.",
  id: "web-sessions::accounts::discard",
  input: At,
  output: Schema.Struct({ discarded: Schema.Boolean }),
});
const theirContinue = defineFunction({
  description: "web-sessions' Continue, as it answers.",
  id: "web-sessions::accounts::continue",
  input: At,
  output: Schema.Struct({
    checking: Schema.optionalKey(Schema.Boolean),
    continued: Schema.Boolean,
  }),
});
const theirList = defineFunction({
  description: "web-sessions' list, as it answers.",
  id: "web-sessions::accounts::list",
  input: Schema.Struct({
    include_active: Schema.optionalKey(Schema.Boolean),
    site: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({ accounts: Schema.Array(Schema.Json) }),
});

const waiting: WebState = {
  account: "home",
  checked_at: "2026-01-01T00:00:00Z",
  site: "network",
  state: "needs_person",
  why: "not_confirmed",
};

interface Keeper {
  readonly host?: string;
  readonly serves?: readonly string[];
  readonly check?: () => Effect.Effect<
    { state: "connected" | "needs_person" | "signing_in"; why?: string },
    TooFast
  >;
  readonly after?: WebState;
  readonly checking?: boolean;
  readonly asked?: unknown[];
}

const keeper = ({
  after = waiting,
  asked = [],
  check = () => Effect.die(new Error(PLANTED)),
  checking,
  host = "web-sessions",
  serves = [theirCheck.id, theirDiscard.id, theirContinue.id, theirList.id],
}: Keeper): Layer.Layer<never, never, IIIWorker> =>
  serve(
    implement(functionsList, () =>
      Effect.succeed({
        functions: serves.map((id) => ({ function_id: id, worker_name: host })),
      })
    ),
    implement(workersList, () =>
      Effect.succeed({ workers: [{ name: host, status: "connected" }] })
    ),
    implement(theirCheck, (at) =>
      Effect.suspend(() => {
        asked.push(["check", at]);
        return check().pipe(
          Effect.map((answer) => ({ ...at, fix: PLANTED, ...answer }))
        );
      })
    ),
    implement(theirDiscard, (at) =>
      Effect.sync(() => {
        asked.push(["discard", at]);
        return { discarded: true };
      })
    ),
    implement(theirContinue, () =>
      Effect.succeed(
        checking === undefined
          ? { continued: false }
          : { checking, continued: false }
      )
    ),
    implement(theirList, () =>
      Effect.succeed({ accounts: [{ ...after, fix: PLANTED }] })
    )
  );

/** An account whose sign-in web-sessions kept as not confirmed. */
const kept = Effect.gen(function* setUp() {
  yield* services.set(network.id, network);
  yield* keepWaitingWebAccount(network, "network", "home", true);
  yield* modifyAccount(key, (row) =>
    Option.some({ ...row, web_session_at: "2026-01-01T00:00:00Z" })
  );
  yield* applyWebState(waiting);
});

const account = listAccountsLive
  .handler({})
  .pipe(Effect.map(({ accounts }) => accounts[0]));

const world = () => {
  const made = makeWorld();
  const { close, run } = open(made);
  onTestFinished(close);
  return { events: made.events, run };
};

const valueOf = <A>(exit: Exit.Exit<A, unknown>) => {
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(!JSON.stringify(exit.value).includes(PLANTED));
  return exit.value;
};

test("an account that could not be confirmed says so in connect's words, in its list and its event", async () => {
  const { events, run } = world();
  const shown = valueOf(await run(Effect.andThen(kept, account)));
  assert.equal(shown?.status, "needs_sign_in");
  assert.equal(shown.not_confirmed, true);
  assert.equal(
    shown.reason,
    "We couldn't confirm the sign-in. If you finished it, press Check again; you don't have to sign in again. If you didn't, press Sign in again."
  );
  const event = events.at(-1);
  assert.equal(event?.not_confirmed, true);
  assert.doesNotMatch(event.message, /needs you to sign in again/u);
});

const later = "2026-01-02T00:00:00Z";
for (const { after, answer, name, status } of [
  {
    after: { ...waiting, checked_at: later, state: "connected" as const },
    answer: { state: "connected" as const },
    name: "connected",
    status: "connected",
  },
  {
    after: { ...waiting, checked_at: later },
    answer: { state: "needs_person" as const, why: "not_confirmed" },
    name: "not_confirmed",
    status: "needs_sign_in",
  },
  {
    after: { ...waiting, checked_at: later, why: "never_signed_in" },
    answer: { state: "needs_person" as const, why: "never_signed_in" },
    name: "needs_sign_in",
    status: "needs_sign_in",
  },
]) {
  test(`Check again that ends ${name} says so and brings the row in step`, async () => {
    const asked: unknown[] = [];
    const { run } = world();
    const { why: _why, ...connected } = after;
    const result = valueOf(
      await run(
        Effect.gen(function* checking() {
          yield* kept;
          const checked = yield* webCheckLive.handler(key);
          return { checked, shown: yield* account };
        }).pipe(
          Effect.provide(
            keeper({
              after: after.state === "connected" ? connected : after,
              asked,
              check: () => Effect.succeed(answer),
            })
          )
        )
      )
    );
    assert.deepEqual(result.checked, { state: name });
    assert.equal(result.shown?.status, status);
    assert.equal(
      result.shown.not_confirmed,
      name === "not_confirmed" ? true : undefined
    );
    assert.deepEqual(asked, [["check", { account: "home", site: "network" }]]);
  });
}

test("Check again while another sign-in is open says so, never that the kept one is over", async () => {
  const { run } = world();
  const checked = valueOf(
    await run(
      Effect.andThen(kept, webCheckLive.handler(key)).pipe(
        Effect.provide(
          keeper({ check: () => Effect.succeed({ state: "signing_in" }) })
        )
      )
    )
  );
  assert.deepEqual(checked, { state: "signing_in" });
});

test("Check again too soon says how many seconds are left", async () => {
  const { run } = world();
  const checked = valueOf(
    await run(
      Effect.andThen(kept, webCheckLive.handler(key)).pipe(
        Effect.provide(
          keeper({
            check: () =>
              Effect.fail(
                new TooFast({ retry_after_ms: 41_200, site: "network" })
              ),
          })
        )
      )
    )
  );
  assert.deepEqual(checked, { retry_after_s: 42, state: "too_soon" });
});

test("Discard drops it and brings the row in step", async () => {
  const asked: unknown[] = [];
  const { run } = world();
  const result = valueOf(
    await run(
      Effect.gen(function* discarding() {
        yield* kept;
        const answer = yield* webDiscardLive.handler(key);
        return { answer, shown: yield* account };
      }).pipe(
        Effect.provide(
          keeper({
            after: { ...waiting, checked_at: later, why: "never_signed_in" },
            asked,
          })
        )
      )
    )
  );
  assert.deepEqual(result.answer, { discarded: true });
  assert.equal(result.shown?.not_confirmed, undefined);
  assert.deepEqual(asked, [["discard", { account: "home", site: "network" }]]);
});

for (const [what, given] of [
  ["a web-sessions from before kept sign-ins", { serves: [theirList.id] }],
  ["a worker that keeps no web sessions", { host: "someone-else" }],
  ["a web-sessions that does not answer", {}],
] as const) {
  test(`Check again of ${what} is refused in connect's words and asks nobody else`, async () => {
    const asked: unknown[] = [];
    const { run } = world();
    const exit = await run(
      Effect.andThen(kept, webCheckLive.handler(key)).pipe(
        Effect.provide(keeper({ ...given, asked }))
      )
    );
    assert.ok(Exit.isFailure(exit));
    const text = String(exit.cause);
    assert.match(text, /Network's sign-in could not be checked/u);
    assert.ok(!text.includes(PLANTED));
    assert.equal(asked.length, what.endsWith("answer") ? 1 : 0);
  });
}

test("Discard of a web-sessions from before kept sign-ins is refused in connect's words", async () => {
  const { run } = world();
  const exit = await run(
    Effect.andThen(kept, webDiscardLive.handler(key)).pipe(
      Effect.provide(keeper({ serves: [theirCheck.id] }))
    )
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit.cause), /could not be discarded/u);
});

test("Continue passes on that the sign-in is still being checked, and only then", async () => {
  for (const [checking, expected] of [
    [true, { checking: true, continued: false }],
    [undefined, { continued: false }],
  ] as const) {
    const { run } = world();
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const exit = await run(
      Effect.andThen(kept, webContinueLive.handler(key)).pipe(
        Effect.provide(keeper(checking === undefined ? {} : { checking }))
      )
    );
    assert.deepEqual(valueOf(exit), expected);
  }
});
