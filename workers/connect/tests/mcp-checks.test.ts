// The real check of MCP accounts. Read the table, not the code: each line of STEPS is what happened
// to an account that worked, one thing after another, and how its row stands after each. The rule is
// the one of every account (check-rule.test.ts): it goes red only when its server said no twice,
// some minutes apart, with nothing working between.
import assert from "node:assert/strict";

import { Clock, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { mcpServersCheck } from "../src/callees.ts";
import type { mcpAccountsList } from "../src/contracts.ts";
import { mcpAccountsChanged } from "../src/contracts.ts";
import { mcpAccounts } from "../src/mcp-account-records.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import { mcpAccountsSignOutLive } from "../src/mcp-accounts.ts";
import {
  mcpAccountsCheckLive,
  mcpChecks,
  mcpLoginChangedLive,
  mcpRound,
  mcpSigningIn,
  whyByHand,
} from "../src/mcp-checks.ts";
import { fingerprintOf } from "../src/testing/mcp-client.ts";
import type { StandInServer } from "../src/testing/mcp-client.ts";
import { fingerprint, manualServer, manualWorld } from "./mcp-manual-world.ts";
import { MCP_URL, mcpWorld, refusalOf } from "./mcp-world.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The hours between two checks, by the default setting. */
const EVERY = 6;

const ENTRY = { auth: { type: "oauth" }, type: "http", url: MCP_URL } as const;

type World = ReturnType<typeof mcpWorld>;

/** Connect added this account, and it has been ready since `since`. */
const added = (world: World, label: string, since = 0) =>
  Effect.gen(function* addAccount() {
    const server = `cloudflare-${label}`;
    const print = fingerprintOf(ENTRY);
    world.mcp.servers.set(server, {
      approved: print,
      entry: ENTRY,
      fingerprint: print,
      managedBy: "connect",
      since,
      state: "ready",
    });
    yield* mcpAccounts.set(server, {
      fingerprint: print,
      label,
      server,
      service: "cloudflare",
      url: MCP_URL,
      written_at: "2026-01-01T00:00:00.000Z",
    });
  });

type Row =
  (typeof mcpAccountsList.output.Type)["services"][number]["accounts"][number];

const rowOf = (label: string) =>
  mcpAccountsListLive.handler({}).pipe(
    Effect.map(({ services }) => {
      const row = services[0]?.accounts.find((each) => each.label === label);
      assert.ok(row, `${label} is not listed`);
      return row;
    })
  );

const serverOf = (world: World, label = "work") => {
  const server = world.mcp.servers.get(`cloudflare-${label}`);
  assert.ok(server);
  return server;
};

/** The entry gets into a state at this time, which the clock reaches first. */
const becomes = (
  server: StandInServer,
  since: number,
  state: string = server.state
) =>
  TestClock.setTime(since).pipe(
    Effect.andThen(
      Effect.sync(() => {
        Object.assign(server, { since, state });
      })
    )
  );

const asked = (world: World) =>
  world.mcp.calls.filter((id) => id === mcpServersCheck.id).length;

const succeeded = <A, E>(exit: Exit.Exit<A, E>): A => {
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

/** How a row stands, in few words. */
const standing = ({ last_error: why, proof, proved_at: at, state }: Row) => {
  if (state !== "connected") {
    return state;
  }
  assert.equal(why !== undefined, proof === "refused" || proof === "unpaid");
  return `${proof ?? "nothing"} ${at === undefined ? "never" : Date.parse(at) / MINUTE}`;
};

/** Minutes since the step before, what the server answers, whether it was asked, how the row stands. */
type Step = readonly [
  after: number,
  outcome: string,
  asked: boolean,
  stands: string,
];
const STEPS = {
  "an account that works is asked every six hours": [
    [359, "answered", false, "proved 0"],
    [1, "answered", true, "proved 360"],
    [359, "answered", false, "proved 360"],
    [1, "answered", true, "proved 720"],
  ],
  "a server in trouble is asked again after 1, 5, 15 and 60 minutes, and nothing is lost":
    [
      [360, "unanswered", true, "unreachable 0"],
      [1, "unanswered", true, "unreachable 0"],
      [4, "unanswered", false, "unreachable 0"],
      [1, "unanswered", true, "unreachable 0"],
      [15, "unanswered", true, "unreachable 0"],
      [60, "unanswered", true, "unreachable 0"],
      [59, "answered", false, "unreachable 0"],
      [1, "answered", true, "proved 501"],
    ],
  "one no can pass": [
    [360, "account_refused", true, "unreachable 0"],
    [4, "account_refused", false, "unreachable 0"],
    [1, "answered", true, "proved 365"],
    [360, "account_refused", true, "unreachable 365"],
  ],
  "a second no counts, trouble does not take it back, and a yes does": [
    [360, "account_refused", true, "unreachable 0"],
    [5, "account_refused", true, "refused 0"],
    [59, "answered", false, "refused 0"],
    [1, "unanswered", true, "refused 0"],
    [1, "answered", true, "proved 426"],
  ],
  "trouble between two noes does not make the second a first": [
    [360, "account_refused", true, "unreachable 0"],
    [5, "unanswered", true, "unreachable 0"],
    [5, "account_refused", true, "refused 0"],
  ],
  "a 403 that says nothing more may only limit its callers: it never counts": [
    [360, "forbidden", true, "unreachable 0"],
    [1, "forbidden", true, "unreachable 0"],
    [5, "forbidden", true, "unreachable 0"],
    [15, "forbidden", true, "unreachable 0"],
  ],
  "a server that wants to be paid means it": [
    [360, "unpaid", true, "unpaid 0"],
    [60, "answered", true, "proved 420"],
  ],
  "an answer this connect does not know says nothing": [
    [360, "something_new", true, "unreachable 0"],
  ],
  "a refused sign-in needs a new one, and nobody asks any more": [
    [360, "sign_in_refused", true, "sign_in_again"],
    [360, "answered", false, "sign_in_again"],
  ],
} as const satisfies Record<string, readonly Step[]>;

for (const [name, steps] of Object.entries(STEPS)) {
  test(name, async () => {
    const world = mcpWorld();
    succeeded(
      await world.run(
        Effect.gen(function* follow() {
          yield* added(world, "work");
          assert.equal(standing(yield* rowOf("work")), "proved 0");
          for (const [
            at,
            [after, outcome, wasAsked, stands],
          ] of steps.entries()) {
            yield* TestClock.adjust(`${after} minutes`);
            serverOf(world).answer = { outcome, retry_after_secs: null };
            const before = asked(world);
            yield* mcpRound();
            const line = `step ${at + 1}: ${outcome} after ${after} min`;
            assert.equal(asked(world) - before, wasAsked ? 1 : 0, line);
            assert.equal(standing(yield* rowOf("work")), stands, line);
          }
        }).pipe(Effect.provide(TestClock.layer()))
      )
    );
  });
}

/** Runs on a clock of its own that starts at zero. */
const timed = async (
  effect: Parameters<World["run"]>[0],
  { run }: Pick<World, "run">
) => {
  succeeded(await run(effect.pipe(Effect.provide(TestClock.layer()))));
};

test("a server that names a longer wait is left alone that long", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* limited() {
      yield* added(world, "work");
      serverOf(world).answer = {
        outcome: "unanswered",
        retry_after_secs: 1800,
      };
      yield* TestClock.adjust(`${EVERY} hours`);
      yield* mcpRound();
      yield* TestClock.adjust("29 minutes");
      yield* mcpRound();
      assert.equal(asked(world), 1);
      yield* TestClock.adjust("1 minute");
      yield* mcpRound();
      assert.equal(asked(world), 2);
    }),
    world
  );
});

