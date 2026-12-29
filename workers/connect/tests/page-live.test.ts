// The Connections page keeps itself current, and cheaply: a sign-in of any kind that finishes
// anywhere is on every open page without a reload, also on one whose connection was away meanwhile,
// and what the page asks of the engine does not grow with the services or the changes there are.
import assert from "node:assert/strict";

import { constVoid } from "effect/Function";
import { AsyncResult } from "effect/reactivity";
import type { Atom, AtomRegistry } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test, vi } from "vitest";

import {
  accountChanged,
  accountsFromVault,
  addClient,
  attemptEnded,
  checkAccount,
  checkAccounts,
  checksFinished,
  clientsChanged,
  listClients,
  listConnections,
  listServices,
  mcpAccountsChanged,
  mcpAccountsList,
  registerService,
  signIn,
  signInReadiness,
  stepsCheck,
  stepsList,
  stepsWorkersChanged,
} from "../src/contracts.ts";
import { readAs } from "../ui/src/both-ways.ts";
import {
  announcement,
  canSignInHere,
  checkNow,
  installed,
  mcpAccountRows,
  saveApp,
  serviceLimits,
  shown,
  siteIcons,
  snapshot,
  startSignIn,
  vaultAccounts,
  waitState,
  webReadiness,
} from "../ui/src/state.ts";
import { checkStepAccount, stepRows } from "../ui/src/steps-state.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { Account } from "../ui/src/suites.ts";
import { answers, chat, keyAccount, service } from "./service-answers.ts";

const SERVICES = 50;
/** Every tenth is a website, whose sign-in is asked of web-sessions. */
const services = Array.from({ length: SERVICES }, (_, index) =>
  service(
    `service-${index}`,
    `Service ${index}`,
    index % 10 === 0 ? "web" : "sign_in"
  )
);

/** The page's reads, all of them mounted as the open page has them. */
const mounted =
  <A>(atom: Atom.Atom<A>) =>
  (registry: AtomRegistry.AtomRegistry) =>
    registry.mount(atom);
const PAGE = [
  mounted(snapshot),
  mounted(waitState),
  mounted(webReadiness),
  mounted(canSignInHere),
  mounted(installed),
  mounted(mcpAccountRows),
  mounted(siteIcons),
  mounted(serviceLimits),
  mounted(stepRows),
  mounted(vaultAccounts),
];

/** Where connect's own page starts the sign-in of the app saved here. */
const START_LINK =
  "https://engine.example.com:3111/connect/start?service=service-2";

/** When Check now is answered. */
const CHECKED = "2026-03-01T09:30:00.000Z";

/** While held, the lists do not answer. */
interface Slow {
  held?: Promise<boolean>;
}

/** Why no consent page can open in iii's browser now, if none can. */
interface Away {
  why?: string;
}

/** A suite's app as connect lists it, and answers when it is saved. */
const clientOf = (suite: string) => ({
  accounts_bound: [],
  client_id: "example-app",
  client_ref: "example",
  default: true,
  name: "Example",
  redirect_uri: "https://engine.example.com:3111/connect/callback",
  secret_set: true,
  services: [suite],
  state: "set",
  suite,
});

/** An account once Check now was answered; a connect from before proofs says nothing new of it. */
const checkedAgain = (account: Account): Account =>
  account.proof === undefined ? account : { ...account, proved_at: CHECKED };

