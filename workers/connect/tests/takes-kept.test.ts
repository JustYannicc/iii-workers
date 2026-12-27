// A key somebody kept on this server before its row could take one: a declaration that says so
// (takes_kept) has connect connect it, with no paste, and from then on it is a key like any other. And
// a key only its own program can check: the browser says how that program's last launch went.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Redacted, Schema } from "effect";
import type { Types } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  accountsOf,
  saveAccount,
  services,
  storedAccount,
} from "../src/accounts.ts";
import { latestLaunch } from "../src/browser-launch.ts";
import { programVersion } from "../src/browser-program.ts";
import { browserChromium, functionsList, workersList } from "../src/callees.ts";
import { checkAccount, recoverKeys } from "../src/check.ts";
import type { Service } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { copies } from "../src/declared-copy-records.ts";
import { claimKept } from "../src/declared-copy-writes.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { takeOverKept } from "../src/declared-takeover.ts";
import { registerDeclared, replaceConsentLive } from "../src/declared.ts";
import { deliveries, keepCurrent } from "../src/delivery-records.ts";
import { fingerprintOf } from "../src/delivery-secrets.ts";
import {
  checkAccountLive,
  checkAccountsLive,
  listAccountsLive,
  removeAccountLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { say } from "../src/said.ts";
import { listServicesLive } from "../src/services.ts";
import { statusFrom } from "../ui/src/one-flow/account-status.ts";
import { accountsFrom } from "../ui/src/one-flow/from-rows.ts";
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

type Entry = Omit<typeof ENTRY, "takes_kept"> & {
  readonly kind?: string;
  readonly takes_kept?: boolean;
};

type Launch = NonNullable<(typeof browserChromium.output.Type)["provider"]>;

/**
 * What the program's worker says of a build. It answers anything here, as a worker of another make
 * might: what connect takes of it is connect's to decide.
 */
const stealthVersion = defineFunction({
  ...programVersion("stealth"),
  output: Schema.Unknown,
});
interface Said {
  readonly newer?: { readonly since: string; readonly version: string };
  readonly version?: string;
}

interface Browser {
  engine?: string;
  /** It does not answer. */
  isSilent?: boolean;
  launch: Launch | undefined;
  /** The builds the program's worker was asked about. */
  readonly askedFor: string[];
  /** What it answers; without it, it does not serve the function. */
  says?: Said | "nothing" | undefined;
  /** The worker the engine names for that function, where it is another. */
  servedBy?: string;
  /** The engine never says who serves a function. */
  engineHangs?: boolean;
}

const answerOf = ({ engine, launch }: Browser) => {
  const answer: Types.Mutable<typeof browserChromium.output.Type> = {};
  if (engine !== undefined) {
    answer.engine = engine;
  }
  if (launch !== undefined) {
    answer.provider = launch;
  }
  return answer;
};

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
  const browser: Browser = { askedFor: [], launch: undefined };
  const engine = serve(
    implement(workersList, () =>
      Effect.succeed({
        workers: [
          { name: "stealth", status: "connected", version: "1.0.0" },
          { name: "another", status: "connected", version: "1.0.0" },
        ],
      })
    ),
    implement(functionsList, ({ include_internal: internal }) =>
      Effect.suspend(() =>
        browser.engineHangs === true
          ? Effect.never
          : Effect.succeed({
              functions:
                internal === true && browser.says !== undefined
                  ? [
                      {
                        function_id: stealthVersion.id,
                        worker_name: browser.servedBy ?? "stealth",
                      },
                    ]
                  : [],
            })
      )
    ),
    implement(stealthVersion, ({ build }) =>
      Effect.suspend(() => {
        browser.askedFor.push(build);
        return browser.says === "nothing" || browser.says === undefined
          ? Effect.die(new Error("it does not say"))
          : Effect.succeed(browser.says);
      })
    ),
    implement(browserChromium, () =>
      Effect.suspend(() =>
        browser.isSilent === true
          ? Effect.die(new Error("the browser is away"))
          : Effect.succeed(answerOf(browser))
      )
    )
  );
  const running = Effect.provide(engine);
  const within = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provideService(Declared, declarations), running);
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
        listed: accounts.find(({ service }) => service === "stealth"),
        program: accountsFrom(suite)[0]?.program,
        status: account === undefined ? undefined : statusFrom(suite, account),
      };
    })
  );
  const row = async () => {
    const exit = await opened.run(drawn);
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  /** The name of the secret its one account keeps its key in. */
  const ownKey = async () => {
    const exit = await opened.run(accountsOf("stealth"));
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value[0]?.secret?.replace("secret://", "") ?? "";
  };
  const { run } = opened;
  return { browser, engine: running, made, ownKey, row, run, within };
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

const named = (account: string) => ({ account, service: "stealth" });

const paste = (key: string) =>
  linkNewKeyLive.handler({ key, service: "stealth" });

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

  // A launch from before connect took the key over may have had another one.
  browser.launch = launched(Date.now() - 60_000);
  succeeded(await run(within(round)));
  const earlier = await row();
  assert.equal(earlier.status?.state, undefined);
  browser.launch = refusedAt(Date.now() - 50_000);
  succeeded(await run(within(round)));
  const refusedBefore = await row();
  assert.equal(refusedBefore.status?.state, undefined);

  const at = Date.now() + 1000;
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
  succeeded(await run(within(started)));
  browser.launch = launched(Date.now());
  succeeded(await run(within(round)));
  const first = await row();
  assert.equal(first.status?.state, "connected");

  succeeded(
    await run(
      within(
        linkNewKeyLive.handler({ ...named(first.account), key: "st_second-2" })
      )
    )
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
  succeeded(await run(within(checkAccountLive.handler(named(first.account)))));
  const checked = await row();
  assert.equal(checked.status?.state, "connected");

  succeeded(await run(within(removeAccountLive.handler(named(first.account)))));
  succeeded(await run(within(round)));
  const removed = await row();
  assert.equal(removed.accounts, 0);
  assert.equal(made.secrets.has(LICENCE), false);
  assert.deepEqual(succeeded(await run(within(copies.list))), []);
});