test("accounts that connected together are asked one a minute, the longest due first", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* together() {
      yield* added(world, "one", 2);
      yield* added(world, "two", 1);
      yield* added(world, "three", 3);
      yield* TestClock.adjust(`${EVERY + 1} hours`);
      const proved = [];
      for (const _round of [1, 2, 3]) {
        const before = asked(world);
        yield* mcpRound();
        assert.equal(asked(world), before + 1);
        const rows = yield* Effect.forEach(["one", "two", "three"], rowOf);
        proved.push(
          rows
            .filter(({ proved_at: at }) => Date.parse(at ?? "") > HOUR)
            .map(({ label }) => label)
        );
        yield* TestClock.adjust("1 minute");
      }
      assert.deepEqual(proved, [
        ["two"],
        ["one", "two"],
        ["one", "two", "three"],
      ]);
      yield* mcpRound();
      assert.equal(asked(world), 3);
    }),
    world
  );
});

test("a server that is away keeps the account's proof, and connecting again clears what stood against it", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* away() {
      yield* added(world, "work");
      const server = serverOf(world);
      yield* TestClock.adjust(`${EVERY} hours`);
      yield* mcpRound();
      server.answer = { outcome: "unpaid" };
      yield* TestClock.adjust(`${EVERY} hours`);
      yield* mcpRound();
      assert.equal(standing(yield* rowOf("work")), "unpaid 360");

      yield* becomes(server, 13 * HOUR, "unavailable");
      yield* TestClock.adjust("1 hour");
      yield* mcpRound();
      const gone = yield* rowOf("work");
      assert.equal(gone.state, "unavailable");
      assert.equal(gone.proof, "unpaid", "being away takes nothing back");
      assert.equal(Date.parse(gone.proved_at ?? ""), 6 * HOUR);

      yield* becomes(server, 14 * HOUR, "ready");
      assert.equal(standing(yield* rowOf("work")), `proved ${14 * 60}`);
      assert.equal(asked(world), 2, "nothing was asked of it meanwhile");

      yield* mcpRound();
      yield* becomes(server, 15 * HOUR, "unavailable");
      const later = yield* rowOf("work");
      assert.equal(later.proof, "unreachable");
      assert.equal(Date.parse(later.proved_at ?? ""), 14 * HOUR);
      yield* becomes(server, 15 * HOUR + 1, "connecting");
      assert.equal((yield* rowOf("work")).proof, "checking");
    }),
    world
  );
});

