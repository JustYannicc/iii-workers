// @vitest-environment happy-dom
// A sign-in in iii's browser on the Connections page (ui/src/state.ts) over an in-memory console:
// the page asks before the click whether a suite's sign-in can open there; a click that can asks
// connect, opens the Browser panel on the tab connect answers and no tab of the browser's own, and
// waits for the account's event; one that cannot opens a new tab as before; connect's own words
// never reach the row, and a sign-in that runs out says so.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { waitFor } from "iii-effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test, vi } from "vitest";

import { attemptEnded } from "../src/contracts.ts";
import type { NotHere, accountAttempt } from "../src/contracts.ts";
import { sample } from "../ui/fixtures/sample.ts";
import { readAs } from "../ui/src/both-ways.ts";
import {
  APP_LACKS_RIGHTS,
  attemptWords,
  notHereWords,
  signInExpired,
} from "../ui/src/failure-words.ts";
import { openSignInHere, signInHereOf } from "../ui/src/sign-in-tab.ts";
import type {
  HereAnswer,
  Opener,
  Panels,
  SignInTab,
} from "../ui/src/sign-in-tab.ts";
import {
  canSignInHere,
  hereFallback,
  problems,
  snapshot,
  startSignIn,
  waitState,
} from "../ui/src/state.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";
import { withReadiness } from "./service-answers.ts";

const BASE = "https://engine.example.com:3111";

/** What connect writes in words, which the page must never show. */
const PLANTED = "planted-connect-words-9b2d";

type Answers = Partial<Record<string, () => object>>;

const ANSWERS = new Map<string, () => object>([
  ["connect::accounts::list", () => ({ accounts: sample.accounts })],
  [
    "connect::accounts::sign-in",
    () => ({
      account: "main",
      service: "todoist",
      attempt: "example-attempt",
      url: `${BASE}/connect/start?service=todoist`,
    }),
  ],
  ["connect::accounts::can-sign-in-here", () => ({ ready: true })],
  [
    "connect::accounts::sign-in-here",
    () => ({
      account: "work",
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      attempt: "example-attempt",
      outcome: "opened",
      tab: "tab-7",
    }),
  ],
  ["connect::clients::list", () => ({ clients: sample.clients })],
  ["connect::services::list", () => ({ services: sample.services })],
]);

const connect = (answers: Answers = {}): Parameters<typeof fakeConsole>[0] =>
  withReadiness((functionId) => {
    const answer = answers[functionId] ?? ANSWERS.get(functionId);
    if (answer === undefined) {
      throw new Error(`not connect's: ${functionId}`);
    }
    return answer();
  });

/** A browser that opens stand-in tabs, and counts them. */
const browser = (): Opener & { readonly tabs: SignInTab[] } => {
  const tabs: SignInTab[] = [];
  return {
    host: "console.example.com",
    open: () => {
      const tab: SignInTab = {
        close: () => {},
        closed: false,
        location: { replace: () => {} },
        opener: {},
      };
      tabs.push(tab);
      return tab;
    },
    tabs,
  };
};

const panelsSeen = (): Panels & { readonly opened: unknown[] } => {
  const opened: unknown[] = [];
  return {
    open: (request) => {
      opened.push(request);
    },
    opened,
  };
};

const todoist = (): SuiteRow => {
  const found = suitesOf(sample.services, sample.accounts).find(
    (each) => each.id === "todoist"
  );
  assert.ok(found);
  return found;
};

const calledWith = (
  calls: readonly { readonly functionId: string; readonly payload: unknown }[],
  functionId: string
) =>
  calls.flatMap((each) =>
    each.functionId === functionId ? [each.payload] : []
  );

/** A registry whose readiness was read, as the page reads it before anyone clicks. */
const ready = async (console: ReturnType<typeof fakeConsole>) => {
  const registry = console.registry();
  registry.mount(waitState);
  registry.mount(snapshot);
  registry.mount(canSignInHere);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, canSignInHere, { suspendOnWaiting: true })
  );
  return registry;
};

const click = async (
  registry: AtomRegistry.AtomRegistry,
  given: {
    readonly browser?: Opener;
    readonly panels?: Panels;
    readonly inBrowser?: { readonly private: boolean };
  }
) => {
  const row = todoist();
  registry.set(startSignIn, {
    action: { input: { account: "work", service: "todoist" }, kind: "sign-in" },
    suite: row,
    ...given,
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, startSignIn, { suspendOnWaiting: true })
  );
};

