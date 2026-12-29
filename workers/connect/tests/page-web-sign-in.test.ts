// A web account's sign-in on the Connections page (ui/src/state.ts) over an in-memory console:
// it asks connect for the sign-in, opens iii's Browser panel on the tab connect answers and no tab
// of the browser's own, waits for Continue on the row, passes Continue to connect, and says why a
// sign-in cannot start before anyone presses anything. OAuth sign-ins still open a tab.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { waitFor } from "iii-effect";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import type { Account } from "../src/contracts.ts";
import { sample } from "../ui/fixtures/sample.ts";
import { readAs } from "../ui/src/both-ways.ts";
import { notReadyWords } from "../ui/src/failure-words.ts";
import type { NotReadyAnswer } from "../ui/src/failure-words.ts";
import { webSignInOf } from "../ui/src/sign-in-tab.ts";
import type { Opener, Panels, SignInTab } from "../ui/src/sign-in-tab.ts";
import {
  announcement,
  webReadiness,
  continueSignIn,
  discardSignIn,
  problems,
  snapshot,
  startSignIn,
  waitState,
} from "../ui/src/state.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { ServiceEntry, SuiteRow } from "../ui/src/suites.ts";
import { listed, service, withReadiness } from "./service-answers.ts";

const BASE = "https://engine.example.com:3111";

/** A value a failure or an answer carries, which the page must never show. */
const PLANTED = "k-planted-0123456789abcdef";

const network: ServiceEntry = {
  accounts: ["home"],
  id: "network",
  name: "Network",
  sign_in_url: `${BASE}/connect/start?service=network`,
  suite: "network",
  suite_name: "Network",
  takes: "web",
};

const home: Account = {
  account: "home",
  connected_at: "2026-03-01T09:00:00Z",
  default: true,
  identity: { id: "network:home", name: "home" },
  labels: [],
  scopes: [],
  service: "network",
  services: ["network"],
  sign_in_url: `${BASE}/connect/start?service=network&account=home`,
  status: "needs_sign_in",
};

const services = [...sample.services, network];
const accounts = [...sample.accounts, home];

/** What connect answers by function, where a test answers differently. */
type Answers = Partial<Record<string, () => object>>;

/** What connect answers when no test says otherwise: the lists with a web suite, and each call. */
const ANSWERS = new Map<string, () => object>([
  ["connect::accounts::list", () => ({ accounts })],
  [
    "connect::accounts::sign-in",
    () => ({
      account: "main",
      service: "todoist",
      attempt: "example-attempt",
      url: `${BASE}/connect/start?service=todoist`,
    }),
  ],
  ["connect::accounts::web-can-sign-in", () => ({ ready: true })],
  ["connect::accounts::web-continue", () => ({ continued: true })],
  [
    "connect::accounts::web-sign-in",
    () => ({
      account: "home",
      expires_at: "2026-03-01T09:10:00Z",
      attempt: "example-attempt",
      state: "signing_in",
      tab: "tab-1",
    }),
  ],
  ["connect::clients::list", () => ({ clients: sample.clients })],
  ["connect::services::list", () => ({ services })],
]);

/** Connect as the page reads it, with a web suite, and what a test answers differently. */
const connect = (answers: Answers = {}): Parameters<typeof fakeConsole>[0] =>
  withReadiness((functionId) => {
    const answer = answers[functionId] ?? ANSWERS.get(functionId);
    if (answer === undefined) {
      throw new Error(`not connect's: ${functionId}`);
    }
    return answer();
  });

type Tab = SignInTab & { at: string | null; closed: boolean };

/** A browser that opens stand-in tabs, and counts them. */
const browser = (): Opener & { readonly tabs: Tab[] } => {
  const tabs: Tab[] = [];
  return {
    host: "console.example.com",
    open: () => {
      const tab: Tab = {
        at: null,
        close: () => {
          tab.closed = true;
        },
        closed: false,
        location: {
          replace: (url: string) => {
            tab.at = url;
          },
        },
        opener: {},
      };
      tabs.push(tab);
      return tab;
    },
    tabs,
  };
};