test("Check now asks at once, tells the page, and says when nothing was asked", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* pressed() {
      yield* added(world, "work");
      const press = mcpAccountsCheckLive.handler({
        label: "work",
        service: "cloudflare",
      });
      yield* TestClock.adjust("10 minutes");
      assert.deepEqual(yield* press, { checked: true });
      assert.equal(standing(yield* rowOf("work")), "proved 10");
      assert.ok(world.mcp.calls.includes(mcpAccountsChanged.id));

      serverOf(world).state = "unavailable";
      assert.deepEqual(yield* press, { checked: false });
      serverOf(world).state = "ready";
      serverOf(world).answer = { outcome: "unanswered", retry_after_secs: 120 };
      assert.deepEqual(yield* press, { checked: true });
      const before = asked(world);
      assert.deepEqual(yield* press, { checked: false }, "left alone");
      assert.equal(asked(world), before);
      yield* TestClock.adjust("2 minutes");
      delete serverOf(world).answer;
      assert.deepEqual(yield* press, { checked: true });
      assert.equal(standing(yield* rowOf("work")), "proved 12");
      world.mcp.breaks.set(mcpServersCheck.id, "missing");
      assert.deepEqual(yield* press, { checked: false });
      assert.equal(standing(yield* rowOf("work")), "proved 12");
      world.mcp.breaks.set(mcpServersCheck.id, "down");
      assert.deepEqual(yield* press, { checked: false }, "never asked");
      assert.equal(standing(yield* rowOf("work")), "unreachable 12");
      world.mcp.running = false;
      assert.deepEqual(yield* press, { checked: false });
    }),
    world
  );
});

test("an mcp-client without the check still proves an account by connecting it", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* older() {
      yield* added(world, "work");
      world.mcp.breaks.set(mcpServersCheck.id, "missing");
      yield* TestClock.adjust("7 hours");
      assert.equal(yield* mcpRound(), "unsupported");
      assert.equal(standing(yield* rowOf("work")), "proved 0");
    }),
    world
  );
});

test("two at once make one request", async () => {
  const world = mcpWorld({
    intercept: ({ functionId }, proceed) =>
      functionId === mcpServersCheck.id
        ? Effect.sleep("20 seconds").pipe(Effect.andThen(proceed))
        : proceed,
  });
  await timed(
    Effect.gen(function* both() {
      yield* added(world, "work");
      const press = mcpAccountsCheckLive.handler({
        label: "work",
        service: "cloudflare",
      });
      const first = yield* Effect.forkChild(press);
      yield* TestClock.adjust("1 second");
      assert.deepEqual(yield* press, { checked: false });
      yield* TestClock.adjust("20 seconds");
      assert.deepEqual(yield* Fiber.join(first), { checked: true });
      assert.equal(asked(world), 1);
    }),
    world
  );
});

test("signing out forgets the proof, and so does an account that is gone", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* forgotten() {
      yield* added(world, "work");
      yield* added(world, "home");
      yield* mcpRound();
      const names = mcpChecks.list.pipe(
        Effect.map((checks) => checks.map(({ server }) => server).toSorted())
      );
      assert.deepEqual(yield* names, ["cloudflare-home", "cloudflare-work"]);
      yield* mcpAccountsSignOutLive.handler({
        label: "work",
        service: "cloudflare",
      });
      assert.deepEqual(yield* names, ["cloudflare-home"]);
      // mcp-client lists nothing yet as it starts: an account of connect's is not gone for that.
      world.mcp.servers.delete("cloudflare-home");
      yield* TestClock.adjust("2 days");
      yield* mcpRound();
      assert.deepEqual(yield* names, ["cloudflare-home"]);
      yield* mcpAccounts.remove("cloudflare-home");
      yield* mcpRound();
      assert.deepEqual(yield* names, ["cloudflare-home"], "not at once");
      yield* TestClock.adjust("1 day");
      yield* mcpRound();
      assert.deepEqual(yield* names, []);
    }),
    world
  );
});

test("a new sign-in never wears the proof of the one before, however it ends", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* another() {
      yield* added(world, "work");
      yield* mcpRound();
      yield* TestClock.adjust("10 minutes");
      yield* mcpSigningIn("cloudflare-work");
      // Not finished yet: the one before still works, and a check of it says so.
      const press = mcpAccountsCheckLive.handler({
        label: "work",
        service: "cloudflare",
      });
      assert.deepEqual(yield* press, { checked: true });
      assert.equal(standing(yield* rowOf("work")), "proved 10");
      // It ends where connect never hears of it, and the server is away for the new person.
      yield* TestClock.adjust("1 minute");
      yield* becomes(serverOf(world), 11 * MINUTE, "unavailable");
      const row = yield* rowOf("work");
      assert.deepEqual([row.proof, row.proved_at], ["unreachable", undefined]);
      // The new person tries again, which brings nothing of the other one back.
      yield* mcpSigningIn("cloudflare-work");
      yield* mcpRound();
      const retried = yield* rowOf("work");
      assert.equal(retried.proved_at, undefined);
      yield* becomes(serverOf(world), 12 * MINUTE, "ready");
      assert.equal(standing(yield* rowOf("work")), "proved 12");
      yield* mcpRound();
      // Away again soon after: rather no time than one that might be another person's.
      yield* becomes(serverOf(world), 13 * MINUTE, "unavailable");
      assert.equal((yield* rowOf("work")).proved_at, undefined);
    }),
    world
  );
});

test("the old session connecting again during a new sign-in proves nothing for the new person", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* meanwhile() {
      yield* added(world, "work");
      yield* mcpRound();
      yield* TestClock.adjust("10 minutes");
      yield* mcpSigningIn("cloudflare-work");
      yield* becomes(serverOf(world), 11 * MINUTE);
      yield* TestClock.adjust("1 minute");
      yield* mcpRound();
      assert.equal(standing(yield* rowOf("work")), "proved 11");
      // Now the new sign-in ends, and the server is away for that person.
      yield* TestClock.adjust("1 minute");
      yield* becomes(serverOf(world), 12 * MINUTE, "unavailable");
      yield* mcpRound();
      assert.equal((yield* rowOf("work")).proved_at, undefined);
      // Once nobody can still be signing in, a proof is kept through an outage again.
      yield* becomes(serverOf(world), 13 * MINUTE, "ready");
      yield* mcpRound();
      yield* TestClock.adjust("2 hours");
      yield* mcpRound();
      yield* becomes(serverOf(world), 3 * HOUR, "unavailable");
      const { proved_at: at } = yield* rowOf("work");
      assert.equal(Date.parse(at ?? ""), 13 * MINUTE);
    }),
    world
  );
});

