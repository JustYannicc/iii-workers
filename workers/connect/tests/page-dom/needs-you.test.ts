// @vitest-environment happy-dom
// "Needs you" in its place on the page: who it lists of every kind of account, that Sign in again
// starts what that account's own row starts, and where it takes the person.
import assert from "node:assert/strict";

import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import type { McpAccountRow } from "../../ui/src/mcp-accounts.ts";
import type { StepRow } from "../../ui/src/steps.ts";
import type {
  Account,
  ClientEntry,
  ServiceEntry,
} from "../../ui/src/suites.ts";
import {
  answers,
  chat,
  keyAccount,
  service,
  withReadiness,
} from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import { dialogNow, pressInDialog } from "./one-dialog.ts";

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
  /** The OAuth apps saved here. */
  readonly clients?: readonly ClientEntry[];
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
        case "connect::clients::list": {
          return { clients: world.clients ?? [] };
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

const KINDS: readonly {
  readonly kind: string;
  readonly line: string;
  /** The dialog asks something first: nothing starts yet. */
  readonly asks?: true;
  readonly tabs?: number;
  readonly world: World;
}[] = [
  {
    asks: true,
    kind: "a consent page in a new tab",
    line: "Music (home) needs you to sign in again.",
    world: { accounts: [home("music")], services: music },
  },
  {
    asks: true,
    kind: "a consent page in iii's browser",
    line: "Music (home) needs you to sign in again.",
    world: { accounts: [home("music")], here: true, services: music },
  },
  {
    kind: "a sign-in by code",
    line: "Music (home) needs you to sign in again.",
    world: {
      accounts: [home("music")],
      services: [
        { ...service("music", "Music", "sign_in"), sign_in_by_code: true },
      ],
    },
  },
  {
    asks: true,
    kind: "a consent page that ends soon",
    line: "Music (home) ends on 25 December 2099.",
    world: { accounts: [home("music", endsSoon)], services: music },
  },
  {
    asks: true,
    kind: "a key",
    line: "Search (home) needs a new key.",
    world: { accounts: [home("search")], services: search },
  },
  {
    asks: true,
    kind: "a key that ends soon",
    line: "Search (home) ends on 25 December 2099.",
    world: { accounts: [home("search", endsSoon)], services: search },
  },
  {
    kind: "a website",
    line: "Network (home) needs you to sign in again.",
    world: { accounts: [home("network")], services: site },
  },
  {
    kind: "a website that ends soon",
    line: "Network (home) ends on 25 December 2099.",
    world: { accounts: [home("network", endsSoon)], services: site },
  },
  {
    kind: "a sign-in its worker takes the person through",
    line: "WhatsApp (home) needs you to sign in again.",
    world: { steps: [phone("needs_sign_in")] },
  },
  {
    asks: true,
    kind: "an MCP server",
    line: "Cloud (home) needs you to sign in again.",
    world: { mcp: [cloud("sign_in_again")], services: cloudService },
  },
];

const form = () => document.querySelector('[role="dialog"]')?.textContent;

test.each(KINDS)(
  "Sign in again does what the account's own button does: $kind",
  async ({ asks = false, line, tabs = 0, world }) => {
    const row = await mounted(world);
    await row.listed(1);
    assert.deepEqual(row.lines(), [line]);
    assert.equal(await row.press(row.button("Sign in again: home")), tabs);
    const dialog = form();
    const [calls, opened] = [row.begun(), row.opened];
    row.unmount();

    const list = await mounted(world);
    await list.listed(1);
    assert.equal(await list.press(list.inBlock("Sign in again")), tabs);
    assert.deepEqual(list.begun(), calls);
    assert.deepEqual(list.opened, opened);
    assert.equal(form(), dialog);
    assert.equal(calls.length, asks ? 0 : 1);
    if (asks) {
      // The one dialog, which names the account.
      assert.match(dialog ?? "", /^home/u);
      assert.deepEqual(list.lines(), [line]);
      return;
    }
    // Its sign-in is open: the line is gone.
    await list.listed(0);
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
    const elsewhere = page.button("More for home");
    let landed = 0;
    elsewhere.addEventListener("click", () => {
      landed += 1;
    });
    await page.press(elsewhere);
    assert.equal(landed, 0);
    assert.deepEqual(page.begun(), [start]);
    // No dialog of the next account's opened: only the first's own, where it has one.
    assert.doesNotMatch(document.body.textContent, /OAuth app/u);
    assert.equal(page.tabs.length, 0);
    // A press of its own counts again, once the first's dialog is closed.
    await vi.waitFor(async () => {
      if (dialogNow() !== undefined) {
        await pressInDialog("Cancel");
      }
      assert.equal(dialogNow() === undefined, true);
    });
    await vi.waitFor(async () => {
      await page.press(page.inBlock("Sign in again"));
      assert.match(document.body.textContent, /OAuth app/u);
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
  const elsewhere = page.button("More for home");
  let landed = 0;
  elsewhere.addEventListener("click", () => {
    landed += 1;
  });
  await page.press(page.inBlock("Sign in again"));
  await page.press(elsewhere);
  assert.equal(landed, 0);
  await vi.waitFor(async () => {
    await pressInDialog("Sign in");
    assert.equal(page.begun().length, 1);
  });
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
      home("network", {
        account: "work",
        proof: "unpaid",
        site_blocked: true,
        status: "connected",
      }),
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

/** The OAuth app a suite's account signed in with, whose client secret is gone. */
const appOf = (suite: string): ClientEntry => ({
  accounts_bound: ["home"],
  client_id: "example",
  client_ref: "example",
  default: true,
  name: "Work",
  redirect_uri: "https://engine.example.com/connect/callback",
  secret_set: false,
  services: [suite],
  state: "set",
  suite,
});
const lostSecret = {
  status: "connected",
  trouble: "app_secret_missing",
} as const;

test.each([
  {
    line: "Music (home) needs its app's client secret again.",
    proof: "refused",
  },
  {
    line: "Music (home) works for now, but needs its app's client secret again.",
    proof: "proved",
  },
] as const)(
  "an account whose app lost its secret, $proof, leads to the form that takes it",
  async ({ line, proof }) => {
    const world: World = {
      accounts: [home("music", { ...lostSecret, proof })],
      clients: [appOf("music")],
      services: music,
    };
    const row = await mounted(world);
    await row.listed(1);
    assert.deepEqual(row.lines(), [line]);
    await row.press(row.button("Give the secret: home"));
    const dialog = form();
    row.unmount();

    const list = await mounted(world);
    await list.listed(1);
    await list.press(list.inBlock("Give the secret"));
    assert.match(dialog ?? "", /^Edit Work/u);
    assert.equal(form(), dialog);
    assert.deepEqual(list.begun(), []);
  }
);

const declared = {
  kind: "key",
  owner: "running",
  readers: "owner",
} as const;

test.each<{
  readonly kind: string;
  readonly over?: Partial<Account>;
  readonly entry?: Partial<ServiceEntry>;
}>([
  {
    kind: "nothing it has on is listed any more",
    over: { services: ["music-of-before"] },
  },
  {
    entry: {
      declared: { ...declared, copy_account: "team", kept_unreadable: true },
    },
    kind: "a key that can't be read is kept where another account's copy goes",
  },
])(
  "Give the secret opens the app's form also where no sign-in is offered: $kind",
  async ({ entry, over }) => {
    const page = await mounted({
      accounts: [home("music", { ...lostSecret, proof: "refused", ...over })],
      clients: [appOf("music")],
      services: [{ ...service("music", "Music", "sign_in"), ...entry }],
    });
    await page.listed(1);
    await page.press(page.inBlock("Give the secret"));
    assert.match(form() ?? "no dialog", /^Edit Work/u);
    assert.deepEqual(page.begun(), []);
  }
);

test("a line's button asks about a sign-in that was not confirmed also where no other is offered", async () => {
  const page = await mounted({
    accounts: [home("network", { not_confirmed: true })],
    services: [
      {
        ...web("network", "Network"),
        declared: { ...declared, copy_account: "team", kept_unreadable: true },
      },
    ],
  });
  await page.listed(1);
  assert.deepEqual(page.lines(), [
    "Network (home) needs you to sign in again.",
  ]);
  await page.press(page.inBlock("Sign in again"));
  assert.deepEqual(
    page.client.calls.flatMap(({ functionId }) =>
      functionId === "connect::accounts::web-check" ? [functionId] : []
    ),
    ["connect::accounts::web-check"]
  );
  assert.deepEqual(page.begun(), []);
});

const later = (id: string, name: string) => ({
  ...service(id, name, "sign_in"),
  connecting: { not_yet: "It takes no new sign-ins now." },
});

test.each<{
  readonly kind: string;
  readonly line: string;
  readonly over: Partial<Account>;
  readonly services: readonly ServiceEntry[];
}>([
  {
    kind: "its service, while it works",
    line: "Music (home) works for now, but needs its app's client secret again.",
    over: { proof: "proved" },
    services: [later("music", "Music")],
  },
  {
    kind: "its service, once it stopped",
    line: "Music (home) needs its app's client secret again.",
    over: { proof: "refused" },
    services: [later("music", "Music")],
  },
  {
    kind: "the only one it has on of several",
    line: "Music (home) needs its app's client secret again.",
    over: { proof: "refused", services: ["lyrics"] },
    services: [
      ...music,
      { ...later("lyrics", "Lyrics"), suite: "music", suite_name: "Music" },
    ],
  },
])(
  "an account's secret is asked for also where no new sign-in is taken by $kind",
  async ({ line, over, services }) => {
    const page = await mounted({
      accounts: [home("music", { ...lostSecret, ...over })],
      clients: [{ ...appOf("music"), services: services.map(({ id }) => id) }],
      services,
    });
    await page.listed(1);
    assert.deepEqual(page.lines(), [line]);
    await page.press(page.inBlock("Give the secret"));
    assert.match(form() ?? "no dialog", /^Edit Work/u);
    assert.deepEqual(page.begun(), []);
  }
);

test("one that needs a sign-in as well is left out there: the secret alone doesn't bring it back", async () => {
  const page = await mounted({
    accounts: [
      home("music", { trouble: "app_secret_missing" }),
      home("search"),
    ],
    clients: [appOf("music")],
    services: [later("music", "Music"), ...search],
  });
  await page.listed(1);
  assert.deepEqual(page.lines(), ["Search (home) needs a new key."]);
});

test("Give the secret opens the app's form where the row's own button asks for something else first", async () => {
  const page = await mounted({
    accounts: [
      home("music", {
        ...lostSecret,
        inputs_asked: [{ input: "music:password" }],
        proof: "proved",
      }),
    ],
    clients: [appOf("music")],
    services: [
      {
        ...service("music", "Music", "sign_in"),
        inputs: [
          {
            kind: "text",
            label: "Password",
            name: "password",
            purpose: "Only for shared lists.",
          },
        ],
      },
    ],
  });
  await page.listed(1);
  // Its row is an error now, so it is not said to work.
  assert.deepEqual(page.lines(), [
    "Music (home) needs its app's client secret again.",
  ]);
  page.button("Give it: home");
  await page.press(page.inBlock("Give the secret"));
  assert.match(form() ?? "no dialog", /^Edit Work/u);
  // Once the moment a second click is blocked for is over.
  await vi.waitFor(async () => {
    if (dialogNow() !== undefined) {
      await pressInDialog("Cancel");
    }
    assert.equal(form(), undefined);
  });
});

test.each(["proved", "refused"] as const)(
  "a default still to be put in use is asked its app's secret, which writing its copy needs: %s",
  async (proof) => {
    const page = await mounted({
      accounts: [
        home("music", {
          ...lostSecret,
          default: true,
          delivery_pending: true,
          proof,
        }),
      ],
      clients: [appOf("music")],
      services: [
        {
          ...service("music", "Music", "sign_in"),
          declared: {
            kind: "key",
            one_copy: true,
            owner: "running",
            readers: "owner",
          },
        },
      ],
    });
    await page.listed(1);
    assert.match(
      page.lines()[0] ?? "",
      /^Music \(home\) needs its app's client secret again\./u
    );
    await page.press(page.inBlock("Give the secret"));
    assert.match(form() ?? "no dialog", /^Edit Work/u);
  }
);

/** The app's secret in the dialog: its last text field, and the only one that starts empty. */
const secretField = () =>
  [
    ...document.querySelectorAll<HTMLInputElement>('[role="dialog"] input'),
  ].find(({ type, value }) => type !== "checkbox" && value === "");

test("the app's form keeps its app and what is typed when another app comes, and stays closed once its own is gone", async () => {
  const asksFirst: ServiceEntry = {
    ...service("music", "Music", "sign_in"),
    inputs: [
      {
        kind: "text",
        label: "Password",
        name: "password",
        purpose: "Only for shared lists.",
      },
    ],
  };
  const own = { ...appOf("music"), accounts_bound: [] };
  const other = { ...own, client_ref: "other", default: false, name: "Other" };
  const world: World & {
    clients: readonly ClientEntry[];
    services: readonly ServiceEntry[];
  } = {
    accounts: [
      home("music", {
        ...lostSecret,
        inputs_asked: [{ input: "music:password" }],
        proof: "proved",
      }),
    ],
    clients: [own],
    services: [asksFirst],
  };
  const page = await mounted(world);
  await page.listed(1);
  await page.press(page.inBlock("Give the secret"));
  const field = secretField();
  assert.ok(field);
  field.value = "typed so far";
  /** The lists are read again, and on the page: the service has another name in each. */
  const reread = async (name: string, clients: readonly ClientEntry[]) => {
    world.clients = clients;
    world.services = [{ ...asksFirst, name, suite_name: name }];
    await act(async () => {
      await page.client.fire("connect::accounts::on-checks-finished", {});
    });
    // The page reads at most once a second.
    await vi.waitFor(
      async () => {
        await act(async () => {
          await Promise.resolve();
        });
        assert.ok(page.lines().some((line) => line.startsWith(name)));
      },
      { timeout: 5000 }
    );
  };
  await reread("Songs", [own, other]);
  assert.match(form() ?? "no dialog", /^Edit Work/u);
  assert.ok(document.contains(field));
  assert.equal(field.value, "typed so far");
  await reread("Tunes", [other]);
  await vi.waitFor(() => {
    assert.equal(form(), undefined);
  });
  await reread("Hits", [own]);
  assert.equal(form(), undefined);
});

test("where nobody knows which of two apps lost its secret, the line says where they are", async () => {
  const page = await mounted({
    accounts: [home("music", { ...lostSecret, proof: "proved" })],
    clients: [
      appOf("music"),
      { ...appOf("music"), client_ref: "other", default: false, name: "Other" },
    ],
    services: music,
  });
  await page.listed(1);
  assert.deepEqual(page.lines(), [
    "Music (home) works for now, but needs its app's client secret again. Give it for Music, under OAuth apps.",
  ]);
  assert.equal(page.block()?.querySelectorAll("li button").length, 1);
});

test("an account nothing may use yet is not said to work for now", async () => {
  const page = await mounted({
    accounts: [
      home("music", { ...lostSecret, proof: "proved" }),
      home("search"),
    ],
    clients: [appOf("music")],
    services: [
      {
        ...service("music", "Music", "sign_in"),
        declared: { ...declared, review_accounts: [{ account: "home" }] },
      },
      ...search,
    ],
  });
  await page.listed(1);
  assert.deepEqual(page.lines(), ["Search (home) needs a new key."]);
  assert.match(page.container.textContent, /until you allow it/u);
});

test("an account whose app is gone altogether leads to the form for an app", async () => {
  const { client_id: _id, client_ref: _ref, ...none } = appOf("music");
  const page = await mounted({
    accounts: [home("music", { ...lostSecret, proof: "refused" })],
    clients: [{ ...none, accounts_bound: [], state: "needed" }],
    services: music,
  });
  await page.listed(1);
  assert.deepEqual(page.lines(), [
    "Music (home) needs its app's client secret again.",
  ]);
  await page.press(page.inBlock("Sign in again"));
  assert.ok(
    document.querySelector('[role="dialog"] input[type="password"]') !== null,
    form()
  );
  assert.deepEqual(page.begun(), []);
});

test("an account that needs a sign-in keeps its button where nobody knows which app it lost", async () => {
  const [first, second] = ["one", "two"].map((ref) => ({
    ...appOf("music"),
    accounts_bound: [],
    client_ref: ref,
    default: ref === "one",
  }));
  assert.ok(first && second);
  const page = await mounted({
    accounts: [home("music", { trouble: "app_secret_missing" })],
    clients: [first, second],
    services: music,
  });
  await page.listed(1);
  assert.deepEqual(page.lines(), ["Music (home) needs you to sign in again."]);
  page.inBlock("Sign in again");
});

test("an app's secret given on another service's row is asked for there, with nothing to press", async () => {
  const page = await mounted({
    accounts: [home("cloud-files", { ...lostSecret, proof: "refused" })],
    clients: [{ ...appOf("music"), accounts_bound: [] }],
    services: [
      ...music,
      {
        ...service("cloud-files", "Cloud files", "sign_in"),
        apart: { because: "It is asked for alone.", with: "music" },
      },
    ],
  });
  await page.listed(1);
  assert.deepEqual(page.lines(), [
    "Cloud files (home) needs its app's client secret again. Give it for Music, under OAuth apps.",
  ]);
  assert.equal(page.block()?.querySelectorAll("li button").length, 1);
});

test("an account to be paid for is said, with nothing to press but its name", async () => {
  const page = await mounted({
    accounts: [home("search", { proof: "unpaid", status: "connected" })],
    services: search,
  });
  await page.listed(1);
  assert.deepEqual(page.lines(), [
    "Search (home) wants a payment before it works again.",
  ]);
  assert.equal(page.block()?.querySelectorAll("li button").length, 1);
  await page.press(page.inBlock("Search (home)"));
  assert.match(
    document.activeElement?.textContent ?? "",
    /Search wants a payment before it answers\. Sort that out at Search\./u
  );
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

test("an account of another way in is listed, and is in sight where that leads", async () => {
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
  assert.equal(
    row?.contains(page.button("More for home at Network feed")),
    true
  );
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

test("a line that goes takes no focus the person has put elsewhere", async () => {
  const page = await mounted({
    accounts: [home("network"), home("music")],
    services: [...music, ...site],
  });
  await page.listed(2);
  const { find, search: field } = searchList(page.container);
  await page.press(page.button("Sign in again: Network (home)"));
  act(() => {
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
  assert.match(form() ?? "", /^home/u);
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
    // On the row that had the focus when the dialog opened.
    assert.match(
      document.activeElement?.closest("li")?.textContent ?? "",
      /^Search/u
    );
  });
});

test("why an MCP server's sign-in did not start is said in its dialog, and the line stays", async () => {
  const page = await mounted({
    mcp: [cloud("sign_in_again")],
    refused: true,
    services: cloudService,
  });
  await page.listed(1);
  await page.press(page.inBlock("Sign in again"));
  await pressInDialog("Sign in");
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.match(
      document.querySelector('[role="alert"]')?.textContent ?? "",
      /changed outside this page/u
    );
  });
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
    /WhatsApp can't be signed in right now: it isn't running here/u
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
    await pressInDialog("Sign in");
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
        await page.client.fire("connect::accounts::on-checks-finished", {});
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
      assert.doesNotMatch(
        page.container.textContent,
        /in the tab that opened/u
      );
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
  await pressInDialog("Sign in");
  await page.listed(0);
  // The moment a second click is blocked for has to be over first.
  await vi.waitFor(async () => {
    if (dialogNow() !== undefined) {
      await pressInDialog("Cancel");
    }
    assert.equal(dialogNow() === undefined, true);
  });
  await vi.waitFor(
    () => {
      assert.equal(page.lines().length, 1);
    },
    { timeout: 5000 }
  );
});

test("an end that can be done away with is on the row and at the top from the first day, with one link each", async () => {
  const url = "https://console.cloud.google.com/auth/audience?project=1234567";
  const curable = {
    ends: {
      at: ENDS.at,
      for_good: {
        at: url,
        because: "Mail ends it after 7 days",
        fix: "Press Publish app on that page, then sign in here once more",
      },
      latest: false,
      soon: false,
    },
    status: "connected",
  } as const;
  const reply = answers([]);
  const client = fakeConsole((id, payload) => {
    if (id === "connect::services::list") {
      return { services: [service("mail", "Mail", "sign_in")] };
    }
    return id === "connect::accounts::list"
      ? { accounts: [home("mail", curable)] }
      : reply(id, payload);
  });
  const { container } = await mountConnections(client);
  await vi.waitFor(() => {
    assert.match(container.textContent, /Needs you/u);
  });
  const links = [...container.querySelectorAll("a")].filter(
    ({ textContent }) => textContent === "Open Mail's page"
  );
  assert.deepEqual(
    links.map(({ href, rel, target }) => [href, rel, target]),
    [
      [url, "noopener noreferrer", "_blank"],
      [url, "noopener noreferrer", "_blank"],
    ]
  );
  const row = [...container.querySelectorAll("section")].find(
    (each) => each.querySelector("h3")?.textContent === "Mail"
  );
  assert.match(row?.textContent ?? "", /Connected/u);
  assert.match(
    row?.textContent ?? "",
    /Ends on 25 December 2099\. Mail ends it after 7 days\. Press Publish app/u
  );
  assert.match(row?.textContent ?? "", /Sign in again/u);
});