/** The console's panels, as host.panels: what each open asked for. */
const panelsSeen = (): Panels & { readonly opened: unknown[] } => {
  const opened: unknown[] = [];
  return {
    open: (request) => {
      opened.push(request);
    },
    opened,
  };
};

const suite = (id: string): SuiteRow => {
  const found = suitesOf(services, accounts).find((each) => each.id === id);
  assert.ok(found, `the lists have a ${id} suite`);
  return found;
};

const calledWith = (
  calls: readonly { readonly functionId: string; readonly payload: unknown }[],
  functionId: string
) =>
  calls.flatMap((each) =>
    each.functionId === functionId ? [each.payload] : []
  );

/** Clicks a suite's action and waits until the sign-in started, or failed. */
const click = async (
  registry: AtomRegistry.AtomRegistry,
  row: SuiteRow,
  action: SuiteRow["connect"],
  given: { readonly browser?: Opener; readonly panels?: Panels }
) => {
  registry.set(startSignIn, { action, suite: row, ...given });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, startSignIn, { suspendOnWaiting: true })
  );
};

test("every sign-in of a web suite's row is one the Browser panel takes; an OAuth suite's is not", () => {
  const web = suite("network");
  const [row] = web.accounts;
  assert.deepEqual(webSignInOf(web, web.connect), { service: "network" });
  assert.ok(row?.again);
  assert.deepEqual(webSignInOf(web, row.again), {
    account: "home",
    service: "network",
    again: true,
  });
  assert.deepEqual(
    webSignInOf(web, {
      input: { account: "work", service: "network" },
      kind: "sign-in",
    }),
    { account: "work", service: "network" }
  );
  const todoist = suite("todoist");
  assert.equal(webSignInOf(todoist, todoist.connect), undefined);
});

test("a web sign-in asks connect, opens the Browser panel on its tab, opens no tab, and waits for Continue", async () => {
  const console = fakeConsole(connect());
  const registry = console.registry();
  registry.mount(waitState);
  const tabs = browser();
  const panels = panelsSeen();
  const web = suite("network");
  const [row] = web.accounts;
  assert.ok(row?.again);
  await click(registry, web, row.again, { browser: tabs, panels });
  assert.deepEqual(
    calledWith(console.calls, "connect::accounts::web-sign-in"),
    [{ account: "home", service: "network", again: true }]
  );
  assert.deepEqual(calledWith(console.calls, "connect::accounts::sign-in"), []);
  assert.deepEqual(panels.opened, [
    { context: { sessionId: "tab-1" }, pageId: "browser" },
  ]);
  assert.equal(tabs.tabs.length, 0);
  assert.deepEqual(registry.get(waitState).waiting, [
    {
      account: "home",
      attempt: "example-attempt",
      beside: ["home"],
      inBrowser: { service: "network" },
      needed: true,
      webReconnect: true,
      name: "Network",
      suite: "network",
    },
  ]);
});

