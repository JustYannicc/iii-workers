// @vitest-environment happy-dom
// "Needs you" in its place on the page: who it lists of every kind of account, that Sign in again
// starts what that account's own row starts, and where it takes the person.
import assert from "node:assert/strict";

import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import type { McpAccountRow } from "../../ui/src/mcp-accounts.ts";
import type { StepRow } from "../../ui/src/steps.ts";
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import {
  answers,
  chat,
  keyAccount,
  service,
  withReadiness,
} from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";

const ENDS = {
  at: "2099-12-25T12:00:00.000Z",
  latest: false,
  soon: true,
} as const;

/** An account the person named home: signed out, unless `over` says otherwise. */
const home = (id: string, over: Partial<Account> = {}): Account => {
  const {
    identity_unknown: _unknown,
    key_unchecked: _unchecked,
    ...account
  } = keyAccount(id, "home");
  return {
    ...account,
    identity: { id: "u1", name: "ada@example.com" },
    named: true,
    proof: "proved",
    status: "needs_sign_in",
    ...over,
  };
};

const endsSoon = { ends: ENDS, status: "connected" } as const;

const phone = (status: "connected" | "needs_sign_in"): StepRow => ({
  ...chat,
  accounts: [
    { account: "main", name: "+1 202 555 0100", status, title: "home" },
  ],
});

const cloud = (state: McpAccountRow["state"]): McpAccountRow => ({
  by: "connect",
  label: "home",
  server: "cloud-home",
  state,
});

interface World {
  accounts?: readonly Account[];
  /** Whether a consent page can open in iii's browser. */
  readonly here?: boolean;
  readonly mcp?: readonly McpAccountRow[];
  readonly services?: readonly ServiceEntry[];
  readonly steps?: readonly StepRow[];
  /** The account list answers only once this has. */
  accountsAfter?: Promise<unknown>;
  /** The step list answers only once this has. */
  readonly stepsAfter?: Promise<unknown>;
  /** The MCP server refuses to start a sign-in. */
  readonly refused?: true;
  /** The MCP server starts a sign-in only once this has. */
  readonly startsAfter?: Promise<unknown>;
}

/** What starts a sign-in, whichever way: none of them is answered but an MCP server's. */
const STARTS = new Set([
  "connect::accounts::code-sign-in",
  "connect::accounts::sign-in",
  "connect::accounts::sign-in-here",
  "connect::accounts::sign-in-tab",
  "connect::accounts::web-sign-in",
  "connect::mcp-accounts::sign-in-again",
  "connect::steps::step",
]);

const mounted = async (world: World) => {
  const reply = answers([]);
  const client = fakeConsole(
    withReadiness(async (id, payload) => {
      if (id === "connect::mcp-accounts::sign-in-again") {
        await world.startsAfter;
        if (world.refused === true) {
          throw typedFailure(id, {
            _tag: "McpAccountRefused",
            code: "changed",
          });
        }
        return {
          attempt: "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11",
          authorize_url: "https://mcp.example.com/authorize",
        };
      }
      if (STARTS.has(id) || id === "connect::accounts::attempt") {
        return await Promise.withResolvers<never>().promise;
      }
      switch (id) {
        case "connect::services::list": {
          return { services: world.services ?? [] };
        }
        case "connect::accounts::list": {
          await world.accountsAfter;
          return { accounts: world.accounts ?? [] };
        }
        case "connect::steps::list": {
          await world.stepsAfter;
          return { services: world.steps ?? [] };
        }
        case "connect::accounts::can-sign-in-here": {
          return world.here === true
            ? { ready: true }
            : { ready: false, reason: "Not here.", why: "not_oauth" };
        }
        case "connect::mcp-accounts::list": {
          return {
            services:
              world.mcp === undefined
                ? []
                : [
                    {
                      accounts: world.mcp,
                      guard: "ready",
                      guard_glob: "mcp::cloud-*::*",
                      mcp_client: "ready",
                      service: "cloud",
                    },
                  ],
          };
        }
        default: {
          return reply(id, payload);
        }
      }
    })
  );
  const page = await mountConnections(client, { panels: true });
  const { container } = page;
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.match(container.textContent, /\d+ of \d+ connected/u);
  });
  const block = () =>
    [...container.querySelectorAll("h2")]
      .find((title) => title.textContent === "Needs you")
      ?.closest('[data-slot="card"]');
  const lines = () =>
    [...(block()?.querySelectorAll("li p") ?? [])].map(
      (line) => line.textContent
    );
  const listed = async (count: number) => {
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      assert.equal(lines().length, count);
    });
  };
  const inBlock = (words: string) => {
    const found = [...(block()?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === words
    );
    assert.ok(found, words);
    return found;
  };
  /** Presses as a person does, the focus on what they press; answers the tabs open right then. */
  const press = async (target: HTMLElement) => {
    let tabs = 0;
    await act(async () => {
      target.focus();
      target.click();
      tabs = page.tabs.length;
      await Promise.resolve();
    });
    return tabs;
  };
  const begun = () =>
    client.calls.filter(({ functionId }) => STARTS.has(functionId));
  const tab = () =>
    container.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  return { ...page, begun, block, client, inBlock, lines, listed, press, tab };
};
type Page = Awaited<ReturnType<typeof mounted>>;