const open = async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const accounts = [keyAccount("service-1")];
  const down = { now: false, readiness: false };
  /** Why each website's sign-in cannot start, by service; a site that is left out can. */
  const blocked = new Map<string, object>();
  const browser: Away = {};
  const lists: Slow = {};
  const offered = [...services];
  const apps: string[] = [];
  const steps = [{ ...chat, accounts: [...chat.accounts] }];
  const servers: string[] = [];
  const other = answers([]);
  const console = fakeConsole(async (id, payload) => {
    switch (id) {
      case addClient.id: {
        apps.push("service-2");
        return clientOf("service-2");
      }
      case signIn.id: {
        return {
          account: "main",
          attempt: "example-attempt",
          service: "service-2",
          url: START_LINK,
        };
      }
      case "connect::accounts::list": {
        await lists.held;
        if (down.now) {
          throw new Error("connect is starting");
        }
        return { accounts: [...accounts] };
      }
      case signInReadiness.id: {
        if (down.readiness) {
          throw new Error("no answer in time");
        }
        const { here = [], web = [] } = Schema.decodeUnknownSync(
          signInReadiness.input
        )(payload);
        if (web.length === 0) {
          return browser.why === undefined
            ? await other(id, payload)
            : {
                here: here.map((name) => ({
                  ready: false,
                  service: name,
                  why: browser.why,
                })),
                web: [],
              };
        }
        return {
          here: [],
          web: web.map((name) => ({
            ready: !blocked.has(name),
            ...blocked.get(name),
            service: name,
          })),
        };
      }
      case listServices.id: {
        return { services: [...offered], unserved: [] };
      }
      case listClients.id: {
        return {
          clients: apps.map(clientOf),
        };
      }
      case mcpAccountsList.id: {
        return {
          services: servers.map((label) => ({
            accounts: [
              {
                by: "connect",
                label,
                server: `example-mcp-${label}`,
                state: "connected",
              },
            ],
            guard: "ready",
            guard_glob: "example-mcp-*",
            mcp_client: "ready",
            service: "example-mcp",
          })),
        };
      }
      case stepsList.id: {
        return { services: steps };
      }
      case checkAccount.id: {
        const [checked] = accounts;
        assert.ok(checked);
        accounts[0] = checkedAgain(checked);
        return accounts[0];
      }
      case stepsCheck.id: {
        const [row] = steps;
        const [first] = row?.accounts ?? [];
        assert.ok(row && first);
        row.accounts[0] = { ...first, checked_at: CHECKED };
        return { checked: true };
      }
      default: {
        return await other(id, payload);
      }
    }
  });
  const registry = console.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  for (const mount of PAGE) {
    mount(registry);
  }
  await vi.advanceTimersByTimeAsync(0);
  const calls = () => {
    const counts: Record<string, number> = {};
    for (const { functionId } of console.calls) {
      counts[functionId] = (counts[functionId] ?? 0) + 1;
    }
    return counts;
  };
  const names = () => {
    const read = registry.get(snapshot);
    assert.ok(AsyncResult.isSuccess(read));
    return read.value.accounts.map(({ account }) => account);
  };
  return {
    accounts,
    apps,
    blocked,
    browser,
    calls,
    console,
    down,
    lists,
    names,
    offered,
    registry,
    servers,
    steps,
  };
};

/** `count` calls of one function, one every `ms`. */
const burst = async (
  console: ReturnType<typeof fakeConsole>,
  id: string,
  count: number,
  ms: number
): Promise<void> => {
  if (count === 0) {
    return;
  }
  await console.fire(id, {});
  await vi.advanceTimersByTimeAsync(ms);
  await burst(console, id, count - 1, ms);
};

const total = (counts: Readonly<Record<string, number>>) =>
  Object.values(counts).reduce((sum, count) => sum + count, 0);

test("opening the page with 50 services takes eleven calls, none of them for one service", async () => {
  const { calls } = await open();
  assert.deepEqual(calls(), {
    [accountsFromVault.id]: 1,
    "connect::accounts::list": 1,
    [listClients.id]: 1,
    [listConnections.id]: 1,
    "connect::limits": 1,
    [mcpAccountsList.id]: 1,
    [listServices.id]: 1,
    [signInReadiness.id]: 2,
    "connect::site-icons::list": 1,
    [stepsList.id]: 1,
  });
});

test("50 services registering in a burst are read at once and once more, their readiness not again", async () => {
  const { calls, console } = await open();
  const observed = [...console.observers];
  console.calls.length = 0;
  await burst(console, registerService.id, SERVICES, 10);
  await vi.advanceTimersByTimeAsync(60_000);
  assert.deepEqual(calls(), {
    "connect::accounts::list": 2,
    [listClients.id]: 2,
    [listServices.id]: 2,
    "connect::site-icons::list": 2,
    [stepsList.id]: 2,
  });
  // None was taken off and put back, so nothing told meanwhile was lost.
  assert.deepEqual(console.observers, observed);
});

test("50 workers starting again cost a few reads", async () => {
  const { calls, console } = await open();
  console.calls.length = 0;
  // Gone, back, and its details told: three changes of each worker.
  await burst(console, stepsWorkersChanged.id, SERVICES * 3, 5);
  await vi.advanceTimersByTimeAsync(60_000);
  assert.ok(total(calls()) <= 12, JSON.stringify(calls()));
});