for (const timing of ["opening", "waiting", "unreadable"] as const) {
  test(`a list read before Reconnect cannot finish the tab while ${timing}`, async ({
    onTestFinished,
  }) => {
    const rendered: Account = {
      ...home,
      status: "connected",
      checked_at: home.connected_at,
    };
    const stale = { ...rendered, checked_at: "2026-03-02T09:00:00Z" };
    const list = Promise.withResolvers<{ accounts: Account[] }>();
    const opened = Promise.withResolvers<true>();
    let reads = 0;
    let done = false;
    let unavailable = timing === "unreadable";
    const client = fakeConsole(
      connect({
        "connect::accounts::list": async () => {
          reads += 1;
          return reads === 1 ? { accounts: [rendered] } : await list.promise;
        },
        "connect::accounts::web-sign-in": async () => {
          await opened.promise;
          return ANSWERS.get("connect::accounts::web-sign-in")?.();
        },
        "connect::accounts::attempt": () => {
          if (unavailable) {
            unavailable = false;
            throw new Error("Attempt temporarily unavailable");
          }
          return done
            ? { state: "done", service: network.id, account: home.account }
            : { state: "waiting", service: network.id };
        },
      })
    );
    const registry = client.registry();
    onTestFinished(() => {
      registry.dispose();
    });
    registry.mount(waitState);
    registry.mount(snapshot);
    const read = async () =>
      await Effect.runPromise(
        AtomRegistry.getResult(registry, snapshot, { suspendOnWaiting: true })
      );
    const before = await read();
    const [web] = suitesOf([network], before.accounts);
    const again = web?.accounts[0]?.again;
    assert.ok(web && again);
    registry.refresh(snapshot);
    assert.equal(reads, 2);
    const start = click(registry, web, again, { panels: panelsSeen() });
    assert.deepEqual(
      calledWith(client.calls, "connect::accounts::web-sign-in"),
      [{ service: network.id, account: home.account, again: true }]
    );
    if (timing !== "opening") {
      opened.resolve(true);
      await start;
    }
    list.resolve({ accounts: [stale] });
    const after = await read();
    assert.equal(after.accounts[0]?.checked_at, stale.checked_at);
    const attempts = () =>
      calledWith(client.calls, "connect::accounts::attempt");
    const current = { attempt: "example-attempt" };
    assert.deepEqual(attempts(), timing === "opening" ? [] : [current]);
    assert.equal(unavailable, false);
    const changed = async (at: string) => {
      await client.fire("connect::accounts::on-changed", {
        account: home.account,
        service: network.id,
        status: "connected",
        message: "",
        at,
      });
    };
    await changed(stale.checked_at);
    if (timing === "opening") {
      opened.resolve(true);
      await start;
    }
    assert.deepEqual(
      attempts(),
      timing === "opening" ? [current] : [current, current]
    );
    const [wait] = registry.get(waitState).waiting;
    assert.equal(wait?.inBrowser?.service, network.id);
    assert.equal(wait?.attempt, "example-attempt");
    assert.deepEqual(registry.get(waitState).undo, []);
    assert.equal(registry.get(waitState).said, null);
    done = true;
    await changed("2026-03-03T09:00:00Z");
    await Effect.runPromise(
      waitFor(
        "the current tab to finish",
        () => registry.get(waitState).waiting.length === 0
      )
    );
    assert.match(
      readAs(registry.get(announcement)?.text ?? "", false),
      /is connected/u
    );
    assert.equal(registry.get(waitState).said, null);
  });
}

test("Continue on the row goes to connect for the waiting account", async () => {
  const console = fakeConsole(connect());
  const registry = console.registry();
  registry.mount(waitState);
  const web = suite("network");
  await click(registry, web, web.connect, { panels: panelsSeen() });
  registry.set(continueSignIn, {
    account: "home",
    service: "network",
    suite: web,
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, continueSignIn, {
      suspendOnWaiting: true,
    })
  );
  assert.deepEqual(
    calledWith(console.calls, "connect::accounts::web-continue"),
    [{ account: "home", service: "network" }]
  );
  // The account event ends the wait, not the press.
  assert.equal(registry.get(waitState).waiting.length, 1);
  // Keep the option to reopen even before the account event arrives.
  const [undo] = registry.get(waitState).undo;
  assert.ok(undo);
  assert.equal(undo.suite, web.id);
  registry.set(waitState, {
    event: {
      account: "home",
      at: home.connected_at,
      message: "",
      service: web.id,
      status: "needs_sign_in",
    },
    type: "event",
  });
  assert.deepEqual(registry.get(waitState).undo, [undo]);
  const panels = panelsSeen();
  await click(registry, web, undo.action, { panels });
  assert.deepEqual(registry.get(waitState).undo, []);
  assert.equal(registry.get(waitState).waiting[0]?.inBrowser?.service, web.id);
  assert.equal(panels.opened.length, 1);
  assert.deepEqual(
    console.calls
      .filter(
        ({ functionId }) =>
          functionId.startsWith("connect::accounts::web-") ||
          functionId.includes("remove")
      )
      .map(({ functionId, payload }) => [functionId, payload]),
    [
      ["connect::accounts::web-sign-in", { service: web.id }],
      ["connect::accounts::web-continue", { account: "home", service: web.id }],
      ["connect::accounts::web-sign-in", { account: "home", service: web.id }],
    ]
  );
  assert.deepEqual(registry.get(problems), {});
});