const web = (id: string, name: string) => ({
  ...service(id, name, "web"),
  accounts: ["home"],
});

const music = [service("music", "Music", "sign_in")];
const search = [service("search", "Search", "key")];
const site = [web("network", "Network")];
const cloudService = [service("cloud", "Cloud", "mcp_client")];

/** One of the account's menu, for a sign-in its row offers only there. */
const inMenu = (item: string) => async (page: Page) => {
  const more = [
    ...page.container.querySelectorAll<HTMLElement>("button[aria-label]"),
  ].find((each) =>
    (each.getAttribute("aria-label") ?? "").startsWith("More for home")
  );
  assert.ok(more);
  await page.press(more);
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((each) => each.textContent === item);
  assert.ok(found, item);
  return found;
};
const onRow = (label: string) => async (page: Page) =>
  await Promise.resolve(page.button(label));

const KINDS: readonly {
  readonly kind: string;
  readonly line: string;
  /** The form it opens over its row, in place of a sign-in. */
  readonly form?: string;
  readonly own: (page: Page) => Promise<HTMLElement>;
  readonly tabs?: number;
  readonly world: World;
}[] = [
  {
    kind: "a consent page in a new tab",
    line: "Music (home) needs you to sign in again.",
    own: onRow("Reconnect for home at Music"),
    tabs: 1,
    world: { accounts: [home("music")], services: music },
  },
  {
    kind: "a consent page in iii's browser",
    line: "Music (home) needs you to sign in again.",
    own: onRow("Reconnect for home at Music"),
    world: { accounts: [home("music")], here: true, services: music },
  },
  {
    kind: "a sign-in by code",
    line: "Music (home) needs you to sign in again.",
    own: onRow("Reconnect for home at Music"),
    world: {
      accounts: [home("music")],
      services: [
        { ...service("music", "Music", "sign_in"), sign_in_by_code: true },
      ],
    },
  },
  {
    kind: "a consent page that ends soon",
    line: "Music (home) ends on 25 December 2099.",
    own: inMenu("Reconnect"),
    tabs: 1,
    world: { accounts: [home("music", endsSoon)], services: music },
  },
  {
    form: "Reconnect home at Search",
    kind: "a key",
    line: "Search (home) needs a new key.",
    own: onRow("Reconnect home at Search"),
    world: { accounts: [home("search")], services: search },
  },
  {
    form: "Replace the Search key for home",
    kind: "a key that ends soon",
    line: "Search (home) ends on 25 December 2099.",
    own: inMenu("Replace key…"),
    world: { accounts: [home("search", endsSoon)], services: search },
  },
  {
    kind: "a website",
    line: "Network (home) needs you to sign in again.",
    own: onRow("Sign in again for home at Network"),
    world: { accounts: [home("network")], services: site },
  },
  {
    kind: "a website that ends soon",
    line: "Network (home) ends on 25 December 2099.",
    own: inMenu("Reconnect"),
    world: { accounts: [home("network", endsSoon)], services: site },
  },
  {
    kind: "a sign-in its worker takes the person through",
    line: "WhatsApp (home) needs you to sign in again.",
    own: onRow("Sign home in again"),
    world: { steps: [phone("needs_sign_in")] },
  },
  {
    kind: "an MCP server",
    line: "Cloud (home) needs you to sign in again.",
    own: onRow("Sign in again to home at Cloud"),
    tabs: 1,
    world: { mcp: [cloud("sign_in_again")], services: cloudService },
  },
];

const form = () => document.querySelector('[role="dialog"]')?.textContent;