test("a read that fails is tried again by itself, and the page shows what it missed", async () => {
  const { accounts, console, down, names } = await open();
  down.now = true;
  accounts.push(keyAccount("service-2", "finished"));
  await console.fire(accountChanged.id, {});
  await vi.advanceTimersByTimeAsync(4000);
  down.now = false;
  await vi.advanceTimersByTimeAsync(1000);
  assert.ok(names().includes("finished"));
});

type Page = Awaited<ReturnType<typeof open>>;

/** The websites and the consent pages whose sign-in the rows offer. */
const readiness = ({ registry }: Page) => {
  const web = registry.get(webReadiness);
  const here = registry.get(canSignInHere);
  return {
    here: AsyncResult.isSuccess(here)
      ? [...here.value.values()].filter(({ ready }) => ready).length
      : here._tag,
    web: AsyncResult.isSuccess(web)
      ? [...web.value.values()].filter((site) => "options" in site).length
      : web._tag,
  };
};

test("a readiness call that fails says so of no site, and is made again by itself", async () => {
  const page = await open();
  assert.deepEqual(readiness(page), { here: 45, web: 5 });
  page.down.readiness = true;
  await page.console.fire(stepsWorkersChanged.id, {});
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual(readiness(page), { here: "Failure", web: "Failure" });
  page.down.readiness = false;
  await vi.advanceTimersByTimeAsync(5000);
  assert.deepEqual(readiness(page), { here: 45, web: 5 });
});

const SLOW_SITE = "service-10";

// A worker that comes back is announced before it has its functions: the read made then says it is
// still away, and nothing tells the page once it is not.
const away = (why: string) => ({ ready: false, why });
const routeAway = (state: string) => ({
  ready: false,
  route: "home",
  route_state: state,
  why: "route_unavailable",
});
test.each([
  ["not_answered", away("not_answered")],
  ["browser_unavailable", away("browser_unavailable")],
  ["no_keeper", away("no_keeper")],
  // A site that goes out through an exit node says it of its route instead.
  ["browser_takes_no_proxy", routeAway("browser_takes_no_proxy")],
  ["no_tailscale", routeAway("no_tailscale")],
  ["down", routeAway("down")],
  ["exit_offline", routeAway("exit_offline")],
  ["starting", routeAway("starting")],
  ["unknown", routeAway("unknown")],
])(
  "a website whose sign-in is off for now (%s) is asked again until it is on",
  async (_why, answer) => {
    const page = await open();
    page.blocked.set(SLOW_SITE, answer);
    await page.console.fire(stepsWorkersChanged.id, {});
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(readiness(page).web, 4);
    page.blocked.clear();
    await vi.advanceTimersByTimeAsync(5000);
    assert.equal(readiness(page).web, 5);
    page.console.calls.length = 0;
    await vi.advanceTimersByTimeAsync(600_000);
    assert.deepEqual(page.calls(), {});
  }
);

test.each(["no_browser", "unknown"])(
  "iii's browser that may be on its way (%s) is asked about again until it is there",
  async (why) => {
    const page = await open();
    const before = readiness(page).here;
    page.browser.why = why;
    await page.console.fire(stepsWorkersChanged.id, {});
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(readiness(page).here, 0);
    delete page.browser.why;
    await vi.advanceTimersByTimeAsync(5000);
    assert.equal(readiness(page).here, before);
    assert.notEqual(before, 0);
    page.console.calls.length = 0;
    await vi.advanceTimersByTimeAsync(600_000);
    assert.deepEqual(page.calls(), {});
  }
);

test.each(["elsewhere", "not_set_up"])(
  "a website whose route only a change of settings brings up (%s) is not asked again on a timer",
  async (state) => {
    const page = await open();
    page.blocked.set(SLOW_SITE, routeAway(state));
    await page.console.fire(stepsWorkersChanged.id, {});
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(readiness(page).web, 4);
    page.console.calls.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    assert.deepEqual(page.calls(), {});
  }
);

for (const { id } of [accountChanged, checksFinished]) {
  test(`a website's sign-in that is off for another reason is asked about again after ${id}`, async () => {
    const page = await open();
    // Only a change of settings ends this one, so nothing asks on its own.
    page.blocked.set(SLOW_SITE, routeAway("not_set_up"));
    await page.console.fire(stepsWorkersChanged.id, {});
    await vi.advanceTimersByTimeAsync(60_000);
    assert.equal(readiness(page).web, 4);
    page.blocked.clear();
    await page.console.fire(id, {});
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(readiness(page).web, 5);
  });
}