test("Continue pressed while the sign-in is being checked keeps waiting for its result", async () => {
  const console = fakeConsole(
    connect({
      "connect::accounts::web-continue": () => ({
        checking: true,
        continued: false,
      }),
    })
  );
  const registry = console.registry();
  registry.mount(waitState);
  const web = suite("network");
  await click(registry, web, web.connect, { panels: panelsSeen() });
  registry.set(continueSignIn, {
    account: "home",
    service: "network",
    suite: web,
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, continueSignIn, {
      suspendOnWaiting: true,
    })
  );
  const [wait] = registry.get(waitState).waiting;
  assert.equal(wait?.checking, true);
  assert.deepEqual(registry.get(problems), {});
  // Its result ends the wait as ever.
  registry.set(waitState, {
    event: {
      account: "home",
      at: home.connected_at,
      message: "",
      not_confirmed: true,
      service: web.id,
      status: "needs_sign_in",
    },
    type: "event",
  });
  assert.deepEqual(registry.get(waitState).waiting, []);
  assert.equal(
    registry.get(waitState).said?.text,
    "Network: the sign-in could not be confirmed."
  );
});

for (const account of ["home", "work"]) {
  test(`Discard of ${account} leaves ${account === "home" ? "nothing" : "home"} to reopen`, async () => {
    const console = fakeConsole(
      connect({
        "connect::accounts::web-continue": () => ({ continued: true }),
        "connect::accounts::web-discard": () => ({ discarded: true }),
      })
    );
    const registry = console.registry();
    registry.mount(waitState);
    const web = suite("network");
    await click(registry, web, web.connect, { panels: panelsSeen() });
    registry.set(continueSignIn, {
      account: "home",
      service: "network",
      suite: web,
    });
    await Effect.runPromise(
      AtomRegistry.getResult(registry, continueSignIn, {
        suspendOnWaiting: true,
      })
    );
    assert.equal(registry.get(waitState).undo.length, 1);
    registry.set(discardSignIn, {
      account,
      service: "network",
      suite: web,
      who: account,
    });
    await Effect.runPromise(
      AtomRegistry.getResult(registry, discardSignIn, {
        suspendOnWaiting: true,
      })
    );
    assert.equal(
      registry.get(waitState).undo.length,
      account === "home" ? 0 : 1
    );
  });
}

test("Continue with no sign-in waiting any more stops waiting and says to connect again", async () => {
  const console = fakeConsole(
    connect({
      "connect::accounts::web-continue": () => ({ continued: false }),
    })
  );
  const registry = console.registry();
  registry.mount(waitState);
  const web = suite("network");
  await click(registry, web, web.connect, { panels: panelsSeen() });
  registry.set(continueSignIn, {
    account: "home",
    service: "network",
    suite: web,
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, continueSignIn, {
      suspendOnWaiting: true,
    })
  );
  assert.deepEqual(registry.get(waitState).waiting, []);
  assert.deepEqual(registry.get(problems), {
    network: "No sign-in of Network was waiting any more. Connect it again.",
  });
});