test("a clock set back does not make one no a second, nor put a check off", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* setBack() {
      yield* added(world, "work");
      serverOf(world).answer = { outcome: "account_refused" };
      yield* mcpChecks.create("cloudflare-work", {
        checked_at: 60 * HOUR,
        first_no_at: 60 * HOUR,
        retry: { attempts: 1, next: 60 * HOUR + 5 * MINUTE },
        server: "cloudflare-work",
        since: 0,
      });
      yield* TestClock.adjust("1 hour");
      yield* mcpRound();
      yield* TestClock.adjust("4 minutes");
      yield* mcpRound();
      assert.equal(asked(world), 0, "five minutes after the first, as ever");
      assert.equal((yield* rowOf("work")).proof, "unreachable");
      yield* TestClock.adjust("1 minute");
      yield* mcpRound();
      assert.equal((yield* rowOf("work")).proof, "refused");
    }),
    world
  );
});

test("mcp-client's time of a clock set back since holds up nobody", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* ahead() {
      yield* added(world, "one", 48 * HOUR);
      yield* added(world, "two", 48 * HOUR);
      yield* TestClock.adjust("7 hours");
      for (let minute = 0; minute < 10; minute += 1) {
        yield* mcpRound();
        yield* TestClock.adjust("1 minute");
      }
      assert.equal(asked(world), 2, "each once");
      assert.equal(standing(yield* rowOf("one")), "proved 420");
      assert.equal(standing(yield* rowOf("two")), "proved 421");
    }),
    world
  );
});

test("a refusal stands when the clock set back catches up, and is asked about once an hour", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* catchesUp() {
      yield* TestClock.setTime(48 * HOUR);
      yield* added(world, "work", 48 * HOUR);
      yield* mcpRound();
      yield* TestClock.setTime(10 * HOUR);
      serverOf(world).answer = { outcome: "unpaid" };
      yield* mcpRound();
      assert.equal(asked(world), 1, "nobody knows how long ago it worked");
      assert.equal(standing(yield* rowOf("work")), "unpaid 600");
      for (let minute = 0; minute < 59; minute += 1) {
        yield* TestClock.adjust("1 minute");
        yield* mcpRound();
      }
      assert.equal(asked(world), 1);
      yield* TestClock.adjust("1 minute");
      yield* mcpRound();
      assert.equal(asked(world), 2);
      yield* TestClock.setTime(48 * HOUR);
      assert.equal(standing(yield* rowOf("work")), "unpaid 600");
      yield* mcpRound();
      assert.equal(standing(yield* rowOf("work")), "unpaid 600");
    }),
    world
  );
});

test("a sign-in that ended just before the clock was set back wears nothing of the one before", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* justBefore() {
      yield* added(world, "work");
      yield* TestClock.setTime(20 * HOUR);
      serverOf(world).answer = { outcome: "unpaid" };
      yield* mcpRound();
      yield* mcpSigningIn("cloudflare-work");
      yield* becomes(serverOf(world), 20 * HOUR + MINUTE);
      yield* TestClock.setTime(10 * HOUR);
      assert.equal(standing(yield* rowOf("work")), "proved 600");
      serverOf(world).answer = { outcome: "account_refused" };
      yield* mcpRound();
      assert.equal(
        standing(yield* rowOf("work")),
        "unreachable 600",
        "the new person's first no"
      );
    }),
    world
  );
});

test("a sign-in begun after the clock was set back and given up costs the account nothing", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* givenUp() {
      yield* TestClock.setTime(48 * HOUR);
      yield* added(world, "work", 48 * HOUR);
      yield* mcpRound();
      yield* TestClock.setTime(10 * HOUR);
      yield* mcpSigningIn("cloudflare-work");
      yield* mcpRound();
      yield* TestClock.adjust("61 minutes");
      yield* mcpRound();
      yield* becomes(serverOf(world), 12 * HOUR, "unavailable");
      const row = yield* rowOf("work");
      assert.equal(row.proof, "unreachable");
      assert.equal(Date.parse(row.proved_at ?? ""), 10 * HOUR);
    }),
    world
  );
});

test("a sign-in begun while the server is away keeps the proof until it changes the account", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* begunAway() {
      yield* added(world, "work");
      yield* mcpRound();
      yield* becomes(serverOf(world), 10 * MINUTE, "unavailable");
      yield* mcpRound();
      yield* TestClock.adjust("1 minute");
      yield* mcpSigningIn("cloudflare-work");
      yield* mcpRound();
      assert.equal(Date.parse((yield* rowOf("work")).proved_at ?? ""), 0);
      yield* becomes(serverOf(world), 12 * MINUTE, "connecting");
      assert.equal((yield* rowOf("work")).proved_at, undefined);
    }),
    world
  );
});