/** Registers a service again with other terms, and lets the page read what follows. */
const registeredAgain = async (
  { console, offered }: Page,
  id: string,
  terms: Partial<(typeof services)[number]>
) => {
  const at = offered.findIndex((each) => each.id === id);
  const first = services.find((each) => each.id === id);
  assert.ok(first);
  offered[at] = { ...first, ...terms };
  console.calls.length = 0;
  await console.fire(registerService.id, {});
  await vi.advanceTimersByTimeAsync(60_000);
};
const NOT_YET = { connecting: { not_yet: "It isn't open to everybody yet." } };

test("a website that comes back able to sign in can start one without a reload", async () => {
  const page = await open();
  await registeredAgain(page, SLOW_SITE, NOT_YET);
  // Connect gives its reason and no code, so nothing asks again on its own.
  page.blocked.set(SLOW_SITE, { ready: false, reason: "Not yet." });
  await page.console.fire(stepsWorkersChanged.id, {});
  await vi.advanceTimersByTimeAsync(60_000);
  assert.equal(readiness(page).web, 4);
  page.blocked.clear();
  await registeredAgain(page, SLOW_SITE, {});
  assert.equal(readiness(page).web, 5);
});

test.each([
  ["can't be connected yet", SLOW_SITE, NOT_YET],
  ["signs in by a code", "service-2", { sign_in_by_code: true }],
] as const)(
  "a service that %s once registered again is asked about once, and not while it stays so",
  async (_what, id, terms) => {
    const page = await open();
    const asked = () => page.calls()[signInReadiness.id] ?? 0;
    const read = () => page.calls()[listServices.id];
    await registeredAgain(page, id, terms);
    assert.equal(asked(), 2);
    await registeredAgain(page, id, terms);
    assert.deepEqual([read(), asked()], [1, 0]);
    await registeredAgain(page, id, {});
    assert.equal(asked(), 2);
    await registeredAgain(page, id, {});
    assert.deepEqual([read(), asked()], [1, 0]);
  }
);

test("reading the list again by hand asks readiness again too", async () => {
  const page = await open();
  onTestFinished(page.registry.mount(shown));
  page.down.readiness = true;
  await page.console.fire(stepsWorkersChanged.id, {});
  await vi.advanceTimersByTimeAsync(0);
  page.down.readiness = false;
  page.registry.refresh(shown);
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual(readiness(page), { here: 45, web: 5 });
});

const event = (name: string, account: string) => ({
  account,
  at: "2026-03-01T09:00:00Z",
  message: "",
  service: name,
  status: "connected",
});

/** An account connect now lists, and the event it raises for one. */
const connected = (name: string) => ({
  finish: ({ accounts }: Page) => {
    accounts.push(keyAccount(name, "finished"));
  },
  shows: ({ names }: Page) => names().includes("finished"),
  tells: [accountChanged.id, event(name, "finished")] as const,
});

/** Each way an account or an app comes to be, what connect then says, and where the page shows it. */
interface Kind {
  readonly finish: (page: Page) => void;
  readonly shows: (page: Page) => boolean;
  readonly tells: readonly [string, object];
}

const KINDS = {
  "a consent page in a new tab": connected("service-2"),
  "a consent page in iii's browser": connected("service-3"),
  "a code (AWS, Plex, Audible)": connected("service-4"),
  "a website's session": connected("service-10"),
  "a pasted key": connected("service-5"),
  "an MCP server's account": {
    finish: ({ servers }) => {
      servers.push("work");
    },
    shows: ({ registry }) => {
      const read = registry.get(mcpAccountRows);
      return JSON.stringify(read).includes("work");
    },
    tells: [mcpAccountsChanged.id, {}],
  },
  "an MCP server's account, by its tab coming back": {
    finish: ({ servers }) => {
      servers.push("work");
    },
    shows: ({ registry }) =>
      JSON.stringify(registry.get(mcpAccountRows)).includes("work"),
    tells: [attemptEnded.id, { attempt: "of-another-tab" }],
  },
  "a website's sign-in that opened or closed": {
    ...connected("service-20"),
    tells: [checksFinished.id, {}],
  },
  "a worker's own steps (WhatsApp, Signal)": {
    finish: ({ steps }) => {
      steps[0]?.accounts.push({
        account: "finished",
        name: "+1 202 555 0199",
        status: "connected",
      });
    },
    shows: ({ registry }) =>
      JSON.stringify(registry.get(stepRows)).includes("finished"),
    tells: [accountChanged.id, event(chat.id, "finished")],
  },
  "an app saved": {
    finish: ({ apps }) => {
      apps.push("service-6");
    },
    shows: ({ registry }) => {
      const read = registry.get(snapshot);
      return (
        AsyncResult.isSuccess(read) &&
        read.value.clients.some(({ suite }) => suite === "service-6")
      );
    },
    tells: [clientsChanged.id, { suite: "service-6" }],
  },
} satisfies Record<string, Kind>;