test("a sign-in given up while its consent is on its way opens nothing, and ends no later one", async () => {
  const console = fakeConsole(connect());
  const registry = await ready(console);
  const panels = panelsSeen();
  const consent = Promise.withResolvers<string | undefined>();
  registry.set(startSignIn, {
    action: {
      consent: async () => await consent.promise,
      input: { account: "work", service: "todoist" },
      kind: "sign-in",
    },
    inBrowser: { private: false },
    panels,
    suite: todoist(),
  });
  assert.equal(registry.get(waitState).waiting.length, 1);
  registry.set(waitState, { suite: "todoist", type: "stop" });
  const later = { name: "Todoist", suite: "todoist" };
  registry.set(waitState, { entry: later, type: "start" });
  consent.resolve("consent-1");
  await Effect.runPromise(
    AtomRegistry.getResult(registry, startSignIn, { suspendOnWaiting: true })
  );
  assert.deepEqual(
    calledWith(console.calls, "connect::accounts::sign-in-here"),
    []
  );
  assert.deepEqual(panels.opened, []);
  assert.deepEqual(registry.get(waitState).waiting, [later]);
});

test("a click asks connect for the sign-in here, opens the Browser panel on its tab, opens no tab, and waits", async () => {
  const console = fakeConsole(connect());
  const registry = await ready(console);
  const panels = panelsSeen();
  // The page opened no tab: it chose iii's browser, in the click.
  await click(registry, { inBrowser: { private: false }, panels });
  assert.deepEqual(
    calledWith(console.calls, "connect::accounts::sign-in-here"),
    [{ account: "work", service: "todoist" }]
  );
  assert.deepEqual(calledWith(console.calls, "connect::accounts::sign-in"), []);
  assert.deepEqual(panels.opened, [
    { context: { sessionId: "tab-7" }, pageId: "browser" },
  ]);
  assert.deepEqual(registry.get(waitState).waiting, [
    {
      account: "work",
      attempt: "example-attempt",
      beside: ["main"],
      name: "Todoist",
      suite: "todoist",
    },
  ]);
  assert.deepEqual(registry.get(problems), {});
});

test("the private tab is asked for when the person chose it", async () => {
  const console = fakeConsole(connect());
  const registry = await ready(console);
  await click(registry, { inBrowser: { private: true }, panels: panelsSeen() });
  assert.deepEqual(
    calledWith(console.calls, "connect::accounts::sign-in-here"),
    [{ account: "work", private: true, service: "todoist" }]
  );
});