test("a check written while the accounts are read is no clock set back", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* written() {
      yield* added(world, "work");
      yield* TestClock.adjust("1 hour");
      yield* mcpChecks.create("cloudflare-work", {
        checked_at: HOUR + 300,
        proved_at: HOUR + 300,
        server: "cloudflare-work",
        since: 0,
      });
      yield* mcpRound();
      assert.equal(asked(world), 0);
    }),
    world
  );
});

test("a sign-in begun right after the server went away, and given up, costs nothing", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* rightAfter() {
      yield* added(world, "work");
      serverOf(world).answer = { outcome: "unpaid" };
      yield* TestClock.adjust(`${EVERY} hours`);
      yield* mcpRound();
      // No round sees it before the person signs in.
      yield* becomes(serverOf(world), 6 * HOUR + 10_000, "unavailable");
      yield* mcpSigningIn("cloudflare-work");
      yield* TestClock.adjust("1 minute");
      yield* mcpRound();
      const row = yield* rowOf("work");
      assert.deepEqual(
        [row.proof, row.proved_at !== undefined],
        ["unpaid", true]
      );
    }),
    world
  );
});

test("a sign-in begun while an answer is being kept is not forgotten over it", async () => {
  let slow = false;
  const world = mcpWorld({
    intercept: ({ functionId, payload }, proceed) =>
      slow &&
      functionId === "state::set" &&
      JSON.stringify(payload).includes("connect.mcp-checks")
        ? Effect.sleep("10 seconds").pipe(Effect.andThen(proceed))
        : proceed,
  });
  await timed(
    Effect.gen(function* overlapping() {
      yield* added(world, "work");
      yield* mcpRound();
      serverOf(world).answer = { outcome: "unpaid" };
      slow = true;
      const press = yield* Effect.forkChild(
        mcpAccountsCheckLive.handler({ label: "work", service: "cloudflare" })
      );
      yield* TestClock.adjust("1 second");
      const signing = yield* Effect.forkChild(mcpSigningIn("cloudflare-work"));
      yield* TestClock.adjust("1 minute");
      yield* Fiber.join(press);
      yield* Fiber.join(signing);
      slow = false;
      assert.equal((yield* rowOf("work")).proof, "unpaid");
      yield* becomes(serverOf(world), 2 * MINUTE, "unavailable");
      const row = yield* rowOf("work");
      assert.deepEqual([row.proof, row.proved_at], ["unreachable", undefined]);
    }),
    world
  );
});

test("a sign-in on mcp-client's own page that ends between two rounds counts too", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* elsewhere() {
      yield* added(world, "work");
      serverOf(world).answer = { outcome: "unpaid" };
      yield* TestClock.adjust(`${EVERY} hours`);
      yield* mcpRound();
      yield* mcpLoginChangedLive.handler({
        input: { server: "cloudflare-work" },
      });
      yield* becomes(serverOf(world), 6 * HOUR + 20_000, "unavailable");
      const row = yield* rowOf("work");
      assert.deepEqual([row.proof, row.proved_at], ["unreachable", undefined]);
    }),
    world
  );
});

test("a sign-in that is declined can end no later for that, and an unknown server leaves nothing", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* declined() {
      yield* added(world, "work");
      yield* mcpRound();
      yield* mcpSigningIn("cloudflare-work");
      yield* TestClock.adjust("9 minutes");
      yield* mcpLoginChangedLive.handler({
        input: { server: "cloudflare-work" },
      });
      yield* mcpLoginChangedLive.handler({ input: { server: "nobody" } });
      assert.deepEqual(
        (yield* mcpChecks.list).map(({ server }) => server),
        ["cloudflare-work"]
      );
      yield* TestClock.adjust("52 minutes");
      yield* mcpRound();
      yield* becomes(serverOf(world), 62 * MINUTE, "unavailable");
      assert.equal(Date.parse((yield* rowOf("work")).proved_at ?? ""), 0);
    }),
    world
  );
});

test("a session that changes at every check is asked ever less often, and holds up nobody", async () => {
  let changes = 0;
  const world = mcpWorld({
    intercept: ({ functionId, payload }, proceed) =>
      functionId === mcpServersCheck.id &&
      JSON.stringify(payload).includes("cloudflare-one")
        ? Effect.sync(() => {
            changes += 1;
            serverOf(world, "one").since = 7 * HOUR + changes;
          }).pipe(Effect.andThen(proceed))
        : proceed,
  });
  await timed(
    Effect.gen(function* flapping() {
      yield* added(world, "one", 1);
      yield* added(world, "two", 2);
      yield* TestClock.adjust(`${EVERY + 1} hours`);
      for (let minute = 0; minute < 30; minute += 1) {
        yield* mcpRound();
        yield* TestClock.adjust("1 minute");
      }
      assert.ok(changes <= 5, `${changes} checks in half an hour`);
      assert.ok(Date.parse((yield* rowOf("two")).proved_at ?? "") > HOUR);
    }),
    world
  );
});

test("a sign-in whose beginning was missed counts, though an older one was noted and is over", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* missed() {
      yield* added(world, "work");
      serverOf(world).answer = { outcome: "unpaid" };
      yield* TestClock.adjust(`${EVERY} hours`);
      yield* mcpRound();
      yield* mcpSigningIn("cloudflare-work");
      yield* TestClock.adjust("60 minutes");
      // No round has looked since that one was over.
      yield* mcpLoginChangedLive.handler({
        input: { server: "cloudflare-work" },
      });
      yield* becomes(serverOf(world), 7 * HOUR + 1000, "unavailable");
      const row = yield* rowOf("work");
      assert.deepEqual([row.proof, row.proved_at], ["unreachable", undefined]);
    }),
    world
  );
});