for (const [kind, { finish, shows, tells }] of Object.entries<Kind>(KINDS)) {
  test(`${kind}: every open page shows it when it finishes`, async () => {
    const page = await open();
    assert.equal(shows(page), false);
    finish(page);
    await page.console.fire(...tells);
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(shows(page), true);
  });

  test(`${kind}: a page whose connection was away when it finished shows it once it is back`, async () => {
    const page = await open();
    page.console.connection("disconnected");
    finish(page);
    await vi.advanceTimersByTimeAsync(20_000);
    assert.equal(shows(page), false);
    page.console.connection("connected");
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(shows(page), true);
  });

  test(`${kind}: the second of two changes in a row is shown too`, async () => {
    const page = await open();
    await page.console.fire(...tells);
    finish(page);
    await page.console.fire(...tells);
    await vi.advanceTimersByTimeAsync(1000);
    assert.equal(shows(page), true);
  });
}

test("a saved app is read at once and its sign-in starts, even while a change waits and a read is slow", async () => {
  const { calls, console, lists, registry } = await open();
  const sent: string[] = [];
  const browser = {
    host: "engine.example.com",
    open: () => ({
      close: constVoid,
      closed: false,
      location: {
        replace: (url: string) => {
          sent.push(url);
        },
      },
      opener: null,
    }),
  };
  registry.mount(saveApp);
  registry.mount(startSignIn);
  const read = registry.get(snapshot);
  assert.ok(AsyncResult.isSuccess(read));
  const suite = suitesOf(
    read.value.services,
    read.value.accounts,
    read.value.clients
  ).find(({ id }) => id === "service-2");
  assert.ok(suite);
  // One change was read this second, so the next one waits, and the lists are slow to answer.
  const held = Promise.withResolvers<boolean>();
  lists.held = held.promise;
  await console.fire(accountChanged.id, {});
  await vi.advanceTimersByTimeAsync(0);
  await console.fire(accountChanged.id, {});
  console.calls.length = 0;
  registry.set(saveApp, {
    clientId: "example-app",
    makeDefault: true,
    name: "Example",
    signIn: { action: suite.connect, browser, suite },
    suite,
  });
  await vi.advanceTimersByTimeAsync(0);
  // No time has passed: the app is saved, the lists are being read again, the tab is on its way.
  assert.equal(calls()[addClient.id], 1);
  assert.equal(calls()["connect::accounts::list"], 1);
  assert.deepEqual(sent, [START_LINK]);
  held.resolve(true);
  await vi.advanceTimersByTimeAsync(0);
  const shownNow = registry.get(snapshot);
  assert.ok(AsyncResult.isSuccess(shownNow));
  assert.ok(shownNow.value.clients.some((app) => app.suite === suite.id));
});

test("a check anywhere is one read of the rows, and none follows from it", async () => {
  const { calls, console } = await open();
  await vi.advanceTimersByTimeAsync(5000);
  const lists = {
    "connect::accounts::list": 1,
    [listClients.id]: 1,
    [listServices.id]: 1,
    [signInReadiness.id]: 2,
  };
  console.calls.length = 0;
  await console.fire(checksFinished.id, {});
  await vi.advanceTimersByTimeAsync(600_000);
  assert.deepEqual(calls(), { ...lists, [stepsList.id]: 1 });
  // A scheduled round tells of itself so; its own call is no second reason to read.
  console.calls.length = 0;
  await console.fire(checkAccounts.id, {});
  await vi.advanceTimersByTimeAsync(600_000);
  assert.deepEqual(calls(), {});
});

