// A person signing LinkedIn in by hand, as connect's Connections page starts it: web-sessions opens
// a tab, the person signs in on LinkedIn's own page and presses Continue, and web-sessions checks
// the tab by LinkedIn's description before it keeps the session. The stand-in's pages carry the
// nav LinkedIn ships now, whose class names are build hashes, so only the server's answer to a
// signed-in page tells a member from a visitor. Reconnect and the accounts added after the first
// run the same way, each on a session of its own.
import assert from "node:assert/strict";

import { Effect, Layer, ManagedRuntime } from "effect";
import {
  call,
  CurrentInvocation,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { afterAll, onTestFinished as afterThisTest, test } from "vitest";
import { check, listAccounts, register, signIn } from "web-sessions/contracts";
import { signInResultsLayer } from "web-sessions/testing";

// oxlint-disable-next-line import/no-relative-packages -- the kit's own functions, run here as on an engine
import {
  checkLive,
  listAccountsLive,
  signInLive,
} from "../../web-sessions/src/account-functions.ts";
// oxlint-disable-next-line import/no-relative-packages -- the browser a tab of the kit's is
import type { Tab } from "../../web-sessions/src/browser.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { registerLive } from "../../web-sessions/src/functions.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { Operator } from "../../web-sessions/src/owners.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { paceWith } from "../../web-sessions/src/pace.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { settings as kitSettings } from "../../web-sessions/src/settings.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { memorySessions } from "../../web-sessions/src/store.ts";
// oxlint-disable-next-line import/no-relative-packages -- the kit's browser for tests: real HTTP, a person in the tab
import { fakeBrowser } from "../../web-sessions/src/testing/fake-browser.ts";
// oxlint-disable-next-line import/no-relative-packages -- iii's secrets worker in memory, as the kit tests on
import { fakeSecrets } from "../../web-sessions/src/testing/secrets.ts";
// oxlint-disable-next-line import/no-relative-packages -- the kit's own test settings and wait
import {
  defaults as kitDefaults,
  until,
} from "../../web-sessions/tests/harness.ts";
import manifest from "../package.json" with { type: "json" };
import { describeLinkedIn } from "../src/site.ts";
import { APPROVAL, PASSWORD, startStandIn, USER } from "./stand-in/site.ts";

const site = await startStandIn();
afterAll(async () => {
  await site.close();
});

/**
 * Runs an effect as a call from `worker`: the test layer names a caller only inside an invocation,
 * so a call made straight from a test says who it is, as the engine would.
 */
const asWorker = <A, E, R>(effect: Effect.Effect<A, E, R>, worker: string) =>
  Effect.provideService(effect, CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker },
    functionId: `${worker}::test`,
    invocationId: "test",
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  });

/**
 * What the person does in the Browser panel: fill in LinkedIn's form, maybe submit it, press
 * Continue. Asked again in the same tab, they give up.
 */
const person = (submits: boolean, confirmed: boolean) => {
  const asked = new Set<string>();
  return async (tab: Tab): Promise<boolean> => {
    if (asked.has(tab.id)) {
      return false;
    }
    asked.add(tab.id);
    return await Effect.runPromise(
      Effect.gen(function* signsIn() {
        for (const [css, value] of [
          ["#username", USER],
          ["#password", PASSWORD],
        ] as const) {
          if ((yield* tab.locate({ css }, true))._tag === "Some") {
            yield* tab.type(value);
          }
        }
        const submit = yield* tab.locate(
          { css: 'button[type="submit"]' },
          false
        );
        if (submits && submit._tag === "Some") {
          yield* tab.click(submit.value);
        }
        return confirmed;
      })
    );
  };
};

/** The sign-in cookie LinkedIn set for an account's session, as web-sessions keeps it. */
const sessionOf = (
  sessions: ReturnType<typeof memorySessions>,
  account: string
) =>
  sessions.kept
    .get(`linkedin/${account}`)
    ?.cookies.find((c) => c.name === "li_at")?.value;

/** How one sign-in goes: what the person does in its tab, and whether it replaces a session. */
interface SignInAs {
  readonly submits?: boolean;
  readonly confirmed?: boolean;
  readonly again?: true;
  /** What they do in the tab, where filling in the form is not enough to say it. */
  readonly person?: (tab: Tab) => Promise<boolean>;
}

type Listed = (typeof listAccounts.output.Type)["accounts"][number];