test("a sign-in that ends right after it is read as open is not taken for a change before it", async () => {
  let reads = 0;
  const world = mcpWorld({
    intercept: ({ functionId }, proceed) =>
      functionId === "mcp-client::servers::list" && reads > 0
        ? proceed.pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                reads -= 1;
                Object.assign(serverOf(world), {
                  since: 6 * HOUR + 1,
                  state: "unavailable",
                });
              })
            ),
            Effect.as({
              servers: [
                {
                  login: { pending: true },
                  name: "cloudflare-work",
                  since: 0,
                  state: "ready",
                },
              ],
            })
          )
        : proceed,
  });
  await timed(
    Effect.gen(function* between() {
      yield* added(world, "work");
      serverOf(world).answer = { outcome: "unpaid" };
      yield* TestClock.adjust(`${EVERY} hours`);
      yield* mcpRound();
      reads = 1;
      yield* mcpLoginChangedLive.handler({
        input: { server: "cloudflare-work" },
      });
      assert.equal(reads, 0);
      yield* TestClock.adjust("1 minute");
      yield* mcpRound();
      const row = yield* rowOf("work");
      assert.deepEqual([row.proof, row.proved_at], ["unreachable", undefined]);
    }),
    world
  );
});

test("a wait the server named holds when the clock is set back", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* named() {
      yield* TestClock.setTime(48 * HOUR);
      yield* added(world, "work", 40 * HOUR);
      yield* mcpChecks.create("cloudflare-work", {
        ask_again: { attempts: 1, next: 49 * HOUR },
        proved_at: 48 * HOUR,
        server: "cloudflare-work",
        since: 40 * HOUR,
        wait_until: 49 * HOUR,
      });
      yield* TestClock.setTime(10 * HOUR);
      yield* mcpRound();
      yield* TestClock.adjust("59 minutes");
      yield* mcpRound();
      assert.equal(asked(world), 0);
      yield* TestClock.adjust("1 minute");
      yield* mcpRound();
      assert.equal(asked(world), 1);
    }),
    world
  );
});

test("a session that connects again just before it is asked does not wear off its refusal", async () => {
  const world = mcpWorld({
    intercept: ({ functionId }, proceed) =>
      functionId === mcpServersCheck.id
        ? Effect.sync(() => {
            const server = serverOf(world);
            if (server.since === 0) {
              server.since = 6 * HOUR + 1;
            }
          }).pipe(Effect.andThen(proceed))
        : proceed,
  });
  await timed(
    Effect.gen(function* between() {
      yield* added(world, "work");
      yield* mcpRound();
      serverOf(world).answer = { outcome: "unpaid" };
      yield* TestClock.adjust(`${EVERY} hours`);
      yield* mcpRound();
      yield* TestClock.adjust("1 minute");
      yield* mcpRound();
      assert.equal((yield* rowOf("work")).proof, "unpaid", "asked once more");
      yield* TestClock.adjust("1 minute");
      yield* mcpRound();
      assert.equal((yield* rowOf("work")).proof, "unpaid");
      assert.equal(asked(world), 2);
    }),
    world
  );
});

test("a round that read the list before Check now did takes nothing back", async () => {
  let slow = false;
  const world = mcpWorld({
    intercept: ({ functionId }, proceed) =>
      slow && functionId === "agent-guard::status"
        ? Effect.sleep("2 seconds").pipe(Effect.andThen(proceed))
        : proceed,
  });
  await timed(
    Effect.gen(function* older() {
      yield* added(world, "work");
      yield* mcpRound();
      yield* TestClock.adjust("1 minute");
      slow = true;
      const round = yield* Effect.forkChild(mcpRound());
      yield* TestClock.adjust("1 second");
      slow = false;
      Object.assign(serverOf(world), {
        answer: { outcome: "unpaid" },
        since: MINUTE + 500,
      });
      yield* mcpAccountsCheckLive.handler({
        label: "work",
        service: "cloudflare",
      });
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(round);
      yield* mcpRound();
      assert.equal((yield* rowOf("work")).proof, "unpaid");
    }),
    world
  );
});

test("a clock that jumps ahead ends no sign-in and makes no no a second", async () => {
  const world = mcpWorld();
  // The machine's own clock, which someone sets, and beside it the time that really passes.
  let own = 48 * HOUR;
  let real = 0;
  const later = (ms: number) => {
    own += ms;
    real += ms;
  };
  const clock: typeof Clock.Clock.Service = {
    currentTimeMillis: Effect.sync(() => own),
    currentTimeMillisUnsafe: () => own,
    currentTimeNanos: Effect.sync(() => BigInt(own) * 1_000_000n),
    currentTimeNanosUnsafe: () => BigInt(own) * 1_000_000n,
    monotonicTimeNanos: Effect.sync(() => BigInt(real) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(real) * 1_000_000n,
    // No time passes by itself, so no timeout runs out.
    sleep: () => Effect.never,
  };
  succeeded(
    await world.run(
      Effect.gen(function* jumps() {
        yield* added(world, "work", own);
        yield* mcpRound();
        own = 10 * HOUR;
        serverOf(world).answer = { outcome: "account_refused" };
        yield* mcpRound();
        assert.equal((yield* rowOf("work")).proof, "unreachable");
        yield* mcpSigningIn("cloudflare-work");
        later(MINUTE);
        own += 38 * HOUR;
        yield* mcpRound();
        assert.equal((yield* rowOf("work")).proof, "unreachable", "one minute");
        later(5 * MINUTE);
        yield* mcpRound();
        assert.equal((yield* rowOf("work")).proof, "refused");
        Object.assign(serverOf(world), { since: own, state: "unavailable" });
        const row = yield* rowOf("work");
        assert.deepEqual(
          [row.proof, row.proved_at],
          ["unreachable", undefined],
          "the sign-in could still end"
        );
      }).pipe(Effect.provideService(Clock.Clock, clock))
    )
  );
});

test("a record that cannot be read is replaced, and the account asked as ever", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* unreadable() {
      yield* added(world, "work");
      yield* call(stateSet, {
        key: "cloudflare-work",
        scope: "connect.mcp-checks",
        value: { broken: true },
      });
      yield* TestClock.adjust("7 hours");
      for (let minute = 0; minute < 5; minute += 1) {
        yield* mcpRound();
        yield* TestClock.adjust("1 minute");
      }
      assert.equal(asked(world), 1);
    }),
    world
  );
});