test("a launch the program ended because of the key asks for another; one that failed otherwise says that it did not start; one of another provider says nothing", async () => {
  const { browser, made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(await run(within(started)));
  const at = Date.now() + 1000;
  const says = async (launch: Launch) => {
    browser.launch = launch;
    succeeded(await run(within(checkAccountsLive.handler({ force: true }))));
    const { status } = await row();
    return status?.state;
  };
  assert.equal(await says(launched(at)), "connected");
  // The next ones are of launches that ended: one under way says nothing yet.
  assert.equal(
    await says(launched(at + 200, { state: "installing" })),
    "connected"
  );
  assert.equal(
    await says({ ...refusedAt(at + 500), code: "install_pending" }),
    "error",
    "its new version was still on its way, so it did not run"
  );
  const downloading = await row();
  assert.match(
    downloading.status?.said ?? "",
    /Stealth was still downloading .* so it didn't run/u
  );
  assert.deepEqual(downloading.status?.fix, { does: "check" });
  assert.equal(await says(launched(at + 700)), "connected");
  assert.equal(
    await says({ ...refusedAt(at + 800), code: "settings_changed" }),
    "error",
    "the browser launched something else, whatever the reason"
  );
  assert.equal(
    await says({ ...refusedAt(at + 1000), exit_code: 78 }),
    "error",
    "its server could not be reached, and the browser runs without it"
  );
  const failed = await row();
  assert.match(failed.status?.said ?? "", /didn't start the last time/u);
  assert.deepEqual(failed.status?.fix, { does: "check" });
  assert.equal(await says(launched(at + 1500)), "connected");
  assert.equal(
    await says({ ...refusedAt(at + 2000), worker: "another" }),
    "connected"
  );
  assert.equal(await says(refusedAt(at + 3000)), "needs_sign_in");
  // The licence was renewed at the service, under the same key.
  assert.equal(
    await says({ ...refusedAt(at + 3500), exit_code: 78 }),
    "needs_sign_in"
  );
  assert.equal(await says(launched(at + 4000)), "connected");
});

test("what a launch without the program came to stays until one works, and goes once the browser asks for the program no more", async () => {
  const { browser, made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(await run(within(started)));
  const at = Date.now() + 1000;
  const says = async (launch: Launch | undefined) => {
    browser.launch = launch;
    succeeded(await run(within(round)));
    const { status } = await row();
    return { said: status?.said ?? "", state: status?.state };
  };
  const without = { ...refusedAt(at), code: "install_pending" };
  const underWay = launched(at + 200, { state: "installing" });
  // A key that never ran: the start under way takes nothing back.
  const first = await says(without);
  assert.equal(first.state, "error");
  assert.deepEqual(await says(underWay), first);
  assert.deepEqual(await says(launched(at + 300, { state: "unasked" })), first);
  // The browser is set to another program, or to none: nobody waits for this one's next start.
  const away = await says(undefined);
  assert.equal(away.state, undefined);
  assert.match(away.said, /next time iii's browser starts with it/u);

  const works = await says(launched(at + 1000));
  assert.equal(works.state, "connected");
  const again = { ...refusedAt(at + 2000), code: "settings_changed" };
  const failed = await says(again);
  assert.equal(failed.state, "error");
  assert.deepEqual(
    await says(launched(at + 2500, { state: "installing" })),
    failed
  );
  // A browser that does not answer says nothing, so nothing is taken back.
  browser.isSilent = true;
  assert.deepEqual(await says(again), failed);
  browser.isSilent = false;
  const other = await says(launched(at + 3000, { worker: "another" }));
  assert.equal(other.state, "connected", "its key worked, and is not doubted");

  assert.deepEqual(await says(again), failed);
  browser.engine = "lightpanda";
  const engine = await says(launched(at + 3500, { state: "unasked" }));
  assert.equal(engine.state, "connected", "no program is asked for there");
});

test("a check that began before another one wrote what a launch came to leaves that standing", async () => {
  const { browser, made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(await run(within(started)));
  const at = Date.now() + 1000;
  browser.launch = launched(at);
  succeeded(await run(within(round)));
  const [before] = succeeded(await run(within(accountsOf("stealth"))));
  assert.ok(before);
  browser.launch = { ...refusedAt(at + 1000), code: "install_pending" };
  succeeded(await run(within(round)));
  const failed = await row();
  assert.equal(failed.status?.state, "error");
  browser.launch = launched(at + 2000, { state: "installing" });
  succeeded(await run(within(checkAccount(licence, before))));
  const after = await row();
  assert.deepEqual(after.status, failed.status);
});

/** An account whose program the browser started as `build`, and what is said of it after a check. */
const startedAs = async (build: string | null) => {
  const made = world();
  made.made.secrets.set(LICENCE, KEY);
  succeeded(await made.run(made.within(started)));
  const at = Date.now() + 1000;
  made.browser.launch = launched(at, { build });
  const says = async (said: Browser["says"], launch?: Launch) => {
    made.browser.says = said;
    made.browser.launch = launch ?? made.browser.launch;
    succeeded(
      await made.run(made.within(checkAccountsLive.handler({ force: true })))
    );
    const now = await made.row();
    // A version says nothing against the account: whatever it is, the key works.
    return { ...now, works: now.listed?.proof };
  };
  return { ...made, at, says };
};

const daysAgo = (days: number) =>
  new Date(Date.now() - days * 24 * 3_600_000).toISOString();

test("the row says which version the browser last started, and a newer one once it is out for more than a day", async () => {
  const { browser, says } = await startedAs("stealth-1.2.3-x");
  const newest = await says({ version: "1.2.3" });
  assert.deepEqual(browser.askedFor.at(-1), "stealth-1.2.3-x");
  assert.equal(
    newest.program,
    "iii's browser last started with version 1.2.3."
  );

  const fresh = await says({
    newer: { since: daysAgo(0.9), version: "1.3.0" },
    version: "1.2.3",
  });
  assert.equal(fresh.program, newest.program, "it is out for less than a day");
  assert.deepEqual(fresh.listed?.program, { version: "1.2.3" });

  const old = await says({
    newer: { since: daysAgo(1.1), version: "1.3.0" },
    version: "1.2.3",
  });
  assert.match(
    old.program ?? "",
    /with version 1\.2\.3\. Version 1\.3\.0 is out\. .*next time it starts/u
  );
  assert.equal(old.status?.state, "connected");
  assert.equal(old.works, "proved");
  assert.equal(old.listed?.last_error, undefined);

  const taken = await says({ version: "1.3.0" });
  assert.equal(taken.program, "iii's browser last started with version 1.3.0.");
});

test("a launch that did not work names no version, whatever build it was to be", async () => {
  const { at, browser, says } = await startedAs("stealth-1.2.3-x");
  await says({ version: "1.2.3" });
  const asked = browser.askedFor.length;
  const failed = await says(
    { version: "1.3.0" },
    launched(at + 1000, {
      build: "stealth-1.3.0-x",
      code: "launch_failed",
      exit_code: 1,
      state: "failed",
    })
  );
  assert.equal(failed.status?.state, "error");
  assert.equal(failed.program, undefined);
  assert.equal(browser.askedFor.length, asked);
});

test("a worker that does not say, says no version, or does not own the function leaves the row without one, and Connected", async () => {
  const { browser, says } = await startedAs("stealth-1.2.3-x");
  for (const said of [undefined, "nothing", {}] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one check after the other
    const now = await says(said);
    assert.equal(now.program, undefined);
    assert.equal(now.works, "proved");
  }
  const asked = browser.askedFor.length;
  browser.servedBy = "another";
  const others = await says({ version: "9.9.9" });
  assert.equal(others.program, undefined);
  assert.equal(others.works, "proved");
  assert.equal(browser.askedFor.length, asked, "it is not even asked");

  const none = await startedAs(null);
  const unnamed = await none.says({ version: "1.2.3" });
  assert.equal(unnamed.program, undefined);
  assert.equal(unnamed.works, "proved");
});

test("a launch without the program takes its version off the row, and one that is still on its way does not", async () => {
  const { at, says } = await startedAs("stealth-1.2.3-x");
  const version = { version: "1.2.3" };
  const first = await says(version);
  assert.notEqual(first.program, undefined);
  const waiting = await says(
    version,
    launched(at + 1000, { build: "stealth-1.3.0-x", state: "installing" })
  );
  assert.equal(waiting.program, first.program);
  for (const without of [
    launched(at + 4000, { worker: "another" }),
    // The browser's worker began anew, and has started no browser yet.
    launched(at + 6000, { state: "unasked" }),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one start after the other
    const now = await says(version, without);
    assert.equal(now.program, undefined);
    assert.equal(now.status?.state, "connected");
    assert.equal(now.works, "proved");
    // oxlint-disable-next-line no-await-in-loop -- one start after the other
    const back = await says(
      version,
      launched(without.timestamp + 1000, { build: "stealth-1.2.3-x" })
    );
    assert.equal(back.program, first.program);
  }
});

test("while a new version is downloaded the row says only that, and no version", async () => {
  const { at, says } = await startedAs("stealth-1.2.3-x");
  const behind = {
    newer: { since: daysAgo(2), version: "1.3.0" },
    version: "1.2.3",
  };
  const before = await says(behind);
  assert.match(before.program ?? "", /Version 1\.3\.0 is out/u);
  const downloading = await says(
    behind,
    launched(at + 1000, {
      build: "stealth-1.3.0-x",
      code: "install_pending",
      state: "failed",
    })
  );
  assert.equal(downloading.program, undefined);
  assert.equal(downloading.listed?.program, undefined);
  assert.match(downloading.status?.said ?? "", /still downloading/u);
  const now = await says(
    { version: "1.3.0" },
    launched(at + 2000, { build: "stealth-1.3.0-x" })
  );
  assert.equal(now.program, "iii's browser last started with version 1.3.0.");
  assert.equal(now.status?.said, undefined);
});

test("a key changed in the store after a refusal brings no version back with it", async () => {
  const { at, ownKey, row, run, says, within } =
    await startedAs("stealth-1.2.3-x");
  const first = await says({ version: "1.2.3" });
  assert.notEqual(first.program, undefined);
  const refused = await says({ version: "1.3.0" }, refusedAt(at + 1000));
  assert.equal(refused.status?.state, "needs_sign_in");
  const name = await ownKey();
  succeeded(await run(within(recoverKeys(name))));
  const back = await row();
  assert.notEqual(back.status?.state, "needs_sign_in", "it is tried again");
  assert.equal(back.program, undefined, "1.3.0 was the last to be started");
});

test("a key its program takes again after a refusal shows the version it takes it with", async () => {
  const { at, says } = await startedAs("stealth-1.2.3-x");
  await says({ version: "1.2.3" });
  const refused = await says({ version: "1.2.3" }, refusedAt(at + 1000));
  assert.equal(refused.status?.state, "needs_sign_in");
  assert.equal(refused.program, undefined);
  const back = await says(
    { version: "1.3.0" },
    launched(at + 2000, { build: "stealth-1.3.0-x" })
  );
  assert.equal(back.status?.state, "connected");
  assert.equal(back.program, "iii's browser last started with version 1.3.0.");
});

test("an engine that does not say who serves the version holds a check up for seconds, not for its own time", async () => {
  const { browser, says } = await startedAs("stealth-1.2.3-x");
  browser.engineHangs = true;
  const began = Date.now();
  const now = await says({ version: "1.2.3" });
  assert.ok(Date.now() - began < 10_000);
  assert.equal(now.program, undefined);
  assert.equal(now.works, "proved");
});

test("a newer version that is none, or has no time, takes the whole answer with it", async () => {
  const { says } = await startedAs("stealth-1.2.3-x");
  for (const newer of [
    { since: daysAgo(3), version: "call.us" },
    { since: "long ago", version: "1.3.0" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one check after the other
    const now = await says({ newer, version: "1.2.3" });
    assert.equal(now.program, undefined);
    assert.equal(now.works, "proved");
  }
});

test("only what is a version is shown", async () => {
  const { says } = await startedAs("stealth-1.2.3-x");
  for (const version of [
    "Key-expired.sign-in-at.evil.example",
    "Sign in at evil.example/x",
    "1".repeat(41),
    "1.2.3-beta",
    "",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one check after the other
    const now = await says({ version });
    assert.equal(now.program, undefined, version);
    assert.equal(now.works, "proved");
  }
});

/** What a sign-in elsewhere says of an account whose own key is not in the store any more. */
const saidMissing = (account: string) =>
  Effect.gen(function* missing() {
    const stored = yield* storedAccount({ account, service: "stealth" });
    assert.ok(Option.isSome(stored));
    yield* (yield* Credentials).broken(
      licence,
      stored.value,
      say("credentials.no-key")
    );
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

test("a key given once on the page, before its entry kept accounts, is taken over and never deleted", async () => {
  const { takes_kept: _taken, ...rest } = ENTRY;
  const once = world({ ...rest, kind: "one_time" });
  succeeded(
    await once.run(
      once.within(
        registerDeclared.pipe(
          Effect.andThen(
            linkNewKeyLive.handler({ key: KEY, service: "stealth" })
          )
        )
      )
    )
  );
  assert.equal(once.made.secrets.get(LICENCE), KEY);
  // The same connect, started again with the entry as it is now.
  const now = Effect.provideService(Declared, declarationsOf(ENTRY));
  succeeded(await once.run(once.engine(registerDeclared.pipe(now))));
  assert.equal(once.made.secrets.get(LICENCE), KEY, "kept at the start");
  succeeded(await once.run(once.engine(round.pipe(now))));
  assert.equal(once.made.secrets.get(LICENCE), KEY);
  assert.equal(once.made.records("connect.accounts").length, 1);
});

/** Connect started again with another declaration. */
const under = (entry: Entry) =>
  Effect.provideService(Declared, declarationsOf(entry));

test("what a key given once left under an earlier name is deleted once it can be, also after the key is taken over", async () => {
  const { takes_kept: _taken, ...rest } = ENTRY;
  const once = { ...rest, kind: "one_time" };
  const { engine, made, run, within } = world({
    ...once,
    store_as: { readers: ["stealth"], secret: "EARLIER_KEY" },
  });
  succeeded(
    await run(within(registerDeclared.pipe(Effect.andThen(paste(KEY)))))
  );
  made.refuseRemoves.add("EARLIER_KEY");
  succeeded(
    await run(
      engine(registerDeclared.pipe(Effect.andThen(paste(KEY)), under(once)))
    )
  );
  succeeded(await run(engine(started.pipe(under(ENTRY)))));
  assert.equal(made.records("connect.accounts").length, 1);
  assert.equal(made.secrets.get("EARLIER_KEY"), KEY, "not deleted yet");
  made.refuseRemoves.clear();
  succeeded(await run(engine(round.pipe(under(ENTRY)))));
  assert.equal(made.secrets.has("EARLIER_KEY"), false);
  assert.equal(made.secrets.get(LICENCE), KEY);
});

test("a key taken over gives back the readers of somebody else's secret connect closed under an earlier name", async () => {
  const { made, run, within } = world();
  made.secrets.set("OWN", KEY);
  made.secrets.set(LICENCE, KEY);
  made.secrets.set("EARLIER_KEY", "by-hand");
  made.readersOf.set("EARLIER_KEY", []);
  const at = new Date().toISOString();
  const value = {
    account: "",
    at,
    readers: ["stealth"],
    secret: "EARLIER_KEY",
    written: "never-landed",
  };
  const record = {
    account: "main",
    account_id: "a1",
    connected_at: at,
    identity: { id: "someone", name: "someone" },
    scopes: [],
    secret: "secret://OWN",
    service: "stealth",
    status: "connected" as const,
  };
  succeeded(
    await run(
      within(
        Effect.gen(function* claims() {
          yield* copies.set("stealth", {
            ...value,
            key: "stealth",
            service: "stealth",
            writing: { ...value, readers_before: ["a-script"] },
          });
          yield* claimKept(licence, ENTRY.store_as, record, Redacted.make(KEY));
        })
      )
    )
  );
  assert.equal(made.secrets.get("EARLIER_KEY"), "by-hand");
  assert.deepEqual(made.readersOf.get("EARLIER_KEY"), ["a-script"]);
  assert.deepEqual(made.readersOf.get(LICENCE), ["stealth"]);
});

test("a launch with the key before says nothing of a new one whose copy is not written yet", async () => {
  const { browser, made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(await run(within(started)));
  const { account } = await row();
  made.refuseWrites.add(LICENCE);
  const given = await run(
    within(
      linkNewKeyLive.handler({ account, key: "st_new-2", service: "stealth" })
    )
  );
  assert.ok(Exit.isFailure(given), "its copy could not be written");
  assert.equal(made.secrets.get(LICENCE), KEY);
  browser.launch = launched(Date.now() + 1000);
  succeeded(await run(within(checkAccountLive.handler(named(account)))));
  const working = await row();
  assert.notEqual(working.status?.state, "connected");
  browser.launch = refusedAt(Date.now() + 2000);
  succeeded(await run(within(checkAccountLive.handler(named(account)))));
  const refused = await row();
  assert.notEqual(refused.status?.state, "needs_sign_in");
});

test("two rounds at once make one account, and so do a round and a key given at the same moment", async () => {
  const twice = world();
  twice.made.secrets.set(LICENCE, KEY);
  succeeded(await twice.run(twice.within(registerDeclared)));
  succeeded(
    await twice.run(
      twice.within(
        Effect.all([takeOverKept(), takeOverKept()], {
          concurrency: "unbounded",
        })
      )
    )
  );
  const once = await twice.row();
  assert.equal(once.accounts, 1);

  const beside = world();
  beside.made.secrets.set(LICENCE, KEY);
  succeeded(await beside.run(beside.within(registerDeclared)));
  const [given] = succeeded(
    await beside.run(
      beside.within(
        Effect.all(
          [
            linkNewKeyLive
              .handler({ key: "st_given-2", service: "stealth" })
              .pipe(Effect.exit),
            takeOverKept(),
          ],
          { concurrency: "unbounded" }
        )
      )
    )
  );
  const one = await beside.row();
  assert.ok(Exit.isFailure(given), "the kept key was there first");
  assert.equal(one.accounts, 1);
  assert.equal(beside.made.secrets.get(LICENCE), KEY);
});

test("a kept key that is another account's by its reference is left alone", async () => {
  const { made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(
    await run(
      within(
        registerDeclared.pipe(
          Effect.andThen(
            services.set("other", { ...licence, id: "other", name: "Other" })
          ),
          Effect.andThen(
            saveAccount({
              account: "main",
              connected_at: new Date().toISOString(),
              identity: { id: "someone", name: "someone" },
              scopes: [],
              secret: `secret://${LICENCE}`,
              service: "other",
              status: "connected",
            })
          ),
          Effect.andThen(round)
        )
      )
    )
  );
  const left = await row();
  assert.equal(left.accounts, 0);
  assert.equal(made.secrets.get(LICENCE), KEY);
});

test("an account the person removed does not come back from a key the store did not let go of", async () => {
  const { made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(await run(within(started)));
  const { account } = await row();
  succeeded(await run(within(removeAccountLive.handler(named(account)))));
  made.secrets.set(LICENCE, `${KEY}\n`);
  succeeded(await run(within(round)));
  const gone = await row();
  assert.equal(gone.accounts, 0);
});

test("only a key its program refused comes back by a launch: one that is gone still asks for it", async () => {
  const { browser, made, ownKey, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(await run(within(started)));
  browser.launch = launched(Date.now() + 1000);
  succeeded(await run(within(round)));
  const { account } = await row();
  const name = await ownKey();
  assert.ok(made.secrets.delete(name), "the account's own key is gone");
  succeeded(
    await run(
      within(
        saidMissing(account).pipe(
          Effect.andThen(round),
          Effect.andThen(round),
          Effect.andThen(round)
        )
      )
    )
  );
  // The check by itself, before the copy is looked at, which would ask for the key again.
  const checked = succeeded(
    await run(within(checkAccountLive.handler(named(account))))
  );
  assert.equal(checked.status, "needs_sign_in");
  const asks = await row();
  assert.equal(asks.status?.state, "needs_sign_in");
});

test("a round looks at every start: a key that worked and is refused now asks for another without waiting for its hours", async () => {
  const { browser, made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(await run(within(started)));
  const at = Date.now() + 1000;
  browser.launch = launched(at);
  succeeded(await run(within(round)));
  browser.launch = refusedAt(at + 1000);
  succeeded(await run(within(round)));
  const refused = await row();
  assert.equal(refused.status?.state, "needs_sign_in");
  browser.launch = launched(at + 2000);
  succeeded(await run(within(round)));
  const back = await row();
  assert.equal(back.status?.state, "connected");
});

test("a key given once after going back to the entry before is the account's own from then on, never written over", async () => {
  const { engine, made, ownKey, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(await run(within(started)));
  const { takes_kept: _taken, ...rest } = ENTRY;
  const before = Effect.provideService(
    Declared,
    declarationsOf({ ...rest, kind: "one_time" })
  );
  // The account's copy goes with its entry, and the person gives a newer key there.
  succeeded(
    await run(
      engine(
        registerDeclared.pipe(
          Effect.andThen(
            linkNewKeyLive.handler({ key: "st_newer-2", service: "stealth" })
          ),
          before
        )
      )
    )
  );
  assert.equal(made.secrets.get(LICENCE), "st_newer-2");
  succeeded(await run(within(registerDeclared)));
  assert.equal(made.secrets.get(LICENCE), "st_newer-2", "kept at the start");
  succeeded(await run(within(round)));
  const now = await row();
  assert.equal(now.accounts, 1);
  assert.equal(now.keptElsewhere, false);
  assert.equal(made.secrets.get(LICENCE), "st_newer-2");
  const name = await ownKey();
  assert.equal(made.secrets.get(name), "st_newer-2", "and it is the account's");
});

test("a key given now is written over one given once before: the account the person makes keeps it", async () => {
  const { takes_kept: _taken, ...rest } = ENTRY;
  const before = Effect.provideService(
    Declared,
    declarationsOf({ ...rest, kind: "one_time" })
  );
  const { engine, made, ownKey, row, run, within } = world();
  succeeded(
    await run(engine(registerDeclared.pipe(Effect.andThen(paste(KEY)), before)))
  );
  // Started again with the entry as it is now, and a newer key given before the first round.
  succeeded(
    await run(within(registerDeclared.pipe(Effect.andThen(paste("st_mine-2")))))
  );
  assert.equal(made.secrets.get(LICENCE), "st_mine-2");
  succeeded(await run(within(round)));
  const now = await row();
  assert.equal(now.accounts, 1);
  assert.equal(made.secrets.get(await ownKey()), "st_mine-2");
  assert.equal(made.secrets.get(LICENCE), "st_mine-2");
});

test("an entry that takes no kept key writes the account's own over one given once, as before", async () => {
  const { takes_kept: _taken, ...plain } = ENTRY;
  const { engine, made, row, run, within } = world(plain);
  const once = Effect.provideService(
    Declared,
    declarationsOf({ ...plain, kind: "one_time" })
  );
  succeeded(
    await run(within(registerDeclared.pipe(Effect.andThen(paste(KEY)))))
  );
  succeeded(
    await run(
      engine(registerDeclared.pipe(Effect.andThen(paste("st_once-2")), once))
    )
  );
  succeeded(await run(within(registerDeclared)));
  const { account } = await row();
  succeeded(
    await run(
      within(
        linkNewKeyLive.handler({
          account,
          key: "st_third-3",
          service: "stealth",
        })
      )
    )
  );
  assert.equal(made.secrets.get(LICENCE), "st_third-3");
});

test("a key a script writes over one given once is not the account's", async () => {
  const { engine, made, ownKey, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(await run(within(started)));
  const { takes_kept: _taken, ...rest } = ENTRY;
  const before = Effect.provideService(
    Declared,
    declarationsOf({ ...rest, kind: "one_time" })
  );
  succeeded(
    await run(
      engine(
        registerDeclared.pipe(
          Effect.andThen(
            linkNewKeyLive.handler({ key: "st_newer-2", service: "stealth" })
          ),
          before
        )
      )
    )
  );
  made.secrets.set(LICENCE, "st_a-scripts-3");
  succeeded(await run(within(started)));
  assert.equal(made.secrets.get(await ownKey()), KEY);
  assert.equal(made.secrets.get(LICENCE), "st_a-scripts-3");
});

test("the worker a key is for can read it, whoever could before, and they never read the new one", async () => {
  const { made, run, within } = world();
  made.secrets.set(LICENCE, "a-scripts-own-key");
  made.readersOf.set(LICENCE, ["a-script"]);
  const readAt: unknown[] = [];
  made.afterWrite = (name) => {
    if (name === LICENCE) {
      readAt.push(made.readersOf.get(name));
    }
  };
  succeeded(
    await run(
      within(
        Effect.gen(function* replaces() {
          yield* registerDeclared;
          const { consent } = yield* replaceConsentLive.handler({
            service: "stealth",
          });
          yield* linkNewKeyLive.handler({
            key: KEY,
            replace: consent,
            service: "stealth",
          });
        })
      )
    )
  );
  assert.equal(made.secrets.get(LICENCE), KEY);
  assert.deepEqual(readAt, [[]], "nobody but connect, while it is written");
  assert.deepEqual(made.readersOf.get(LICENCE), ["stealth"]);

  // As an earlier connect left one: its own by its record, and closed to the worker it is for.
  made.readersOf.set(LICENCE, ["a-script"]);
  succeeded(await run(within(round)));
  assert.deepEqual(made.readersOf.get(LICENCE), ["stealth"]);
});

test("a store that did not set the readers is asked again at the next round", async () => {
  const { made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  made.refuseReaders.add(LICENCE);
  succeeded(await run(within(started)));
  assert.notDeepEqual(made.readersOf.get(LICENCE), ["stealth"]);
  made.refuseReaders.delete(LICENCE);
  succeeded(await run(within(round)));
  const taken = await row();
  assert.equal(taken.accounts, 1);
  assert.equal(taken.keptElsewhere, false);
  assert.equal(made.secrets.get(LICENCE), KEY);
  assert.deepEqual(made.readersOf.get(LICENCE), ["stealth"]);
});

test("a yes that ran out replaces no key a round took over", async () => {
  const { made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(await run(within(started)));
  const given = await run(
    within(
      linkNewKeyLive.handler({
        key: "st_given-2",
        replace: "a-yes-from-long-ago",
        service: "stealth",
      })
    )
  );
  assert.ok(Exit.isFailure(given));
  const one = await row();
  assert.equal(one.accounts, 1);
  assert.equal(made.secrets.get(LICENCE), KEY);
});

test("a yes to replace the kept key still replaces it when a round took it over meanwhile", async () => {
  const { made, row, run, within } = world();
  made.secrets.set(LICENCE, KEY);
  succeeded(
    await run(
      within(
        Effect.gen(function* replaces() {
          yield* registerDeclared;
          const { consent } = yield* replaceConsentLive.handler({
            service: "stealth",
          });
          yield* round;
          yield* linkNewKeyLive.handler({
            key: "st_given-2",
            replace: consent,
            service: "stealth",
          });
        })
      )
    )
  );
  const one = await row();
  assert.equal(one.accounts, 1);
  assert.equal(made.secrets.get(LICENCE), "st_given-2");
});

test("a key handed over on the Allow page before connect kept when it wrote it is Connected by the next launch", async () => {
  const { browser, engine, made, run } = world();
  const undeclared = Effect.provideService(Declared, declarationsOf());
  made.secrets.set("OWN", KEY);
  made.secrets.set("HANDED", KEY);
  const account = {
    account: "main",
    account_id: "a1",
    connected_at: new Date().toISOString(),
    identity: { id: "someone", name: "someone" },
    scopes: [],
    secret: "secret://OWN",
    service: "stealth",
    status: "connected" as const,
  };
  const read = await run(
    engine(
      Effect.gen(function* handed() {
        yield* services.set("stealth", licence);
        yield* saveAccount(account);
        const allowed = {
          account: "main",
          account_id: "a1",
          bindings: [],
          confirmed_at: new Date().toISOString(),
          key: "stealth",
          secret: "HANDED",
          service: "stealth",
          suite: "stealth",
          worker: "stealth",
          written: yield* fingerprintOf(Redacted.make(KEY)),
        };
        yield* deliveries.set("stealth", allowed);
        const stored = yield* storedAccount(account);
        assert.ok(Option.isSome(stored));
        yield* keepCurrent(allowed, stored.value, Redacted.make(KEY));
        browser.launch = launched(Date.now() + 1000);
        yield* checkAccountLive.handler(named("main"));
        return yield* listAccountsLive.handler({});
      }).pipe(undeclared)
    )
  );
  const [listed] = succeeded(read).accounts;
  assert.equal(listed?.proof, "proved");
});

test("a launch says nothing of a key whose Allow never came to its end", async () => {
  const { browser, engine, made, run } = world();
  made.secrets.set("OWN", KEY);
  const at = new Date().toISOString();
  const account = {
    account: "main",
    account_id: "a1",
    connected_at: at,
    identity: { id: "someone", name: "someone" },
    scopes: [],
    secret: "secret://OWN",
    service: "stealth",
    status: "connected" as const,
  };
  browser.launch = launched(Date.now() + 1000);
  const said = await run(
    engine(
      Effect.gen(function* handed() {
        const allowed = {
          account: "main",
          account_id: "a1",
          bindings: [],
          confirmed_at: at,
          key: "stealth",
          secret: "HANDED",
          service: "stealth",
          suite: "stealth",
          worker: "stealth",
          written: yield* fingerprintOf(Redacted.make(KEY)),
          written_at: at,
        };
        yield* deliveries.set("stealth", { ...allowed, unfinished: true });
        const cutOff = yield* latestLaunch(licence, account);
        yield* deliveries.set("stealth", allowed);
        return [cutOff, (yield* latestLaunch(licence, account))?.said];
      })
    )
  );
  assert.deepEqual(succeeded(said), [undefined, "took"]);
});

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