test("a web sign-in connect refuses keeps the page's sentence for it, opens nothing and stops waiting", async () => {
  const console = fakeConsole(
    connect({
      "connect::accounts::web-sign-in": () => {
        throw typedFailure("connect::accounts::web-sign-in", {
          _tag: "SignInFailed",
          kind: "service",
          reason: PLANTED,
          said: {
            args: { suite: PLANTED },
            id: "web-sign-in.no-keeper",
          },
        });
      },
    })
  );
  const registry = console.registry();
  registry.mount(waitState);
  const tabs = browser();
  const panels = panelsSeen();
  const web = suite("network");
  await click(registry, web, web.connect, { browser: tabs, panels });
  // The page's sentence for the phrase, named from the row; nothing that came with it.
  assert.deepEqual(registry.get(problems), {
    network:
      "Network's sign-in could not be started: signing in to websites is not running on this machine. Nothing for you to do; try again once it runs.",
  });
  assert.equal(JSON.stringify(registry.get(problems)).includes(PLANTED), false);
  assert.deepEqual(registry.get(waitState).waiting, []);
  assert.deepEqual(panels.opened, []);
  assert.equal(tabs.tabs.length, 0);
});

test("an OAuth sign-in still opens its own tab, and no panel", async () => {
  const console = fakeConsole(connect());
  const registry = console.registry();
  registry.mount(waitState);
  const tabs = browser();
  const panels = panelsSeen();
  const todoist = suite("todoist");
  await click(registry, todoist, todoist.connect, { browser: tabs, panels });
  assert.equal(tabs.tabs[0]?.at, `${BASE}/connect/start?service=todoist`);
  assert.deepEqual(panels.opened, []);
  assert.deepEqual(
    calledWith(console.calls, "connect::accounts::web-sign-in"),
    []
  );
});

test("a web suite whose sign-in cannot start says why in the page's words for connect's code, and offers no sign-in", async () => {
  const why =
    "iii's browser is not answering, so the sign-in page cannot open. Nothing for you to do; this comes back once the browser runs.";
  const console = fakeConsole(
    connect({
      "connect::accounts::web-can-sign-in": () => ({
        // The reason that comes with the answer is never shown: the page says its own by `why`.
        ready: false,
        reason: PLANTED,
        why: "browser_unavailable",
      }),
    })
  );
  const registry = console.registry();
  registry.mount(webReadiness);
  await Effect.runPromise(AtomRegistry.getResult(registry, snapshot));
  const notReady = await Effect.runPromise(
    AtomRegistry.getResult(registry, webReadiness, { suspendOnWaiting: true })
  );
  // Only the web suite is asked.
  assert.deepEqual(
    calledWith(console.calls, "connect::accounts::sign-in-readiness"),
    [{ web: ["network"] }]
  );
  assert.deepEqual([...notReady], [["network", { message: why }]]);
  const rows = suitesOf(services, accounts, sample.clients, notReady);
  const web = rows.find((each) => each.id === "network");
  assert.equal(web?.cannotStart?.message, why);
  assert.equal(
    rows.find((each) => each.id === "todoist")?.cannotStart,
    undefined
  );
});

test("ASVZ cannot start until a fresh check confirms the route is ready", async ({
  onTestFinished,
}) => {
  const asvz = service("asvz", "ASVZ", "web");
  let ready = false;
  const client = fakeConsole(
    connect({
      "connect::services::list": () => ({ services: [asvz] }),
      "connect::accounts::web-can-sign-in": () =>
        ready
          ? { ready }
          : {
              ready,
              why: "route_unavailable",
              route_state: "exit_offline",
              route: "home",
              tailscale: { configuration_id: "settings-1", page: true },
            },
    })
  );
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(webReadiness);
  const read = async () => {
    const sites = await Effect.runPromise(
      AtomRegistry.getResult(registry, webReadiness, { suspendOnWaiting: true })
    );
    const [row] = suitesOf([asvz], [], [], sites);
    assert.ok(row);
    await click(registry, row, row.connect, {});
    return row;
  };
  const blocked = await read();
  assert.equal(blocked.cannotStart?.exit?.route, "home");
  assert.deepEqual(
    calledWith(client.calls, "connect::accounts::web-sign-in"),
    []
  );
  ready = true;
  registry.refresh(webReadiness);
  const available = await read();
  assert.equal(available.cannotStart, undefined);
  assert.deepEqual(calledWith(client.calls, "connect::accounts::web-sign-in"), [
    { service: "asvz" },
  ]);
});