test("50 checks told within 15 seconds are read at most once a second", async () => {
  const { calls, console } = await open();
  await vi.advanceTimersByTimeAsync(5000);
  console.calls.length = 0;
  await burst(console, checksFinished.id, 50, 300);
  await vi.advanceTimersByTimeAsync(60_000);
  assert.equal(calls()["connect::accounts::list"], 16);
  assert.equal(total(calls()), 16 * 6);
});

const CHECKS = {
  "an account": {
    asks: checkAccount.id,
    list: "connect::accounts::list",
    press: ({ registry }: Page) => {
      const read = registry.get(snapshot);
      assert.ok(AsyncResult.isSuccess(read));
      const suite = suitesOf(
        read.value.services,
        read.value.accounts,
        read.value.clients
      ).find(({ id }) => id === "service-1");
      assert.ok(suite);
      const check = checkNow({ account: "main", service: suite.id });
      registry.mount(check);
      registry.set(check, { suite, who: "Main" });
    },
    shows: ({ registry }: Page) =>
      JSON.stringify(registry.get(snapshot)).includes(CHECKED),
    tells: checkAccount.id,
  },
  "an account its own worker signed in": {
    asks: stepsCheck.id,
    list: stepsList.id,
    press: ({ registry }: Page) => {
      const check = checkStepAccount({ account: "main", service: chat.id });
      registry.mount(check);
      registry.set(check, null);
    },
    shows: ({ registry }: Page) =>
      JSON.stringify(registry.get(stepRows)).includes(CHECKED),
    tells: checksFinished.id,
  },
} as const;

for (const [kind, { asks, list, press, shows, tells }] of Object.entries(
  CHECKS
)) {
  test(`Check now on ${kind} shows its answer at once, though a change waits and nothing is told`, async () => {
    const page = await open();
    // One change was read this second, so the next one waits.
    await page.console.fire(tells, {});
    await vi.advanceTimersByTimeAsync(0);
    await page.console.fire(tells, {});
    page.console.calls.length = 0;
    assert.equal(shows(page), false);
    press(page);
    await vi.advanceTimersByTimeAsync(0);
    // No time has passed.
    assert.equal(shows(page), true);
    assert.equal(page.calls()[asks], 1);
    assert.equal(page.calls()[list], 1);
    // The change that waited is read when its second is over, and that is all.
    await page.console.fire(tells, {});
    await vi.advanceTimersByTimeAsync(600_000);
    assert.equal(page.calls()[list], 2);
  });
}

test.each([
  [{}, /works\.$/u],
  [{ check_pending: true }, /couldn't be checked just now\.$/u],
  [{ last_error: "It broke." }, /couldn't be checked just now\.$/u],
] as const)(
  "a check an older connect answers with no proof but %j says %s",
  async (more, said) => {
    const { accounts, registry } = await open();
    const read = registry.get(snapshot);
    assert.ok(AsyncResult.isSuccess(read));
    const suite = suitesOf(
      read.value.services,
      read.value.accounts,
      read.value.clients
    ).find(({ id }) => id === "service-1");
    const [current] = accounts;
    assert.ok(suite && current);
    const { proof: _proof, proved_at: _proved, ...old } = current;
    accounts[0] = { ...old, ...more };
    const check = checkNow({ account: "main", service: suite.id });
    registry.mount(check);
    registry.mount(announcement);
    registry.set(check, { suite, who: "Main" });
    await vi.advanceTimersByTimeAsync(0);
    assert.match(readAs(registry.get(announcement)?.text ?? "", false), said);
  }
);

test.each([
  ["key", "Service 1: Main needs a new key."],
  ["sign_in", "Service 1: Main needs you to sign in again."],
] as const)(
  "a check that finds a %s over says what the person gives: %s",
  async (takes, said) => {
    const { accounts, registry } = await open();
    const read = registry.get(snapshot);
    assert.ok(AsyncResult.isSuccess(read));
    const found = suitesOf(
      read.value.services,
      read.value.accounts,
      read.value.clients
    ).find(({ id }) => id === "service-1");
    const [current] = accounts;
    assert.ok(found && current);
    accounts[0] = { ...current, status: "needs_sign_in" };
    const suite = { ...found, takes };
    const check = checkNow({ account: "main", service: suite.id });
    registry.mount(check);
    registry.mount(announcement);
    registry.set(check, { suite, who: "Main" });
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(registry.get(announcement)?.text, said);
  }
);
