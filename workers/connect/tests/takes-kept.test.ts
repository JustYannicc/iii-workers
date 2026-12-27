// A key somebody kept on this server before its row could take one: a declaration that says so
// (takes_kept) has connect connect it, with no paste, and from then on it is a key like any other. And
// a key only its own program can check: the browser says how that program's last launch went.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { browserChromium, workersList } from "../src/callees.ts";
import type { Service } from "../src/contracts.ts";
import { copies } from "../src/declared-copy-records.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { registerDeclared } from "../src/declared.ts";
import {
  checkAccountLive,
  checkAccountsLive,
  listAccountsLive,
  removeAccountLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { listServicesLive } from "../src/services.ts";
import { statusFrom } from "../ui/src/one-flow/account-status.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const base = provider.service.api.base_url;

const LICENCE = "STEALTH_LICENCE_KEY";
const KEY = "st_kept-by-a-script-1";

/** A licence whose own program checks it, at each launch in iii's browser. */
const licence: Service = {
  api: { base_url: base },
  auth: {
    checked_by: { browser: { provider: "stealth", refused_exits: [77] } },
    in: "header",
    name: "authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  connecting: { key_from: { url: "https://stealth.example.com/keys" } },
  id: "stealth",
  name: "Stealth",
};
const ENTRY = {
  description: licence,
  owner: "stealth",
  store_as: { readers: ["stealth"], secret: LICENCE },
  takes_kept: true,
  value: { characters: "alphanumeric_dash", prefix: "st_" },
};

type Entry = Omit<typeof ENTRY, "takes_kept"> & { takes_kept?: boolean };

type Launch = NonNullable<(typeof browserChromium.output.Type)["provider"]>;

interface Browser {
  launch: Launch | undefined;
}

const declarationsOf = (...entries: readonly unknown[]): Declarations => ({
  entries: judge(entries, true),
  file: "read",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

/** A world with one declaration, whose browser says `browser.launch` of its last launch. */
const world = (entry: Entry = ENTRY) => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  const declarations = declarationsOf(entry);
  const browser: Browser = { launch: undefined };
  const engine = serve(
    implement(workersList, () =>
      Effect.succeed({
        workers: [{ name: "stealth", status: "connected", version: "1.0.0" }],
      })
    ),
    implement(browserChromium, () =>
      Effect.sync(() =>
        browser.launch === undefined ? {} : { provider: browser.launch }
      )
    )
  );
  const within = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(Declared, declarations),
      Effect.provide(engine)
    );
  const drawn = within(
    Effect.gen(function* drawn() {
      const listed = yield* listServicesLive.handler({});
      const { accounts } = yield* listAccountsLive.handler({});
      const suite = suitesOf(listed.services, accounts).find(
        ({ id }) => id === "stealth"
      );
      assert.ok(suite, "the page draws it");
      const [account] = suite.accounts;
      return {
        account: account?.account ?? "",
        accounts: suite.accounts.length,
        keptElsewhere: suite.declared?.keptElsewhere,
        status: account === undefined ? undefined : statusFrom(suite, account),
      };
    })
  );
  const row = async () => {
    const exit = await opened.run(drawn);
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  return { browser, made, row, run: opened.run, within };
};

const succeeded = <A, E>(exit: Exit.Exit<A, E>): A => {
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const launched = (at: number, more: Partial<Launch> = {}): Launch => ({
  state: "launched",
  timestamp: at,
  worker: "stealth",
  ...more,
});
const refusedAt = (at: number): Launch =>
  launched(at, { code: "launch_failed", exit_code: 77, state: "failed" });

const round = checkAccountsLive.handler({});
const started = registerDeclared.pipe(Effect.andThen(round));

test("a key a script kept is connected by itself, and Connected once its program ran with it", async () => {
  const { browser, made, row, run, within } = world();
  made.secrets.set(LICENCE, `${KEY}\n`);
  succeeded(await run(within(registerDeclared)));
  const before = await row();
  assert.equal(before.accounts, 0);
  succeeded(await run(within(round)));
  const waiting = await row();
  assert.equal(waiting.accounts, 1, "nobody pasted it");
  assert.equal(waiting.keptElsewhere, false, "the kept key is its copy now");
  assert.equal(waiting.status?.state, undefined, "nothing shows it yet");
  assert.match(waiting.status?.said ?? "", /next time iii's browser starts/u);

  // It ran before connect took the key over: with this very key.
  const at = Date.now() - 60_000;
  browser.launch = launched(at);
  succeeded(await run(within(round)));
  const working = await row();
  assert.equal(working.status?.state, "connected");
  assert.equal(working.status?.workedAt, at);
  assert.equal(made.secrets.get(LICENCE), KEY);
  assert.deepEqual(made.readersOf.get(LICENCE), ["stealth"]);
  assert.doesNotMatch(
    JSON.stringify([made.events, made.records("connect.accounts"), working]),
    /kept-by-a-script/u,
    "nothing says the key"
  );
});

test("a key taken over is replaced and removed as any other, and is not taken over again once removed", async () => {
  const { browser, made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  browser.launch = launched(Date.now() - 60_000);
  succeeded(await run(within(started)));
  const first = await row();
  assert.equal(first.status?.state, "connected");
  const named = { account: first.account, service: "stealth" };

  succeeded(
    await run(within(linkNewKeyLive.handler({ ...named, key: "st_second-2" })))
  );
  assert.equal(made.secrets.get(LICENCE), "st_second-2");
  succeeded(await run(within(round)));
  const replaced = await row();
  assert.equal(
    replaced.status?.state,
    undefined,
    "the launch before says nothing of the new key"
  );
  browser.launch = launched(Date.now() + 60_000);
  succeeded(await run(within(checkAccountLive.handler(named))));
  const checked = await row();
  assert.equal(checked.status?.state, "connected");

  succeeded(await run(within(removeAccountLive.handler(named))));
  succeeded(await run(within(round)));
  const removed = await row();
  assert.equal(removed.accounts, 0);
  assert.equal(made.secrets.has(LICENCE), false);
  assert.deepEqual(succeeded(await run(within(copies.list))), []);
});

test("a launch the program ended because of the key asks for another; any other failed launch, and one of another provider, say nothing", async () => {
  const { browser, made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  const at = Date.now() - 60_000;
  browser.launch = launched(at);
  succeeded(await run(within(started)));
  const says = async (launch: Launch) => {
    browser.launch = launch;
    succeeded(await run(within(checkAccountsLive.handler({ force: true }))));
    const { status } = await row();
    return status?.state;
  };
  assert.equal(
    await says({ ...refusedAt(at + 1000), exit_code: 78 }),
    "connected",
    "its server could not be reached"
  );
  assert.equal(
    await says({ ...refusedAt(at + 2000), worker: "another" }),
    "connected"
  );
  assert.equal(await says(refusedAt(at + 3000)), "needs_sign_in");
});

/** What a round leaves of a key kept under the name of `entry`: all of it, or a failed test. */
const leavesAlone = async (entry: Entry, value: string) => {
  const { made, row, run, within } = world(entry);
  made.secrets.set(LICENCE, value);
  succeeded(await run(within(started)));
  const left = await row();
  assert.equal(left.accounts, 0);
  assert.equal(left.keptElsewhere, true);
  assert.equal(made.secrets.get(LICENCE), value);
  assert.deepEqual(succeeded(await run(within(copies.list))), []);
};

test("a kept key that is not this service's is left alone, and so is one whose entry does not say so", async () => {
  await leavesAlone(ENTRY, "something-else");
  const { takes_kept: _taken, ...asked } = ENTRY;
  await leavesAlone(asked, KEY);
});

test("a key somebody writes over connect's copy is never taken over while the service has an account", async () => {
  const { made, row, run, within } = world();
  succeeded(await run(within(registerDeclared)));
  succeeded(
    await run(
      within(linkNewKeyLive.handler({ key: "st_mine-1", service: "stealth" }))
    )
  );
  made.secrets.set(LICENCE, KEY);
  succeeded(await run(within(round)));
  const still = await row();
  assert.equal(still.accounts, 1);
  assert.equal(made.secrets.get(LICENCE), KEY, "not written over");
});

test("takes_kept is for one key under one name that something tells from any other", () => {
  const { value: _value, ...untold } = ENTRY;
  const reasons = [
    { ...ENTRY, kind: "one_time" },
    { ...ENTRY, store_as: { readers: [], secret: "STEALTH_{ACCOUNT}_KEY" } },
    untold,
    ENTRY,
  ].map((entry) => judge([entry], true)[0]?.reason);
  assert.deepEqual(reasons, [
    "takes_kept_unfit",
    "takes_kept_unfit",
    "takes_kept_unfit",
    undefined,
  ]);
});