/** What the page says for ASVZ when its route is not up for `state`, named `given` or not at all. */
const route = (
  state: NonNullable<NotReadyAnswer["route_state"]>,
  given?: string
) =>
  notReadyWords(
    given === undefined
      ? { route_state: state, why: "route_unavailable" }
      : { route: given, route_state: state, why: "route_unavailable" },
    "ASVZ"
  );

test("a route that is not up names the site and its exit node, and says the exit node is offline only when it is", () => {
  // Nothing running at the server's end of the route: what is not up is its connection, never the exit node.
  assert.equal(
    route("down", "home"),
    "ASVZ goes out through your home exit node, and the server's connection to it isn't up. The Tailscale setup steps say what's missing."
  );
  assert.equal(
    route("not_set_up", "home"),
    "ASVZ goes out through your home exit node, and the server's connection to it isn't set up yet. The Tailscale setup steps say what's missing."
  );
  assert.equal(
    route("exit_offline", "home"),
    "Your home exit node is offline. This comes back when it does."
  );
  assert.equal(
    route("starting", "home"),
    "The connection to your home exit node is starting. Try again in a moment."
  );
  assert.equal(
    route("no_tailscale", "home"),
    "Tailscale on the server isn't answering, so ASVZ can't go out through your home exit node. This comes back once it runs."
  );
  assert.equal(
    route("browser_takes_no_proxy", "home"),
    "iii's browser here can't go out through your home exit node, so ASVZ can't sign in from here yet. Nothing for you to do."
  );
  assert.equal(
    route("elsewhere"),
    "ASVZ is set to sign in from another device, which iii can't do yet. Change where it signs in from in the server's settings."
  );
  // No route's name: the exit node is the person's all the same.
  assert.equal(
    route("exit_offline"),
    "Your exit node is offline. This comes back when it does."
  );
  // With another code, a route state means nothing.
  assert.equal(
    notReadyWords(
      { route: "home", route_state: "down", why: "unknown_site" },
      "ASVZ"
    ),
    "Signing in to this site isn't set up on this server yet. It's set up on the server itself, not here."
  );
  // Without a state, the sentence for the code alone.
  assert.equal(
    notReadyWords({ why: "route_unavailable" }, "ASVZ"),
    "This site goes out through an exit node, and the server's connection to it isn't up. The Tailscale setup steps say what's missing."
  );
});

test("Continue connect refuses keeps the page's sentence for it, never what came with it", async () => {
  const console = fakeConsole(
    connect({
      "connect::accounts::web-continue": () => {
        throw typedFailure("connect::accounts::web-continue", {
          _tag: "SignInFailed",
          kind: "service",
          reason: PLANTED,
          said: {
            args: { suite: PLANTED },
            id: "web-sign-in.not-continued",
          },
        });
      },
    })
  );
  const registry = console.registry();
  registry.mount(waitState);
  const web = suite("network");
  await click(registry, web, web.connect, { panels: panelsSeen() });
  registry.set(continueSignIn, {
    account: "home",
    service: "network",
    suite: web,
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, continueSignIn, {
      suspendOnWaiting: true,
    })
  );
  assert.deepEqual(registry.get(problems), {
    network:
      "Network's sign-in could not go on: signing in to websites did not answer. Try again in a moment.",
  });
  assert.equal(JSON.stringify(registry.get(problems)).includes(PLANTED), false);
});