test.each(KINDS)(
  "Sign in again starts what the account's own row starts: $kind",
  async ({ form: opens, line, own, tabs = 0, world }) => {
    const row = await mounted(world);
    await row.listed(1);
    assert.deepEqual(row.lines(), [line]);
    assert.equal(await row.press(await own(row)), tabs);
    const sheet = form();
    const { begun } = row;
    const [calls, opened] = [begun(), row.opened];
    row.unmount();

    const list = await mounted(world);
    await list.listed(1);
    assert.equal(await list.press(list.inBlock("Sign in again")), tabs);
    assert.deepEqual(list.begun(), calls);
    assert.deepEqual(list.opened, opened);
    if (opens === undefined) {
      assert.equal(calls.length, 1);
      // Its sign-in is open: the line is gone, and the row has the focus.
      await list.listed(0);
      await vi.waitFor(() => {
        assert.equal(document.activeElement?.tagName, "LI");
      });
      const name = line.slice(0, line.indexOf(" ("));
      assert.equal(
        document.activeElement?.textContent.slice(0, name.length),
        name
      );
      return;
    }
    assert.equal(calls.length, 0);
    assert.match(sheet ?? "", new RegExp(`^${opens}`, "u"));
    assert.equal(form(), sheet);
    assert.deepEqual(list.lines(), [line]);
  }
);

const names = ["a", "b", "c", "d", "e", "f"];
const six = {
  accounts: names.map((name) => home(name, endsSoon)),
  services: names.map((name) =>
    service(name, `Music ${name.toUpperCase()}`, "sign_in")
  ),
};

const choose = async (page: Page, label: string) => {
  const found = [
    ...page.container.querySelectorAll<HTMLElement>('[role="tab"]'),
  ].find((each) => each.textContent.startsWith(label));
  assert.ok(found);
  await page.press(found);
};

test("the name goes to the account's row, from another tab and with a search typed", async () => {
  const page = await mounted(six);
  await page.listed(5);
  await choose(page, "Available");
  const { find, search: field } = searchList(page.container);
  find("nothing like it");
  await page.press(page.inBlock("Music C (home)"));
  assert.equal(page.tab(), "All");
  assert.equal(field.value, "");
  assert.equal(document.activeElement?.tagName, "LI");
  assert.match(document.activeElement?.textContent ?? "", /^Music C/u);
  // Pressed again from elsewhere, it goes there again, once a double press is over.
  await vi.waitFor(async () => {
    await page.press(page.inBlock("Music B (home)"));
    assert.match(document.activeElement?.textContent ?? "", /^Music B/u);
  });
});

test.each([
  {
    kind: "a sign-in its worker takes the person through",
    world: {
      accounts: [home("music", endsSoon)],
      services: music,
      steps: [phone("needs_sign_in")],
    },
  },
  {
    kind: "a website",
    world: {
      accounts: [home("network"), home("music", endsSoon)],
      services: [...site, ...music],
    },
  },
])(
  "the second click of a double press starts nothing, wherever it lands: $kind",
  async ({ world }) => {
    const page = await mounted(world);
    await page.listed(2);
    await page.press(page.inBlock("Sign in again"));
    await page.listed(1);
    const [start] = page.begun();
    assert.ok(start);
    // The next account's line is where the first was, and any row may be under the pointer.
    await page.press(page.inBlock("Sign in again"));
    const elsewhere = page.button("More for home at Music");
    let landed = 0;
    elsewhere.addEventListener("click", () => {
      landed += 1;
    });
    await page.press(elsewhere);
    assert.equal(landed, 0);
    assert.deepEqual(page.begun(), [start]);
    assert.equal(page.tabs.length, 0);
    // A press of its own counts again.
    await vi.waitFor(async () => {
      await page.press(page.inBlock("Sign in again"));
      assert.equal(page.begun().length, 2);
    });
  }
);

test("a line that goes long after its press takes no click with it", async () => {
  const answer = Promise.withResolvers<undefined>();
  const page = await mounted({
    accounts: [home("music", endsSoon)],
    mcp: [cloud("sign_in_again")],
    services: [...cloudService, ...music],
    startsAfter: answer.promise,
  });
  await page.listed(2);
  const elsewhere = page.button("More for home at Music");
  let landed = 0;
  elsewhere.addEventListener("click", () => {
    landed += 1;
  });
  await page.press(page.inBlock("Sign in again"));
  await page.press(elsewhere);
  assert.equal(landed, 0);
  // The moment of the press is over, and the server has still not answered.
  await vi.waitFor(async () => {
    await page.press(elsewhere);
    assert.equal(landed, 1);
  });
  await act(async () => {
    answer.resolve(undefined);
    await answer.promise;
  });
  await page.listed(1);
  await page.press(elsewhere);
  assert.equal(landed, 2);
});

