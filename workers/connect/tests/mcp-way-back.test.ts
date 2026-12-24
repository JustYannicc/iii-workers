// The way back from mcp-client's sign-in to an MCP server's account: connect names its own callback
// with an attempt, mcp-client's word ends that attempt and nothing else, "connected" holds only when
// mcp-client's list says so, and the tab goes where any other sign-in's does.
import assert from "node:assert/strict";

import { Effect, Exit, Fiber } from "effect";
import type { Layer } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve } from "iii-effect";
import { test } from "vitest";

import { accountAttemptLive, Attempts } from "../src/attempts.ts";
import { attemptEnded } from "../src/contracts.ts";
import type { mcpAccountsAdd } from "../src/contracts.ts";
import {
  mcpAccountsAddLive,
  mcpAccountsSignInLive,
} from "../src/mcp-accounts.ts";
import { callbackPageLive } from "../src/routes.ts";
import type { World } from "./harness.ts";
import { PUBLIC_URL } from "./harness.ts";
import { mcpWorld, refusalOf } from "./mcp-world.ts";

type InWorld = Layer.Success<World["layer"]>;

const MAIN = "https://console.example.com/";
const OTHER = "https://other.example.com/";
const SERVER = "cloudflare-work";

/** The callback as the browser follows mcp-client's redirect there. */
const back = (query: Readonly<Record<string, string>>) =>
  callbackPageLive.handler({ headers: {}, query_params: query });