test("a suite whose sign-in cannot open in iii's browser opens a new tab at the click, and the row says nothing it cannot act on", async () => {
  const console = fakeConsole(
    connect({
      "connect::accounts::can-sign-in-here": () => ({
        ready: false,
        reason: PLANTED,
        why: "no_browser",
      }),
    })
  );
  const registry = await ready(console);
  const tabs = browser();
  await click(registry, {
    browser: tabs,
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  assert.deepEqual(
    calledWith(console.calls, "connect::accounts::sign-in-here"),
    []
  );
  assert.equal(tabs.tabs.length, 1);
  const read = registry.get(canSignInHere);
  assert.ok(read._tag === "Success");
  // A browser that is not running is nothing the row asks the person about: it looks as it did.
  assert.deepEqual(read.value.get("todoist"), { ready: false });
  assert.equal(JSON.stringify([...read.value]).includes(PLANTED), false);
});

test("a sign-in the browser would not open says why in the page's words, never connect's", async () => {
  const console = fakeConsole(
    connect({
      "connect::accounts::sign-in-here": () => ({
        reason: PLANTED,
        outcome: "elsewhere",
        why: "not_allowed",
      }),
    })
  );
  const registry = await ready(console);
  const panels = panelsSeen();
  await click(registry, { inBrowser: { private: false }, panels });
  assert.deepEqual(panels.opened, []);
  assert.deepEqual(registry.get(waitState).waiting, []);
  const said = readAs(registry.get(problems).todoist ?? "", false);
  assert.ok(
    said.startsWith("iii's browser doesn't let this sign-in open there"),
    said
  );
  assert.equal(said.includes(PLANTED), false);
  // Told apart from any other problem by a tag, not by its words.
  assert.deepEqual(registry.get(hereFallback), { todoist: true });
});

test("a sign-in that runs out before its account's event ends the wait and says it expired", async () => {
  const console = fakeConsole(
    connect({
      "connect::accounts::sign-in-here": () => ({
        account: "work",
        expires_at: new Date(Date.now() + 50).toISOString(),
        attempt: "example-attempt",
        outcome: "opened",
        tab: "tab-7",
      }),
    })
  );
  const registry = await ready(console);
  registry.set(startSignIn, {
    action: { input: { account: "work", service: "todoist" }, kind: "sign-in" },
    inBrowser: { private: false },
    panels: panelsSeen(),
    suite: todoist(),
  });
  await Effect.runPromise(
    waitFor(
      "the sign-in to expire on the row",
      () => registry.get(problems).todoist !== undefined,
      { within: "5 seconds" }
    )
  );
  assert.equal(registry.get(problems).todoist, signInExpired("Todoist"));
  assert.deepEqual(registry.get(hereFallback), { todoist: true });
  assert.deepEqual(registry.get(waitState).waiting, []);
});

test("signInHereOf and openSignInHere: only a sign-in click that can open there, and the panel only for a tab", async () => {
  const action = {
    input: { account: "work", service: "todoist" },
    kind: "sign-in" as const,
  };
  assert.equal(signInHereOf(action, false, false), undefined);
  // An Identity Center sign-in carries its region, which iii's browser does not take: a tab.
  assert.equal(
    signInHereOf(
      {
        input: { region: "us-east-1", service: "aws", site: "acme" },
        kind: "sign-in",
      },
      true,
      false
    ),
    undefined
  );
  assert.deepEqual(
    signInHereOf(
      {
        input: { account: "work", client_ref: "other", service: "gmail" },
        kind: "sign-in",
        replace: "consent-for-this-account",
      },
      true,
      true
    ),
    {
      account: "work",
      client_ref: "other",
      private: true,
      replace: "consent-for-this-account",
      service: "gmail",
    }
  );
  // A renewal stays one in iii's browser.
  assert.deepEqual(
    signInHereOf(
      {
        input: { account: "work", again: true, service: "todoist" },
        kind: "sign-in",
      },
      true,
      false
    ),
    { account: "work", again: true, service: "todoist" }
  );
  assert.deepEqual(signInHereOf(action, true, true), {
    account: "work",
    private: true,
    service: "todoist",
  });
  const panels = panelsSeen();
  const elsewhere = await openSignInHere(
    { service: "todoist" },
    {
      signIn: async () =>
        await Promise.resolve({
          reason: PLANTED,
          outcome: "elsewhere" as const,
          why: "other" as const,
        }),
    },
    panels
  );
  assert.equal(elsewhere.outcome, "elsewhere");
  assert.deepEqual(panels.opened, []);
});

test("a readiness read that fails is not ready, says nothing, and the click opens a new tab", async () => {
  const console = fakeConsole(
    connect({
      "connect::accounts::can-sign-in-here": () => {
        throw new Error(PLANTED);
      },
    })
  );
  const registry = console.registry();
  registry.mount(waitState);
  registry.mount(snapshot);
  registry.mount(canSignInHere);
  await vi.waitFor(() => {
    assert.equal(registry.get(canSignInHere)._tag, "Failure");
  });
  const read = registry.get(canSignInHere);
  assert.equal(read._tag, "Failure");
  const tabs = browser();
  await click(registry, {
    browser: tabs,
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  assert.equal(tabs.tabs.length, 1);
  assert.deepEqual(
    calledWith(console.calls, "connect::accounts::sign-in-here"),
    []
  );
});

test("an earlier attempt's expiry never ends a later wait of the same account", async () => {
  let expiresIn = 50;
  const console = fakeConsole(
    connect({
      "connect::accounts::sign-in-here": () => ({
        account: "work",
        expires_at: new Date(Date.now() + expiresIn).toISOString(),
        attempt: "example-attempt",
        outcome: "opened",
        tab: `tab-${String(expiresIn)}`,
      }),
    })
  );
  const registry = await ready(console);
  const google = suitesOf(sample.services, sample.accounts).find(
    (each) => each.id === "google"
  );
  assert.ok(google);
  // A sign-in in iii's browser that runs out in 50 ms…
  await click(registry, {
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  // …and, before it does, the same account again in a new tab.
  await click(registry, { browser: browser(), panels: panelsSeen() });
  // Another suite's sign-in that runs out after the first: once it has expired, so has the first.
  expiresIn = 150;
  registry.set(startSignIn, {
    action: { input: { account: "work", service: "gmail" }, kind: "sign-in" },
    inBrowser: { private: false },
    panels: panelsSeen(),
    suite: google,
  });
  await Effect.runPromise(
    waitFor(
      "the later sign-in to expire",
      () => registry.get(problems).google !== undefined,
      { within: "5 seconds" }
    )
  );
  assert.equal(registry.get(problems).todoist, undefined);
  assert.deepEqual(
    registry
      .get(waitState)
      .waiting.filter((each) => each.suite === "todoist")
      .map((each) => each.account),
    ["work"]
  );
});

test("after the browser refuses, the row offers a new tab with the reason, and the next click opens one", async () => {
  const console = fakeConsole(
    connect({
      "connect::accounts::sign-in-here": () => ({
        outcome: "elsewhere",
        reason: PLANTED,
        why: "not_allowed",
      }),
    })
  );
  const registry = await ready(console);
  await click(registry, {
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  // Readiness is read again, and the refused suite now says it opens in a new tab, and why.
  await Effect.runPromise(
    waitFor(
      "readiness to say the refusal",
      () => {
        const read = registry.get(canSignInHere);
        return (
          read._tag === "Success" && read.value.get("todoist")?.ready === false
        );
      },
      { within: "5 seconds" }
    )
  );
  const read = registry.get(canSignInHere);
  assert.ok(read._tag === "Success");
  const why = read.value.get("todoist")?.why ?? "";
  assert.ok(
    why.startsWith("iii's browser doesn't let this sign-in open there"),
    why
  );
  assert.deepEqual(registry.get(hereFallback), { todoist: true });
  const tabs = browser();
  await click(registry, {
    browser: tabs,
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  assert.equal(tabs.tabs.length, 1);
  assert.equal(
    calledWith(console.calls, "connect::accounts::sign-in-here").length,
    1
  );
  // The next click took the fallback's place.
  assert.deepEqual(registry.get(hereFallback), {});
});

test("where a click opens is the page's choice: its tab when it opened one, else iii's browser when asked", async () => {
  // Ready, yet the page opened a tab (its answer had changed): that tab is used, and connect is
  // not asked to open another in iii's browser.
  const readyConsole = fakeConsole(connect());
  const readyRegistry = await ready(readyConsole);
  const tabs = browser();
  await click(readyRegistry, {
    browser: tabs,
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  assert.equal(tabs.tabs.length, 1);
  assert.deepEqual(
    calledWith(readyConsole.calls, "connect::accounts::sign-in-here"),
    []
  );
  // Not ready on the page's last read, yet it asked for iii's browser and opened no tab: connect
  // is asked, and decides.
  const notReady = fakeConsole(
    connect({
      "connect::accounts::can-sign-in-here": () => ({
        ready: false,
        why: "unsupported",
      }),
    })
  );
  const notReadyRegistry = await ready(notReady);
  await click(notReadyRegistry, {
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  assert.equal(
    calledWith(notReady.calls, "connect::accounts::sign-in-here").length,
    1
  );
});

type NotHereCode = typeof NotHere.Type;

/** The row's readiness for Todoist when connect answers `why`. */
const readinessFor = async (why: NotHereCode) => {
  const console = fakeConsole(
    connect({
      "connect::accounts::can-sign-in-here": () => ({
        ready: false,
        reason: PLANTED,
        why,
      }),
    })
  );
  const registry = await ready(console);
  const read = registry.get(canSignInHere);
  assert.ok(read._tag === "Success");
  return read.value.get("todoist");
};

test("the row notes only what the person can act on or would be surprised by: a refused exception, no https public_url, no PKCE, a sign-in that is no consent page", async () => {
  const quiet: NotHereCode[] = [
    "unsupported",
    "no_browser",
    "unknown",
    "moved",
    "other",
  ];
  const noted: NotHereCode[] = [
    "not_allowed",
    "not_configured",
    "no_pkce",
    "not_oauth",
  ];
  const [quietAnswers, notedAnswers] = await Promise.all([
    Promise.all(quiet.map(readinessFor)),
    Promise.all(noted.map(readinessFor)),
  ]);
  assert.deepEqual(
    quietAnswers,
    quiet.map(() => ({ ready: false }))
  );
  // Each says the page's own sentence for its code, never connect's words.
  assert.deepEqual(
    notedAnswers.map((answer) => answer?.why),
    noted.map((why) => notHereWords(why))
  );
});

test("connect's word that a sign-in here ended ends that attempt's wait, says how in the page's words, and offers a new tab", async () => {
  const console = fakeConsole(connect());
  const registry = await ready(console);
  await click(registry, {
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  // An earlier attempt's ending (another tab) is not this wait's.
  await console.fire("connect::accounts::on-sign-in-ended", {
    account: "work",
    outcome: "declined",
    service: "todoist",
    tab: "tab-earlier",
  });
  assert.equal(registry.get(waitState).waiting.length, 1);
  assert.deepEqual(registry.get(hereFallback), {});
  await console.fire("connect::accounts::on-sign-in-ended", {
    account: "work",
    outcome: "declined",
    service: "todoist",
    tab: "tab-7",
  });
  assert.deepEqual(registry.get(waitState).waiting, []);
  assert.equal(
    registry.get(problems).todoist,
    "The Todoist sign-in was declined. Nothing was changed."
  );
  assert.deepEqual(registry.get(hereFallback), { todoist: true });
});

test("an ending for rights the app lacks leaves it to the attempt to say so", async () => {
  let attempt: typeof accountAttempt.output.Type = {
    service: "todoist",
    state: "waiting",
  };
  const console = fakeConsole(
    connect({ "connect::accounts::attempt": () => attempt })
  );
  const registry = await ready(console);
  await click(registry, {
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  await console.fire("connect::accounts::on-sign-in-ended", {
    account: "work",
    app_lacks_rights: true,
    outcome: "failed",
    service: "todoist",
    tab: "tab-7",
  });
  assert.equal(registry.get(waitState).waiting.length, 1);
  assert.deepEqual(registry.get(problems), {});
  attempt = {
    reason: { key: APP_LACKS_RIGHTS, text: PLANTED },
    service: "todoist",
    state: "failed",
  };
  await console.fire(attemptEnded.id, { attempt: "example-attempt" });
  await Effect.runPromise(
    waitFor(
      "the attempt to end",
      () => registry.get(waitState).waiting.length === 0,
      { within: "5 seconds" }
    )
  );
  assert.equal(
    registry.get(problems).todoist,
    attemptWords(APP_LACKS_RIGHTS, "Todoist")
  );
});

test("an ending that comes before the page knows its tab ends that attempt once it does", async () => {
  const console = fakeConsole(connect());
  const registry = await ready(console);
  // Declined faster than sign-in-here's answer reached the page.
  await console.fire("connect::accounts::on-sign-in-ended", {
    account: "work",
    outcome: "failed",
    service: "todoist",
    tab: "tab-7",
  });
  await click(registry, {
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  assert.deepEqual(registry.get(waitState).waiting, []);
  assert.equal(
    registry.get(problems).todoist,
    "The Todoist sign-in did not finish. Nothing was changed."
  );
  assert.deepEqual(registry.get(hereFallback), { todoist: true });
});

test("after the person stops waiting, its attempt's ending leaves the row alone", async () => {
  const console = fakeConsole(connect());
  const registry = await ready(console);
  await click(registry, {
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  registry.set(waitState, { suite: "todoist", type: "stop" });
  await console.fire("connect::accounts::on-sign-in-ended", {
    account: "work",
    outcome: "declined",
    service: "todoist",
    tab: "tab-7",
  });
  assert.deepEqual(registry.get(problems), {});
  assert.deepEqual(registry.get(hereFallback), {});
});

test("an ending that comes while the tab opens, after the person stopped waiting, leaves the row alone", async () => {
  const held = Promise.withResolvers<HereAnswer>();
  const console = fakeConsole(
    connect({
      "connect::accounts::sign-in-here": async () => await held.promise,
    })
  );
  const registry = await ready(console);
  const clicked = click(registry, {
    inBrowser: { private: false },
    panels: panelsSeen(),
  });
  // While connect opens the tab: the person stops waiting, and the decline comes first.
  registry.set(waitState, { suite: "todoist", type: "stop" });
  await console.fire("connect::accounts::on-sign-in-ended", {
    account: "work",
    outcome: "declined",
    service: "todoist",
    tab: "tab-7",
  });
  held.resolve({
    account: "work",
    expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    attempt: "example-attempt",
    outcome: "opened",
    tab: "tab-7",
  });
  await clicked;
  assert.deepEqual(registry.get(problems), {});
  assert.deepEqual(registry.get(hereFallback), {});
  assert.deepEqual(registry.get(waitState).waiting, []);
});

test("a reload remembers only the confirmed client and callback, and a mismatch asks again", async () => {
  let callback = "http://127.0.0.1:3111/connect/callback";
  let client = "first";
  let mismatch = false;
  const detail = Promise.withResolvers<object>();
  let accepted = false;
  const prompts: string[] = [];
  const host = fakeConsole(
    connect({
      "connect::accounts::sign-in-tab": () => ({
        account: "work",
        service: "todoist",
        services: ["Todoist"],
        moves: [],
        client: "Work",
        address: "https://consent.example.com",
        callback,
        confirm: "reviewed",
        registration: { ref: client, id: client },
      }),
      "connect::accounts::attempt": async () =>
        mismatch
          ? await detail.promise
          : { state: "done", account: "work", service: "todoist" },
      "connect::accounts::sign-in-here": () => ({
        account: "work",
        outcome: "opened",
        tab: "here",
        attempt: crypto.randomUUID(),
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      }),
    })
  );
  let registry = await ready(host);
  onTestFinished(() => {
    registry.dispose();
  });
  const start = async () => {
    registry.set(startSignIn, {
      suite: { ...todoist(), providerTab: true },
      action: {
        kind: "sign-in",
        input: { service: "todoist", account: "work" },
      },
      inBrowser: { private: true },
      confirm: async (words) => {
        const { description } = words(false);
        prompts.push(JSON.stringify(description));
        return await Promise.resolve(accepted);
      },
    });
    await Effect.runPromise(
      AtomRegistry.getResult(registry, startSignIn, { suspendOnWaiting: true })
    );
    if (mismatch) {
      return;
    }
    await Effect.runPromise(
      waitFor(
        "the attempt to finish",
        () => registry.get(waitState).waiting.length === 0,
        { within: "5 seconds" }
      )
    );
  };
  await start();
  assert.deepEqual(
    calledWith(host.calls, "connect::accounts::sign-in-here"),
    []
  );
  assert.deepEqual(registry.get(waitState).waiting, []);
  accepted = true;
  await start();
  registry.dispose();
  registry = await ready(host);
  await start();
  assert.equal(prompts.length, 2);
  assert.ok(prompts[1]?.includes(callback) === true);
  assert.deepEqual(
    calledWith(host.calls, "connect::accounts::sign-in-here")[0],
    {
      service: "todoist",
      account: "work",
      private: true,
      confirm: "reviewed",
    }
  );
  client = "second";
  await start();
  assert.equal(prompts.length, 3);
  assert.ok(prompts[2]?.includes(client) === true);
  callback = "https://new.example.com/connect/callback";
  mismatch = true;
  await start();
  assert.ok(prompts[3]?.includes(callback) === true);
  await host.fire("connect::accounts::on-sign-in-ended", {
    account: "work",
    outcome: "failed",
    service: "todoist",
    tab: "here",
    redirect_mismatch: true,
  });
  assert.equal(registry.get(waitState).waiting.length, 1);
  detail.resolve({
    state: "failed",
    service: "todoist",
    redirect_uri: callback,
    reason: { key: "sign-in.redirect-mismatch", text: PLANTED },
  });
  await Effect.runPromise(
    waitFor(
      "the exact callback",
      () =>
        readAs(registry.get(problems).todoist ?? "", false).includes(callback),
      { within: "5 seconds" }
    )
  );
  await start();
  assert.equal(prompts.length, 5);
});