test("five lines are shown, and the rest are under Needs attention", async () => {
  const page = await mounted(six);
  await page.listed(5);
  searchList(page.container).find("Music A");
  await page.press(page.inBlock("1 more"));
  assert.equal(page.tab(), "Needs attention6");
  assert.equal(searchList(page.container).list()?.children.length, 6);
  // The focus goes along, which says the tab out loud.
  assert.equal(document.activeElement?.getAttribute("role"), "tab");
  assert.equal(document.activeElement?.textContent, "Needs attention6");
});

test("Needs attention first puts an account that ends soon first too", async () => {
  localStorage.setItem("connect.services-sort", "attention");
  onTestFinished(() => {
    localStorage.clear();
  });
  const page = await mounted({
    accounts: [
      home("music", { status: "connected" }),
      home("search", { status: "connected" }),
      home("network", endsSoon),
    ],
    services: [...music, ...search, ...site],
  });
  await page.listed(1);
  assert.match(
    searchList(page.container).list()?.children[0]?.textContent ?? "",
    /^Network/u
  );
});

test("nothing is drawn while all is well, nor for what signing in cannot help", async () => {
  const page = await mounted({
    accounts: [
      home("music", { ends: { ...ENDS, soon: false }, status: "connected" }),
      home("search", { status: "connected" }),
      home("network", { site_blocked: true }),
      home("later"),
    ],
    mcp: [
      cloud("connected"),
      { ...cloud("sign_in_again"), by: "hand", label: "b", server: "cloud-b" },
      { ...cloud("remove_and_add"), label: "c", server: "cloud-c" },
    ],
    services: [
      ...music,
      ...search,
      ...site,
      ...cloudService,
      {
        ...service("later", "Later", "sign_in"),
        connecting: { not_yet: "This sign-in isn't ready yet." },
      },
    ],
    steps: [phone("connected")],
  });
  await vi.waitFor(() => {
    assert.match(page.container.textContent, /WhatsApp/u);
  });
  assert.deepEqual(page.lines(), []);
  assert.doesNotMatch(page.container.textContent, /Needs you/u);
});

test("an account whose sign-in is open is left out, and its neighbour is not", async () => {
  const page = await mounted({
    accounts: [
      home("network", { signing_in: { tab: "tab-1" } }),
      home("network", { account: "work", default: false }),
    ],
    services: site,
  });
  await page.listed(1);
  assert.deepEqual(page.lines(), [
    "Network (work) needs you to sign in again.",
  ]);
});

test("an account behind another way to connect is listed, and is in sight where that leads", async () => {
  const page = await mounted({
    accounts: [home("network-feed")],
    services: [
      ...site,
      {
        ...service("network-feed", "Network feed", "key"),
        connecting: { part_of: "network" },
      },
    ],
  });
  await page.listed(1);
  await page.press(page.inBlock("Network feed (home)"));
  const row = document.activeElement;
  assert.match(row?.textContent ?? "", /^Network/u);
  const ways = page.button("Other ways to connect Network");
  assert.equal(ways.getAttribute("aria-expanded"), "true");
  assert.equal(row?.contains(page.button("Rename home at Network feed")), true);
  // It can be closed again, and stays closed.
  await vi.waitFor(async () => {
    await page.press(ways);
    assert.equal(ways.getAttribute("aria-expanded"), "false");
  });
});

test("the list waits for every account, then shows once, and asks for nothing the page did not", async () => {
  const steps = Promise.withResolvers<null>();
  const page = await mounted({
    accounts: [home("music")],
    services: music,
    steps: [phone("needs_sign_in")],
    stepsAfter: steps.promise,
  });
  assert.deepEqual(page.lines(), []);
  await act(async () => {
    steps.resolve(null);
    await steps.promise;
  });
  await page.listed(2);
  for (const id of [
    "connect::accounts::list",
    "connect::mcp-accounts::list",
    "connect::services::list",
    "connect::steps::list",
  ]) {
    assert.equal(
      page.calls.filter(({ functionId }) => functionId === id).length,
      1,
      id
    );
  }
});

test("the row takes the focus after a press only if the person has not gone elsewhere", async () => {
  const page = await mounted({
    accounts: [home("network")],
    mcp: [cloud("sign_in_again")],
    services: [...cloudService, ...site],
  });
  await page.listed(2);
  const { find, search: field } = searchList(page.container);
  const button = page.block()?.querySelector("button[aria-label]");
  assert.ok(button instanceof HTMLButtonElement);
  assert.match(button.getAttribute("aria-label") ?? "", /Cloud/u);
  // An MCP server's sign-in is open only once it has an address: a moment to go on typing in.
  act(() => {
    button.focus();
    button.click();
    field.focus();
  });
  find("net");
  await page.listed(1);
  assert.ok(document.activeElement === field);
  assert.equal(field.value, "net");
});