test("an answer about a session that is gone by then is not kept", async () => {
  const world = mcpWorld({
    intercept: ({ functionId }, proceed) =>
      functionId === mcpServersCheck.id
        ? Effect.sleep("2 minutes").pipe(Effect.andThen(proceed))
        : proceed,
  });
  await timed(
    Effect.gen(function* late() {
      yield* added(world, "work");
      yield* mcpRound();
      serverOf(world).answer = { outcome: "unpaid" };
      const press = yield* Effect.forkChild(
        mcpAccountsCheckLive.handler({ label: "work", service: "cloudflare" })
      );
      yield* TestClock.adjust("30 seconds");
      yield* mcpSigningIn("cloudflare-work");
      yield* becomes(serverOf(world), MINUTE);
      yield* mcpRound();
      yield* TestClock.adjust("2 minutes");
      yield* Fiber.join(press);
      assert.equal(standing(yield* rowOf("work")), "proved 1");
    }),
    world
  );
});

test("a sign-in that came to nothing costs the account no proof, once it can end no more", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* abandoned() {
      // Begun before connect ever looked at the account.
      yield* added(world, "work");
      yield* TestClock.adjust("1 minute");
      yield* mcpSigningIn("cloudflare-work");
      yield* mcpRound();
      yield* TestClock.adjust("61 minutes");
      yield* mcpRound();
      yield* becomes(serverOf(world), 2 * HOUR, "unavailable");
      yield* TestClock.adjust("1 hour");
      const row = yield* rowOf("work");
      assert.equal(row.proof, "unreachable");
      assert.equal(Date.parse(row.proved_at ?? ""), 0);
    }),
    world
  );
});

test("a sign-in begun before the account was ever looked at counts too", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* early() {
      yield* added(world, "work");
      yield* TestClock.adjust("1 minute");
      yield* mcpSigningIn("cloudflare-work");
      yield* mcpRound();
      yield* becomes(serverOf(world), 2 * MINUTE, "unavailable");
      assert.equal((yield* rowOf("work")).proved_at, undefined);
    }),
    world
  );
});

test("an account whose check cannot be made holds up nobody, and is tried ever less often", async () => {
  const world = mcpWorld({
    intercept: ({ functionId, payload }, proceed) =>
      functionId === mcpServersCheck.id &&
      JSON.stringify(payload).includes("cloudflare-one")
        ? Effect.fail(
            new CallFailed({ code: "TIMEOUT", functionId, message: "silent" })
          )
        : proceed,
  });
  await timed(
    Effect.gen(function* stuck() {
      yield* added(world, "one", 1);
      yield* added(world, "two", 2);
      yield* TestClock.adjust(`${EVERY + 1} hours`);
      for (let minute = 0; minute < 30; minute += 1) {
        yield* mcpRound();
        yield* TestClock.adjust("1 minute");
      }
      assert.equal(asked(world), 5, "one at 0, 1, 6 and 21 minutes, two once");
      assert.equal((yield* rowOf("one")).proof, "unreachable");
      assert.equal(
        Date.parse((yield* rowOf("two")).proved_at ?? "") > HOUR,
        true
      );
    }),
    world
  );
});

test("an engine whose mcp-client keeps nothing for connect is not asked", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* unmanaged() {
      yield* added(world, "work");
      world.mcp.breaks.set("mcp-client::managed::list", "NOT_OWNER");
      yield* TestClock.adjust("7 hours");
      assert.equal(yield* mcpRound(), "nothing");
      assert.equal(asked(world), 0);
      // What its connection proved is kept all the same.
      yield* becomes(serverOf(world), 7 * HOUR, "unavailable");
      const row = yield* rowOf("work");
      assert.equal(Date.parse(row.proved_at ?? ""), 0);
    }),
    world
  );
});

test("while mcp-client does not answer, nothing is forgotten and nothing asked", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* silent() {
      yield* added(world, "work");
      yield* mcpRound();
      world.mcp.running = false;
      yield* TestClock.adjust("7 hours");
      yield* mcpRound();
      assert.equal((yield* mcpChecks.list).length, 1);
      const row = yield* rowOf("work");
      assert.deepEqual([row.state, row.proof], ["unknown", undefined]);
    }),
    world
  );
});