const inWorld = async <A, E>(
  effect: (
    mcp: ReturnType<typeof mcpWorld>["mcp"]
  ) => Effect.Effect<A, E, InWorld>
) => {
  const { mcp, run } = mcpWorld({ consoles: [MAIN, OTHER] });
  const exit = await run(effect(mcp).pipe(Effect.provide(TestClock.layer())));
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const added = (input: Partial<typeof mcpAccountsAdd.input.Type> = {}) =>
  mcpAccountsAddLive.handler({
    console: OTHER,
    label: "work",
    service: "cloudflare",
    ...input,
  });

/** What the page reads of an attempt, once its tab came back with this word. */
const endedWith = async (outcome: string, state: string) =>
  await inWorld((mcp) =>
    Effect.gen(function* ends() {
      const { attempt } = yield* added();
      const entry = mcp.servers.get(SERVER);
      assert.ok(entry);
      entry.state = state;
      const page = yield* back({ attempt, outcome }).pipe(Effect.forkChild);
      yield* TestClock.adjust("3 seconds");
      const { headers } = yield* Fiber.join(page);
      return {
        attempt,
        location: headers.location,
        status: yield* accountAttemptLive.handler({ attempt }),
      };
    })
  );

test("mcp-client is told connect's own callback with the attempt, and nothing of the account", async () => {
  await inWorld((mcp) =>
    Effect.gen(function* told() {
      const first = yield* added();
      assert.equal(
        mcp.returns.get(SERVER),
        `${PUBLIC_URL}/connect/callback?attempt=${first.attempt}`
      );
      assert.match(first.attempt, /^[\w-]{8,64}$/u);
      const again = yield* mcpAccountsSignInLive.handler({
        label: "work",
        service: "cloudflare",
      });
      assert.notEqual(again.attempt, first.attempt);
      assert.equal(
        mcp.returns.get(SERVER),
        `${PUBLIC_URL}/connect/callback?attempt=${again.attempt}`
      );
    })
  );
});

test("connected, once mcp-client's list says so, goes back to the console it was started in", async () => {
  const { attempt, location, status } = await endedWith("connected", "ready");
  assert.deepEqual(status, {
    account: "work",
    service: "cloudflare",
    state: "done",
  });
  // The service and the attempt: no label, no outcome.
  assert.equal(location, `${OTHER}#/connect-accounts/cloudflare/${attempt}`);
});

for (const [outcome, state, key] of [
  // The word came in an address: the list has the last say on it.
  ["connected", "needs_login", "sign-in.unconfirmed"],
  ["connected", "connecting", "sign-in.unconfirmed"],
  ["unconfirmed", "unavailable", "sign-in.unconfirmed"],
  // An account that worked before can still be listed as connected.
  ["denied", "ready", "sign-in.declined"],
  ["failed", "ready", "sign-in.not-completed"],
  ["planted", "ready", "sign-in.not-completed"],
] as const) {
  test(`${outcome} while mcp-client lists it as ${state} is ${key}`, async () => {
    const { status } = await endedWith(outcome, state);
    assert.ok(status.state === "failed", JSON.stringify(status));
    assert.equal(status.reason.key, key);
    assert.equal(status.account, "work");
    assert.doesNotMatch(JSON.stringify(status), /planted/u);
  });
}

test("the first word counts, and without one the sign-in keeps waiting", async () => {
  await inWorld((mcp) =>
    Effect.gen(function* twice() {
      const { attempt } = yield* added();
      const entry = mcp.servers.get(SERVER);
      assert.ok(entry);
      entry.state = "ready";
      for (const outcome of ["denied", "connected"]) {
        const page = yield* back({ attempt, outcome }).pipe(Effect.forkChild);
        yield* TestClock.adjust("3 seconds");
        yield* Fiber.join(page);
      }
      const status = yield* accountAttemptLive.handler({ attempt });
      assert.equal(status.state, "failed");
      const next = yield* mcpAccountsSignInLive.handler({
        label: "work",
        service: "cloudflare",
      });
      yield* back({ attempt: next.attempt });
      const waits = yield* accountAttemptLive.handler({
        attempt: next.attempt,
      });
      assert.equal(waits.state, "waiting");
    })
  );
});

test("the word ends no sign-in but mcp-client's", async () => {
  await inWorld(() =>
    Effect.gen(function* other() {
      const attempts = yield* Attempts;
      const { id } = yield* attempts.start("todoist", Number.MAX_SAFE_INTEGER);
      for (const outcome of ["connected", "denied", "failed"]) {
        yield* back({ attempt: id, outcome });
        assert.deepEqual(yield* accountAttemptLive.handler({ attempt: id }), {
          service: "todoist",
          state: "waiting",
        });
      }
    })
  );
});

test("connected is not taken on its word when mcp-client's list cannot be read", async () => {
  await inWorld((mcp) =>
    Effect.gen(function* unread() {
      const { attempt } = yield* added();
      const entry = mcp.servers.get(SERVER);
      assert.ok(entry);
      entry.state = "ready";
      mcp.breaks.set("mcp-client::servers::list", "down");
      const page = yield* back({ attempt, outcome: "connected" }).pipe(
        Effect.forkChild
      );
      yield* TestClock.adjust("3 seconds");
      yield* Fiber.join(page);
      const status = yield* accountAttemptLive.handler({ attempt });
      assert.ok(status.state === "failed", JSON.stringify(status));
      assert.equal(status.reason.key, "sign-in.unconfirmed");
    })
  );
});

test("a word after the sign-in ran out ends nothing, and an unlisted console is never gone to", async () => {
  await inWorld((mcp) =>
    Effect.gen(function* late() {
      const { attempt } = yield* added();
      yield* TestClock.adjust("12 minutes");
      const page = yield* back({ attempt, outcome: "connected" });
      assert.equal(page.headers.location, `${MAIN}#/connect-accounts`);
      const status = yield* accountAttemptLive.handler({ attempt });
      assert.equal(status.state, "gone");
      const again = yield* mcpAccountsSignInLive.handler({
        console: "https://evil.example.com/",
        label: "work",
        service: "cloudflare",
      });
      const entry = mcp.servers.get(SERVER);
      assert.ok(entry);
      entry.state = "ready";
      const unlisted = yield* back({
        attempt: again.attempt,
        outcome: "connected",
      });
      assert.equal(unlisted.headers.location, `${MAIN}#/connect-accounts`);
    })
  );
});

test("the tab closes while the page that started it is open", async () => {
  await inWorld((mcp) =>
    Effect.gen(function* open() {
      const { attempt } = yield* added();
      const entry = mcp.servers.get(SERVER);
      assert.ok(entry);
      entry.state = "ready";
      const page = yield* back({ attempt, outcome: "connected" });
      assert.equal(page.status_code, 200);
      assert.match(page.body, /window\.close\(\)/u);
    }).pipe(
      Effect.provide(
        serve(
          implement(attemptEnded, (event) =>
            accountAttemptLive.handler(event).pipe(Effect.as(event))
          )
        )
      )
    )
  );
});

test("a start mcp-client refuses names its return setting in the log, and leaves no attempt", async () => {
  const logged: string[] = [];
  const { mcp, run } = mcpWorld({
    consoles: [MAIN],
    onLog: (_level, message) => {
      logged.push(message);
    },
  });
  mcp.breaks.set("mcp-client::login::start", "down");
  const refused = refusalOf(await run(added()));
  assert.equal(refused.code, "sign_in_unavailable");
  assert.match(
    logged.join("\n"),
    /mcp-client did not start the sign-in \(TIMEOUT\).*III_MCP_CLIENT_RETURN_URL/u
  );
});