test("a new key for an account with an address of its own starts at that address", async () => {
  const page = await mounted({
    accounts: [home("search", { site: "search.example.org" })],
    services: [
      {
        ...service("search", "Search", "key"),
        site: "Its address",
      },
    ],
  });
  await page.listed(1);
  await page.press(page.inBlock("Sign in again"));
  assert.ok(form() !== undefined);
  const given = [...document.querySelectorAll("input")].map(
    ({ value }) => value
  );
  assert.ok(given.includes("search.example.org"), given.join(", "));
});

test("closing a key's form leaves the person on the account's row", async () => {
  const page = await mounted({
    accounts: [home("search")],
    services: search,
  });
  await page.listed(1);
  await page.press(page.inBlock("Sign in again"));
  assert.match(form() ?? "", /^Reconnect home at Search/u);
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
    );
    await Promise.resolve();
  });
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.equal(form(), undefined);
    // The first control of the row that held the focus when the form opened.
    assert.equal(
      document.activeElement?.getAttribute("aria-label"),
      "Rename home at Search"
    );
  });
});

test("why an MCP server's sign-in did not start is said on its row, where the person is taken", async () => {
  const page = await mounted({
    mcp: [cloud("sign_in_again")],
    refused: true,
    services: cloudService,
  });
  await page.listed(1);
  await page.press(page.inBlock("Sign in again"));
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.equal(document.activeElement?.tagName, "LI");
  });
  assert.match(
    document.activeElement?.querySelector('[role="alert"]')?.textContent ?? "",
    /changed outside this page/u
  );
  assert.equal(page.tabs[0]?.closed, true);
  assert.equal(page.lines().length, 1);
});

test("where the row offers no sign-in now, the press shows the row, which says why", async () => {
  const page = await mounted({
    steps: [{ ...phone("needs_sign_in"), reach: "not_running" }],
  });
  await page.listed(1);
  await page.press(page.inBlock("Sign in again"));
  assert.deepEqual(page.begun(), []);
  assert.match(
    document.activeElement?.textContent ?? "",
    /WhatsApp isn't running on this machine right now/u
  );
});

test.each([
  { before: "nothing else", another: false },
  { before: "another change just before", another: true },
])(
  "a line does not come back for a moment once its sign-in worked, after $before",
  async ({ another }) => {
    const world: World = { accounts: [home("music")], services: music };
    const page = await mounted(world);
    await page.listed(1);
    await page.press(page.inBlock("Sign in again"));
    await page.listed(0);
    const seen: number[] = [];
    const watch = new MutationObserver(() => {
      seen.push(page.lines().length);
    });
    watch.observe(page.container, { childList: true, subtree: true });
    onTestFinished(() => {
      watch.disconnect();
    });
    const read = Promise.withResolvers<null>();
    if (another) {
      // The page reads at once for this one, so what comes next waits until the second is over.
      await act(async () => {
        await page.client.fire("connect::accounts::check-all", {});
      });
    }
    world.accounts = [home("music", { status: "connected" })];
    world.accountsAfter = read.promise;
    await act(async () => {
      await page.client.fire("connect::accounts::on-changed", {
        account: "home",
        at: "2026-12-23T12:00:00.000Z",
        message: "Music: home is connected.",
        service: "music",
        status: "connected",
      });
    });
    await vi.waitFor(() => {
      assert.doesNotMatch(page.container.textContent, /Stop waiting/u);
    });
    assert.equal(page.lines().length, 0);
    await act(async () => {
      read.resolve(null);
      await read.promise;
    });
    await vi.waitFor(
      () => {
        assert.match(page.container.textContent, /2 of 2 connected\./u);
      },
      { timeout: 5000 }
    );
    assert.deepEqual(
      seen.filter((count) => count > 0),
      []
    );
  }
);

test("a line comes back when its sign-in ended without working", async () => {
  const page = await mounted({ accounts: [home("music")], services: music });
  await page.listed(1);
  await page.press(page.inBlock("Sign in again"));
  await page.listed(0);
  // The moment a second click is blocked for has to be over first.
  const stop = page.button("Stop waiting for the Music sign-in");
  await vi.waitFor(async () => {
    await page.press(stop);
    assert.doesNotMatch(page.container.textContent, /Stop waiting/u);
  });
  await vi.waitFor(
    () => {
      assert.equal(page.lines().length, 1);
    },
    { timeout: 5000 }
  );
});