/** Whether the sign-in `id` has ended: web-sessions lists its outcome on the account. */
const doneIn = (accounts: readonly Listed[], id: string) =>
  accounts.some((a) => a.sign_ins?.some((s) => s.id === id) === true);

/**
 * LinkedIn registered by its worker on one engine: one state, one session store, one browser and
 * one record of sign-in outcomes, built once and seen by each worker in turn. `signIn` signs an
 * account in as connect starts it (Connect, then Add another LinkedIn account, each with the name
 * the person typed) and answers the account once that sign-in, by its id, has ended; `signInAll`
 * starts several side by side and waits for them together.
 */
const linkedInOn = async (
  origin = site.origin,
  { failedFetch = false, brokenBrowser = false } = {}
) => {
  const browser = fakeBrowser({
    send: async (url, init) => {
      assert.equal(url.origin, origin);
      if (brokenBrowser && url.pathname === "/") {
        throw new Error("private browser failure");
      }
      if (
        failedFetch &&
        new Headers(init.headers).get("accept") === "application/json"
      ) {
        return Response.error();
      }
      return await fetch(url, init);
    },
  });
  const state = memoryState();
  const sessions = memorySessions();
  const secrets = fakeSecrets(new Map());
  // web-sessions' own services, built once, as one worker process holds them on an engine: its
  // record of sign-in outcomes among them, which every sign-in of the test reads.
  const kit = ManagedRuntime.make(
    Layer.mergeAll(
      browser.layer,
      sessions,
      signInResultsLayer,
      kitSettings.of(kitDefaults),
      // As shipped: Connect manages accounts.
      Layer.succeed(Operator)({
        handOver: {},
        managers: ["connect"],
        owners: {},
      })
    )
  );
  afterThisTest(kit.dispose);
  const services = Layer.succeedContext(await kit.context());
  const as =
    (name: string) =>
    async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        asWorker(effect, name).pipe(
          Effect.provide(
            serve(registerLive, signInLive, listAccountsLive, checkLive).pipe(
              // Pacing is kept in the engine's state, which every run shares already.
              Layer.provide(Layer.merge(services, paceWith(0))),
              Layer.provideMerge(testLayer({ intercept: secrets, name, state }))
            )
          )
        )
      );
  await as(manifest.name)(
    call(register, { ...describeLinkedIn(250), origins: [origin] })
  );
  const list = async () =>
    await as("connect")(call(listAccounts, { site: "linkedin" }));
  const checkOf = async (account: string) =>
    await as("connect")(call(check, { account, site: "linkedin" }));

  /** Starts one sign-in, answering its id and the session the account had before it. */
  const start = (account: string, again: true | undefined) =>
    Effect.gen(function* starts() {
      const had = structuredClone(sessions.kept.get(`linkedin/${account}`));
      const input: typeof signIn.input.Type = { account, site: "linkedin" };
      const started = yield* call(
        signIn,
        again === true ? { ...input, again } : input
      );
      assert.equal(started.state, "signing_in");
      assert.ok(started.sign_in_id !== undefined);
      return { account, had, id: started.sign_in_id };
    });

  /** The account once its sign-in ended, checked against that sign-in's own outcome and store. */
  const ended = (
    accounts: readonly Listed[],
    { account, had, id }: Effect.Success<ReturnType<typeof start>>
  ) => {
    const found = accounts.find((a) => a.account === account);
    assert.ok(found !== undefined);
    const outcome = found.sign_ins?.find((s) => s.id === id);
    assert.ok(outcome);
    if (had === undefined || outcome.state === "connected") {
      assert.deepEqual(
        { state: outcome.state, why: outcome.why },
        { state: found.state, why: found.why }
      );
    }
    const kept = sessions.kept.get(`linkedin/${account}`);
    if (outcome.state === "connected") {
      assert.ok(kept !== undefined);
    } else {
      // A sign-in that does not connect saves nothing: what was stored before stays as it was.
      assert.deepEqual(kept, had);
    }
    return { ...found, outcome };
  };

  const signInAs = async (
    account: string,
    { submits = true, confirmed = true, again, person: does }: SignInAs = {}
  ) => {
    // What every tab's person does: the tests that sign in side by side all have them sign in.
    browser.person = does ?? person(submits, confirmed);
    return await as("connect")(
      Effect.gen(function* signsIn() {
        const begun = yield* start(account, again);
        const seen = yield* until(
          `${account}'s sign-in to end`,
          call(listAccounts, { site: "linkedin" }),
          (found) => doneIn(found.accounts, begun.id)
        );
        return ended(seen.accounts, begun);
      })
    );
  };

  const signInAll = async (accounts: readonly string[]) => {
    browser.person = person(true, true);
    return await as("connect")(
      Effect.gen(function* signsInAll() {
        const begun = yield* Effect.forEach(
          accounts,
          (account) => start(account, undefined),
          { concurrency: "unbounded" }
        );
        const seen = yield* until(
          "every sign-in to end",
          call(listAccounts, { site: "linkedin" }),
          (found) => begun.every((b) => doneIn(found.accounts, b.id))
        );
        return begun.map((b) => ended(seen.accounts, b));
      })
    );
  };
  return { check: checkOf, list, sessions, signIn: signInAs, signInAll };
};