test("a successful sign-in clears the reopen button even when Continue finishes late", async () => {
  const registry = fakeConsole(connect()).registry();
  registry.mount(waitState);
  const web = suite("network");
  await click(registry, web, web.connect, { panels: panelsSeen() });
  const [wait] = registry.get(waitState).waiting;
  assert.ok(wait);
  registry.set(waitState, { type: "continued", wait });
  registry.set(waitState, {
    type: "event",
    event: {
      account: "home",
      at: home.connected_at,
      message: "",
      service: web.id,
      status: "connected",
    },
  });
  registry.set(waitState, { type: "continued", wait });
  assert.deepEqual(registry.get(waitState).undo, []);
  assert.deepEqual(registry.get(waitState).waiting, []);
});

test("Reconnect asks to replace the enabled web session while Connect starts a new one", () => {
  const [web] = suitesOf([network], [{ ...home, status: "connected" }]);
  const row = web?.accounts[0];
  assert.ok(web && row?.again);
  assert.deepEqual(webSignInOf(web, row.again), {
    account: "home",
    service: "network",
    again: true,
  });
  assert.deepEqual(webSignInOf(web, web.connect), { service: "network" });
});

test("AWS returns a link and waits while ASVZ reports a failed start on its own row", async ({
  onTestFinished,
}) => {
  const client = fakeConsole(
    connect({
      "connect::accounts::sign-in": () => ({
        service: "aws",
        account: "main",
        attempt: "aws-attempt",
        url: `${BASE}/connect/start?service=aws&account=main&site=example.awsapps.com&region=us-east-1`,
      }),
      "connect::accounts::web-sign-in": () => {
        throw typedFailure("connect::accounts::web-sign-in", {
          _tag: "SignInFailed",
          kind: "service",
          reason: PLANTED,
          said: { args: { suite: "ASVZ" }, id: "web-sign-in.not-kept" },
        });
      },
    })
  );
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(waitState);
  const rows = suitesOf(listed.services, []);
  const aws = rows.find((row) => row.id === "aws");
  const asvz = rows.find((row) => row.id === "asvz");
  assert.ok(aws?.asksSite && asvz);
  const tabs = browser();
  const panels = panelsSeen();
  const input = {
    region: "us-east-1",
    service: "aws",
    site: "example.awsapps.com",
  };
  await click(registry, aws, { input, kind: "sign-in" }, { browser: tabs });
  await click(registry, asvz, asvz.connect, { panels });
  assert.deepEqual(calledWith(client.calls, "connect::accounts::sign-in"), [
    input,
  ]);
  assert.deepEqual(calledWith(client.calls, "connect::accounts::web-sign-in"), [
    { service: "asvz" },
  ]);
  assert.deepEqual(registry.get(problems), {
    asvz: "ASVZ was not connected: the account could not be kept. Try again.",
  });
  const [wait] = registry.get(waitState).waiting;
  assert.ok(wait?.retry);
  assert.deepEqual(wait.retry, { kind: "sign-in", input });
  assert.equal(
    tabs.tabs[0]?.at,
    `${BASE}/connect/start?service=aws&account=main&site=example.awsapps.com&region=us-east-1`
  );
  await click(registry, aws, wait.retry, { browser: tabs });
  assert.equal(tabs.tabs.length, 2);
  assert.equal(registry.get(waitState).waiting.length, 1);
  registry.set(waitState, { type: "stop", suite: "aws" });
  assert.deepEqual(registry.get(waitState).waiting, []);
  assert.deepEqual(panels.opened, []);
});

test("a website choice keeps the app account and opens the selected home", async () => {
  const console = fakeConsole(connect());
  const registry = console.registry();
  registry.mount(waitState);
  const web = suite("network");
  const origin = "https://shop.example.org";
  await click(
    registry,
    web,
    { ...web.connect, origin, appAccount: "home" },
    { panels: panelsSeen() }
  );
  assert.deepEqual(
    calledWith(console.calls, "connect::accounts::web-sign-in"),
    [{ service: "network", origin, app_account: "home" }]
  );
  const [pending] = registry.get(waitState).waiting;
  assert.equal(pending?.account, "home");
  assert.equal(pending?.attempt, "example-attempt");
  assert.equal(registry.get(waitState).said, null);
});