test("an entry set up by hand is checked the same way, by the row the page shows", async () => {
  const sent: unknown[] = [];
  let outcome = "answered";
  const entry = manualServer("notes-main", { state: "ready" });
  const world = manualWorld([entry], [], ({ functionId, payload }) => {
    if (functionId !== mcpServersCheck.id) {
      return;
    }
    sent.push(payload);
    return Effect.succeed({ outcome });
  });
  await timed(
    Effect.gen(function* byHand() {
      const row = Effect.map(mcpAccountsListLive.handler({}), ({ manual }) => {
        assert.ok(manual?.[0]);
        return manual[0];
      });
      yield* TestClock.adjust("1 minute");
      const shown = yield* row;
      assert.equal(shown.proof, "proved");
      const press = mcpAccountsCheckLive.handler({
        revision: shown.revision,
        server: "notes-main",
      });
      yield* TestClock.adjust("9 minutes");
      assert.deepEqual(yield* press, { checked: true });
      assert.equal(Date.parse((yield* row).proved_at ?? ""), 10 * MINUTE);
      assert.deepEqual(sent, [
        { manual_fingerprint: fingerprint, manual_server: "notes-main" },
      ]);

      outcome = "unpaid";
      yield* TestClock.adjust(`${EVERY} hours`);
      yield* mcpRound();
      const unpaid = yield* row;
      assert.equal(unpaid.proof, "unpaid");
      assert.match(unpaid.last_error ?? "", /^This server wants/u);
      assert.equal(sent.length, 2);

      // Its server is away for days: neither the refusal nor the last proof is forgotten.
      Object.assign(world.native.servers[0] ?? {}, { state: "unavailable" });
      yield* TestClock.adjust("2 days");
      yield* mcpRound();
      const away = yield* row;
      assert.equal(away.proof, "unpaid");
      assert.equal(Date.parse(away.proved_at ?? ""), 10 * MINUTE);

      // Signed out: what is known of it goes.
      Object.assign(world.native.servers[0] ?? {}, { state: "needs_login" });
      yield* mcpRound();
      assert.deepEqual(yield* mcpChecks.list, []);
    }),
    world
  );
});

test("a public server is asked like any other, and another worker's never is", async () => {
  const sent: unknown[] = [];
  const world = manualWorld(
    [
      manualServer("notes-open", { auth: "none", state: "ready" }),
      manualServer("notes-theirs", { manual: false, state: "ready" }),
      manualServer("notes-theirs-too", {
        login: { pending: true },
        manual: false,
      }),
    ],
    [],
    ({ functionId, payload }) => {
      if (functionId !== mcpServersCheck.id) {
        return;
      }
      sent.push(payload);
      return Effect.succeed({ outcome: "answered" });
    }
  );
  await timed(
    Effect.gen(function* asksItsOwn() {
      yield* TestClock.adjust("1 minute");
      yield* mcpRound();
      assert.deepEqual(sent, []);
      yield* TestClock.adjust(`${EVERY} hours`);
      yield* mcpRound();
      yield* mcpRound();
      assert.deepEqual(sent, [
        { manual_fingerprint: fingerprint, manual_server: "notes-open" },
      ]);
      // Nor is anything kept of it when a sign-in to it begins or ends.
      yield* Effect.forEach(["notes-theirs", "notes-theirs-too"], (server) =>
        mcpLoginChangedLive.handler({ input: { server } })
      );
      const { manual = [] } = yield* mcpAccountsListLive.handler({});
      assert.deepEqual(
        manual.map(({ proof, server }) => [server, proof]),
        [
          ["notes-open", "proved"],
          ["notes-theirs", undefined],
          ["notes-theirs-too", undefined],
        ]
      );
      const theirs = manual.find(({ server }) => server === "notes-theirs");
      assert.ok(theirs);
      assert.deepEqual(yield* mcpAccountsCheckLive.handler(theirs), {
        checked: false,
      });
      const kept = yield* mcpChecks.list;
      assert.deepEqual(
        kept.map(({ server }) => server),
        ["notes-open"]
      );
    }),
    world
  );
});

test("what a refusal says is something its row offers", async () => {
  const world = mcpWorld();
  await timed(
    Effect.gen(function* words() {
      yield* added(world, "work");
      const said = [];
      for (const refusal of ["refused", "unpaid"] as const) {
        yield* mcpChecks.set("cloudflare-work", {
          refusal,
          server: "cloudflare-work",
          since: 0,
        });
        said.push((yield* rowOf("work")).last_error);
      }
      // It has no key, and Check now is there only while it is connected.
      assert.deepEqual(said, [
        "Cloudflare knows this account but doesn't allow what is needed with it. Sign in again and allow that access.",
        "Cloudflare wants this account paid for before it can be used. Sort that out at Cloudflare.",
      ]);
      assert.match(whyByHand("oauth")("refused").text, /Sign in again/u);
      for (const auth of ["bearer", "client_credentials", "header"] as const) {
        const { text } = whyByHand(auth)("refused");
        assert.match(text, /in its settings/u);
        assert.doesNotMatch(text, /sign/iu);
      }
      const { text: open } = whyByHand("none")("refused");
      assert.match(open, /in its settings|Check its settings/u);
      assert.doesNotMatch(open, /key|again/iu);
    }),
    world
  );
});

test("a page that shows an older row of an entry set up by hand is refused", async () => {
  const world = mcpWorld();
  const exit = await world.run(
    mcpAccountsCheckLive.handler({
      revision: "0".repeat(64),
      server: "notes-main",
    })
  );
  assert.equal(refusalOf(exit).code, "changed");
});