/** The first account, signed in by the person as connect starts it, once its sign-in ended. */
const signedInByPerson = async (
  submits: boolean,
  origin = site.origin,
  {
    confirmed = true,
    failedFetch = false,
    brokenBrowser = false,
  }: SignInAs & { failedFetch?: boolean; brokenBrowser?: boolean } = {}
) => {
  const linkedIn = await linkedInOn(origin, { brokenBrowser, failedFetch });
  return await linkedIn.signIn("main", { confirmed, submits });
};

test("a person who signs in on LinkedIn and presses Continue leaves the account connected", async () => {
  const account = await signedInByPerson(true);
  assert.deepEqual(
    { state: account?.state, why: account?.why },
    { state: "connected", why: undefined }
  );
});

test("Continue pressed without signing in connects nothing, and giving up then leaves it unfinished", async () => {
  const account = await signedInByPerson(false);
  assert.deepEqual(
    { state: account?.state, why: account?.why },
    { state: "needs_person", why: "sign_in_incomplete" }
  );
});

for (const [feedRedirect, why] of [
  // LinkedIn's own sign-in page: nobody is in there, whatever it shows.
  ["/uas/login", "sign_in_incomplete"],
  ["/checkpoint/challenge/abc", "confirm_identity"],
  ["/security/challenge", "confirm_identity"],
  ["/consent/", "consent"],
  ["/unrecognized", "not_confirmed"],
] as const) {
  test(`a feed redirect to ${feedRedirect} explains what stopped sign-in`, async ({
    onTestFinished,
  }) => {
    const other = await startStandIn({ feedRedirect });
    onTestFinished(other.close);
    const account = await signedInByPerson(true, other.origin);
    assert.equal(account?.state, "needs_person");
    assert.equal(account.why, why);
  });
}

test("an unavailable feed keeps the sign-in instead of saying the member signed out", async ({
  onTestFinished,
}) => {
  const other = await startStandIn({ feedUnavailable: true });
  onTestFinished(other.close);
  const account = await signedInByPerson(true, other.origin);
  assert.equal(account?.why, "not_confirmed");
});

for (const feedFetch of [302, 403, 429, 999, 0]) {
  test(`a member reaches the feed despite a page fetch returning ${feedFetch}`, async ({
    onTestFinished,
  }) => {
    const other = await startStandIn({ feedFetch });
    onTestFinished(other.close);
    const account = await signedInByPerson(true, other.origin, {
      failedFetch: feedFetch === 0,
    });
    assert.equal(account?.state, "connected", account?.why);
  });
}

test("a member who finished before the wait ended stays connected without Continue", async () => {
  const account = await signedInByPerson(true, site.origin, {
    confirmed: false,
  });
  assert.equal(account?.state, "connected", account?.why);
});

test("an unfinished sign-in without Continue says the wait ended", async () => {
  const account = await signedInByPerson(false, site.origin, {
    confirmed: false,
  });
  assert.equal(account?.why, "sign_in_incomplete");
});

for (const [feedPage, why] of [
  ["login", "sign_in_incomplete"],
  ["challenge", "confirm_identity"],
  ["captcha", "captcha"],
  ["code", "second_factor"],
] as const) {
  test(`a 200 feed showing a ${feedPage} still needs the person`, async ({
    onTestFinished,
  }) => {
    const other = await startStandIn({ feedPage });
    onTestFinished(other.close);
    const account = await signedInByPerson(true, other.origin);
    assert.equal(account?.why, why);
  });
}

test("a browser failure after submitting the form keeps the sign-in without the error text", async () => {
  const account = await signedInByPerson(true, site.origin, {
    brokenBrowser: true,
  });
  assert.equal(account?.why, "not_confirmed");
  assert.doesNotMatch(JSON.stringify(account), /private browser failure/u);
});

test("Reconnect replaces a connected account's session, and only when the person asks for it", async () => {
  const linkedIn = await linkedInOn();
  const signedIn = await linkedIn.signIn("main");
  assert.equal(signedIn.state, "connected");
  const first = sessionOf(linkedIn.sessions, "main");
  assert.ok(first !== undefined);
  await assert.rejects(linkedIn.signIn("main"), {
    _tag: "NotAllowed",
    reason: /already connected/u,
  });
  assert.equal(sessionOf(linkedIn.sessions, "main"), first);
  const again = await linkedIn.signIn("main", { again: true });
  assert.equal(again.state, "connected", again.why);
  const second = sessionOf(linkedIn.sessions, "main");
  assert.ok(second !== undefined);
  assert.notEqual(second, first);
});

test("each account added keeps its own session, and Reconnect of one leaves the others as they are", async () => {
  const linkedIn = await linkedInOn();
  const names = ["main", "work", "recruiting"];
  // One after another, as the person presses Connect, then Add another LinkedIn account twice.
  const added = [
    await linkedIn.signIn("main"),
    await linkedIn.signIn("work"),
    await linkedIn.signIn("recruiting"),
  ];
  assert.deepEqual(
    added.map((a) => a.state),
    ["connected", "connected", "connected"]
  );
  const before = names.map((name) => sessionOf(linkedIn.sessions, name));
  assert.equal(new Set(before).size, names.length);

  const work = await linkedIn.signIn("work", { again: true });
  assert.equal(work.state, "connected", work.why);
  const recruiting = await linkedIn.signIn("recruiting", {
    again: true,
    submits: false,
  });
  assert.equal(recruiting.outcome.state, "needs_person");
  assert.equal(recruiting.outcome.why, "sign_in_incomplete");
  assert.equal(recruiting.why, undefined);

  // main untouched; work on its new session; recruiting, whose Reconnect was not finished,
  // still holding the session it had (the helper holds that it saved nothing).
  const after = names.map((name) => sessionOf(linkedIn.sessions, name));
  assert.equal(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
  assert.equal(after[2], before[2]);
  const listed = await linkedIn.list();
  assert.deepEqual(
    Object.fromEntries(listed.accounts.map((a) => [a.account, a.state])),
    { main: "connected", recruiting: "connected", work: "connected" }
  );
  // The sessions left in place still work on LinkedIn after a sibling's Reconnect.
  const checked = await Promise.all(names.map(linkedIn.check));
  assert.deepEqual(
    checked.map((a) => a.state),
    ["connected", "connected", "connected"]
  );
});

test("a hundred accounts signed in side by side each keep a session of their own", async () => {
  const linkedIn = await linkedInOn();
  const names = Array.from({ length: 100 }, (_, i) =>
    i === 0 ? "main" : `account-${i + 1}`
  );
  const signedIn = await linkedIn.signInAll(names);
  assert.ok(signedIn.every((a) => a.state === "connected"));
  const kept = names.map((name) => sessionOf(linkedIn.sessions, name));
  assert.equal(new Set(kept).size, names.length);
  const listed = await linkedIn.list();
  assert.equal(
    listed.accounts.filter((a) => a.state === "connected").length,
    names.length
  );
});

test("pressing twice while LinkedIn waits for the approval in its app keeps no visitor's session", async ({
  onTestFinished,
}) => {
  // LinkedIn sends a visitor's feed somewhere this worker does not know.
  const other = await startStandIn({ feedRedirect: "/authwall" });
  onTestFinished(other.close);
  const linkedIn = await linkedInOn(other.origin);
  let presses = 0;
  const account = await linkedIn.signIn("main", {
    person: async (tab) => {
      presses += 1;
      if (presses === 1) {
        await Effect.runPromise(tab.go(`${other.origin}${APPROVAL}`));
      }
      return presses < 3;
    },
  });
  // Asked a third time, in the same tab. The site never said who they are.
  assert.equal(presses, 3);
  assert.equal(account.why, "unexpected_redirect");
});
