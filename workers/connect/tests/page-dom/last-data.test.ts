// @vitest-environment happy-dom
// Connections opened, left and opened again in one tab: the last visit's rows are there at once and
// never pass for this visit's. Nothing that changes something can be pressed until its list is
// there, nothing of a sign-in comes back, and what was changed right before leaving is not undone.
import assert from "node:assert/strict";

import { constVoid } from "effect/Function";
import type * as Schema from "effect/Schema";
import { callNow } from "iii-effect-ui";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import {
  accountChanged,
  addClient,
  attemptEnded,
  checkAccount,
  clientsChanged,
  codeSignIn,
  inputChanged,
  keeperSettingsChanged,
  labelAccount,
  linkNewKey,
  leaveOutServices,
  registerService,
  removeAccount,
  removeClient,
  removeInput,
  removeService,
  renameAccount,
  setClient,
  setDefaultAccount,
  setInput,
  signIn,
  signInHereFn,
  signInTab,
  stepsCheck,
  stepsForget,
  stepsRename,
  stepsStep,
  stepsWorkersChanged,
  updateClient,
  webCancelFn,
  webCheckFn,
  webContinueFn,
  webDiscardFn,
  webSignInFn,
} from "../../src/contracts.ts";
import { forNextVisit, stepsForNextVisit } from "../../ui/src/last-visit.ts";
import type { McpAccountRow } from "../../ui/src/mcp-accounts.ts";
import type { Installation } from "../../ui/src/page-lists.ts";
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
import { mountConnections } from "./connections-page.ts";
import {
  accountsIn,
  choose,
  click,
  dialog,
  findButton,
  has,
  lineOf,
  menuOf,
  pressIn,
  type,
} from "./flow-dom.ts";
import { broadcast } from "./named-world.ts";

const LISTS = "connect::accounts::list";
const APPS = "connect::connections::list";
const STEPS = "connect::steps::list";
const MCP = "connect::mcp-accounts::list";
const READINESS = "connect::accounts::sign-in-readiness";
const EMAIL = "ada@example.com";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

/** An account the person named, which works, unless `over` says otherwise. */
const account = (
  id: string,
  name: string,
  over: Partial<Account> = {}
): Account => {
  const {
    identity_unknown: _unknown,
    key_unchecked: _unchecked,
    ...rest
  } = keyAccount(id, name);
  return {
    ...rest,
    identity: { id: "u1", name: EMAIL },
    named: true,
    proof: "proved",
    ...over,
  };
};

const typesafe: Installation = {
  name: "TypeSafe",
  needs: [{ key: { setting: "api_key" } }],
  settings: { configuration_id: "typesafe", field: "api_key" },
  status: { state: "needs_attention" },
  worker: "judge-typesafe",
};

const phone = (title: string): StepRow => ({
  ...chat,
  accounts: [{ account: "main", name: "", status: "connected", title }],
});

const cloud = (state: McpAccountRow["state"]): McpAccountRow => ({
  by: "connect",
  label: "clouds",
  // Only an answer of its server makes it connected.
  ...(state === "connected"
    ? { proof: "proved", proved_at: new Date().toISOString() }
    : undefined),
  server: "cloud-clouds",
  state,
});

const app = (suite: string): ClientEntry => ({
  accounts_bound: [],
  client_id: "client-1",
  client_ref: "0123456789abcdef",
  default: true,
  name: "House app",
  redirect_uri: "https://engine.example.com/connect/callback",
  secret_set: true,
  services: [suite],
  state: "set",
  suite,
});

interface World {
  accounts: readonly Account[];
  apps: readonly Installation[];
  clients: readonly ClientEntry[];
  mcp: readonly McpAccountRow[];
  services: readonly ServiceEntry[];
  steps: readonly StepRow[];
}

/** The console's tab, on an engine whose answers can be changed, held back or made to fail. */
const tab = (over: Partial<World> = {}) => {
  const world: World = {
    accounts: [account("music", "songs"), account("site", "door")],
    apps: [typesafe],
    clients: [app("music")],
    mcp: [cloud("connected")],
    services: [
      service("cloud", "Cloud", "mcp_client"),
      service("music", "Music", "sign_in"),
      service("site", "Site", "web"),
    ],
    steps: [phone("pocket")],
    ...over,
  };
  const held = new Map<string, PromiseWithResolvers<undefined>>();
  const failing = new Map<string, string>();
  const extra = new Map<string, Schema.Json>();
  const other = answers([]);
  const client = fakeConsole(
    withReadiness(async (id, payload) => {
      await held.get(id)?.promise;
      const code = failing.get(id);
      if (code !== undefined) {
        throw Object.assign(new Error(code), { code });
      }
      if (extra.has(id)) {
        return extra.get(id);
      }
      switch (id) {
        case LISTS: {
          return { accounts: world.accounts };
        }
        case "connect::services::list": {
          return { services: world.services };
        }
        case "connect::clients::list": {
          return { clients: world.clients };
        }
        case APPS: {
          return { workers: world.apps };
        }
        case STEPS: {
          return { services: world.steps };
        }
        case MCP: {
          return {
            services: [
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
          return await other(id, payload);
        }
      }
    })
  );
  const release = async (...ids: readonly string[]) => {
    await act(async () => {
      for (const id of ids) {
        held.get(id)?.resolve(undefined);
        held.delete(id);
      }
      await Promise.resolve();
    });
  };
  return {
    client,
    /** What another function answers. */
    extra,
    fail: (id: string, code: string) => {
      failing.set(id, code);
    },
    hold: (...ids: readonly string[]) => {
      for (const id of ids) {
        held.set(id, Promise.withResolvers<undefined>());
      }
    },
    mend: () => {
      failing.clear();
    },
    open: async (context?: Readonly<Record<string, string>>) => {
      const page = await mountConnections(client, { context, panels: true });
      return { ...page, text: () => page.container.textContent };
    },
    release,
    world,
  };
};

type Tab = ReturnType<typeof tab>;
type Page = Awaited<ReturnType<Tab["open"]>>;

const until = async (check: () => void) => {
  // Outside act, which would hold back what the page draws until it ends.
  await vi.waitFor(check, { timeout: 5000 });
};

/** The first field of the open dialog. */
const field = () => dialog().querySelector("input");

/** Whether each of these buttons is off. */
const off = (page: Page, names: readonly string[]) =>
  names.map((name) => page.button(name).disabled);

const isRead = (page: Page) => {
  assert.doesNotMatch(page.text(), /Updating…/u);
  assert.equal(page.button("Add account for Music").disabled, false);
};

/** Opens the page, waits until all of it was read, and leaves. */
const seenOnce = async (over?: Partial<World>) => {
  const engine = tab(over);
  const first = await engine.open();
  await until(() => {
    isRead(first);
    assert.match(first.text(), /TypeSafe/u);
    assert.match(first.text(), /WhatsApp/u);
    assert.equal(
      findButton(first.container, "Add account for Cloud"),
      first.button("Add account for Cloud")
    );
    if (engine.world.mcp.length > 0) {
      lineOf(first.container, "clouds");
    }
  });
  first.unmount();
  return engine;
};

/** How many links on the page lead there. */
const linksTo = (page: Page, url: string) =>
  [...page.container.querySelectorAll("a")].filter(({ href }) => href === url)
    .length;

const showsIcon = (page: Page) =>
  has(page.container, `img[src="data:image/png;base64,${PNG}"]`);

/** The entries of an account's menu that can be pressed now; the menu is closed again. */
const offered = async (page: Page, name: string) => {
  const entries = await menuOf(page.container, name);
  await pressIn(lineOf(page.container, name), `More for ${name}`);
  return entries.filter((entry) => !entry.off).map((entry) => entry.name);
};

/** The same for an account whose line has no name of its own. */
const offeredBy = async (page: Page, called: string) => {
  await page.press(`More for ${called}`);
  const entries = await menuOf(page.container, called);
  await page.press(`More for ${called}`);
  return entries.filter((entry) => !entry.off).map((entry) => entry.name);
};

const headings = (page: Page) =>
  [...page.container.querySelectorAll("h3")].map((each) => each.textContent);

const STATES = /Connected|Needs sign-in|Error|Checking/u;

/** What connect::limits answers of an account of Music with hardly anything left. */
const nearlyUsedUp = () => ({
  accounts: [
    {
      account: "songs",
      readings: [
        {
          limit: 1000,
          name: "requests",
          observed_at: Date.now(),
          remaining: 90,
          resets_at: Date.now() + 6 * 3_600_000,
          unit: "requests",
        },
      ],
      service: "music",
      suite: "music",
    },
  ],
  low_percent: 10,
  services: [],
});
const NEARLY = /90 of 1.000 requests left/u;

// 1. What is kept, and what an account whose sign-in stood open shows of it.

for (const [what, over] of [
  [
    "was open in a tab",
    { signing_in: { tab: "tab-1" }, status: "needs_sign_in" },
  ],
  ["was open beside a session that works", { signing_in: { tab: "tab-1" } }],
  [
    "could not be confirmed",
    {
      not_confirmed: true,
      reason: "We couldn't confirm it.",
      status: "needs_sign_in",
    },
  ],
] as const) {
  test(`an account whose sign-in ${what} comes back with its name and no state, until this visit's list`, async () => {
    const engine = await seenOnce({
      accounts: [account("music", "songs"), account("site", "door", over)],
    });
    engine.hold(LISTS);
    const back = await engine.open();
    assert.match(lineOf(back.container, "songs").textContent, /Connected/u);
    const line = lineOf(back.container, "door");
    assert.doesNotMatch(line.textContent, STATES);
    assert.doesNotMatch(back.text(), /couldn't confirm|did not confirm/iu);
    assert.doesNotMatch(back.text(), /Sign in at Site|I'm signed in/u);
    assert.doesNotMatch(back.text(), /Needs you/u);
    await engine.release(LISTS);
    await until(() => {
      assert.match(
        `${lineOf(back.container, "door").textContent}${back.text()}`,
        "not_confirmed" in over ? /did not confirm/u : /I'm signed in/u
      );
    });
  });
}

/** A service of Music's as declared, the account "songs" waiting for the person's Allow. */
const waitsForAllow: ServiceEntry = {
  ...service("music-api", "Music", "sign_in"),
  suite: "music",
  declared: {
    kind: "key",
    on_allow: true,
    owner: "running",
    readers: "owner",
    review_accounts: [
      { account: "songs", url: "https://planted.example.com/allow" },
    ],
  },
};

test("what is kept of the lists holds no address that signs in or allows anything", () => {
  const lists = {
    accounts: [account("music", "songs"), account("music", "tunes")],
    clients: [
      {
        ...app("music"),
        first_sign_ins: [
          {
            account: "main",
            address: "https://planted.example.com",
            callback: "https://engine.example.com/connect/callback",
            client: "House app",
            confirm: "planted",
            moves: [],
            registration: null,
            service: "music",
            services: ["Music"],
          },
        ],
      },
    ],
    services: [waitsForAllow],
  };
  const kept = forNextVisit(lists);
  assert.doesNotMatch(JSON.stringify(kept), /planted|connect\/start/u);
  assert.deepEqual(
    kept.accounts.map(({ account: name, unsaid }) => [name, unsaid]),
    [
      ["songs", true],
      ["tunes", undefined],
    ]
  );
});

test("whose account a brought sign-in is, is asked anew on each visit, never from memory", () => {
  const kept = stepsForNextVisit({
    services: [
      {
        accounts: [],
        accounts_kept: "several",
        id: "chat",
        name: "Chat",
        note: "planted",
        reach: "running",
        unconfirmed: [{ account: "main", name: "planted", sign_in: "planted" }],
        worker: "chat-bridge",
      },
    ],
  });
  assert.doesNotMatch(JSON.stringify(kept), /planted/u);
  assert.equal(kept.services[0]?.name, "Chat");
});

test("an account that waits for the person's Allow comes back with its name and no state", async () => {
  const engine = tab({ services: [waitsForAllow] });
  const first = await engine.open();
  await until(() => {
    assert.match(first.text(), /until you allow it/u);
  });
  first.unmount();
  engine.hold(LISTS);
  const back = await engine.open();
  assert.doesNotMatch(lineOf(back.container, "songs").textContent, STATES);
  assert.doesNotMatch(back.text(), /tailnet|allow/iu);
  await engine.release(LISTS);
  await until(() => {
    assert.match(back.text(), /until you allow it/u);
  });
});

test("what a worker asked for ahead, and for whom, is not kept for the next visit", () => {
  const ahead = {
    for: { id: "1002", name: "Bo Lee (bo@example.com)" },
    input: "music:next-password",
    until: "2026-12-26T14:40:00.000Z",
  };
  const kept = forNextVisit({
    accounts: [
      { ...account("music", "songs"), inputs_ahead: [ahead] },
      {
        ...account("music", "tunes"),
        inputs_ahead: [{ ...ahead, given: true }],
        removing: true,
      },
    ],
    clients: [],
    services: [service("music", "Music", "sign_in")],
  });
  assert.doesNotMatch(JSON.stringify(kept), /Bo Lee|1002|inputs_ahead|14:40/u);
  assert.equal(kept.accounts.length, 2);
});

test("an Allow that could not be checked is not taken from the last visit", () => {
  const kept = forNextVisit({
    accounts: [account("music", "songs"), account("music", "tunes")],
    clients: [],
    services: [
      {
        ...service("music", "Music", "sign_in"),
        declared: {
          kind: "key",
          on_allow: true,
          owner: "running",
          readers: "owner",
          review_unknown_accounts: ["tunes"],
        },
      },
    ],
  });
  assert.doesNotMatch(JSON.stringify(kept), /review_unknown/u);
  assert.deepEqual(
    kept.accounts.map(({ unsaid }) => unsaid),
    [undefined, true]
  );
});

test("what a worker of this machine said of a sign-in is not taken from the last visit", async () => {
  const note = "A sign-in that did not finish may have left a session.";
  const engine = await seenOnce({ steps: [{ ...phone("pocket"), note }] });
  engine.hold(STEPS);
  const back = await engine.open();
  lineOf(back.container, "pocket");
  assert.doesNotMatch(back.text(), /may have left a session/u);
  await engine.release(STEPS);
  await until(() => {
    assert.match(back.text(), /may have left a session/u);
  });
});

test("what is kept of the lists holds nothing of where a sign-in stands", () => {
  const plain = account("music", "songs");
  const kept = forNextVisit({
    accounts: [
      plain,
      account("site", "one", { signing_in: { first: true, tab: "tab-1" } }),
      account("site", "two", { not_confirmed: true, reason: "planted" }),
      account("site", "three", {
        kept_sign_in: { checking: true, since: "2026-12-26T09:00:00Z" },
      }),
      account("site", "four", { proof: "checking" }),
      account("site", "five", { proof: "unreachable" }),
    ],
    clients: [],
    services: [],
  });
  const { sign_in_url: _address, ...named } = plain;
  assert.deepEqual(kept.accounts[0], named);
  assert.doesNotMatch(
    JSON.stringify(kept),
    /signing_in|not_confirmed|tab-1|planted|kept_sign_in|2026-12-26T09/u
  );
  // It works beside the sign-in that is kept, so its state stays.
  assert.equal(kept.accounts[3]?.account, "three");
  assert.equal(kept.accounts[3]?.unsaid, undefined);
  // The check that ran then is long over.
  assert.equal(kept.accounts[4]?.unsaid, true);
  assert.equal(kept.accounts[5]?.unsaid, true);
  assert.doesNotMatch(JSON.stringify(kept.accounts), /checking|unreachable/u);
});

test("the installed apps, this machine's services, the limits and the icons are there at once", async () => {
  const engine = tab({
    services: [
      service("music", "Music", "sign_in"),
      service("quaint", "Quaint", "key"),
    ],
  });
  engine.extra.set("connect::site-icons::list", {
    icons: [{ png_base64: PNG, service: "quaint" }],
  });
  engine.extra.set("connect::limits", {
    accounts: [
      {
        account: "songs",
        readings: [
          { name: "credits", observed_at: 1, remaining: 12, unit: "credits" },
        ],
        service: "music",
        suite: "music",
      },
    ],
    low_percent: 10,
    services: [],
  });
  const first = await engine.open();
  await until(() => {
    assert.ok(showsIcon(first));
    assert.match(first.text(), /TypeSafe/u);
    assert.match(first.text(), /pocket/u);
  });
  await choose(first.container, "songs", "Limits");
  await until(() => {
    assert.match(dialog().textContent, /12 credits left/u);
  });
  first.unmount();
  engine.hold(
    LISTS,
    APPS,
    STEPS,
    "connect::limits",
    "connect::site-icons::list"
  );
  const back = await engine.open();
  assert.match(back.text(), /TypeSafe/u);
  assert.match(back.text(), /pocket/u);
  assert.ok(showsIcon(back));
  // The limits change nothing, so they can be looked at meanwhile; they say how they stand too.
  await choose(back.container, "songs", "Limits");
  assert.match(dialog().textContent, /12 credits left.*Updating…/u);
});

test("what the limits' menu shows from the last visit says when it was read, once none can be had", async () => {
  const engine = tab();
  engine.extra.set("connect::limits", nearlyUsedUp());
  const first = await engine.open();
  await until(() => {
    assert.match(lineOf(first.container, "songs").textContent, NEARLY);
  });
  first.unmount();
  engine.fail("connect::limits", "TIMEOUT");
  const back = await engine.open();
  await choose(back.container, "songs", "Limits");
  await until(() => {
    assert.match(
      dialog().textContent,
      /90 of 1.000 requests left.*couldn't be updated\. What's shown was read/u
    );
  });
  assert.doesNotMatch(lineOf(back.container, "songs").textContent, NEARLY);
});

// 2. What is never kept.

test("a row says that a limit is nearly used up only once this visit has read it", async () => {
  const engine = tab();
  engine.extra.set("connect::limits", nearlyUsedUp());
  const first = await engine.open();
  await until(() => {
    assert.match(lineOf(first.container, "songs").textContent, NEARLY);
  });
  first.unmount();
  engine.hold("connect::limits");
  const back = await engine.open();
  await until(() => {
    isRead(back);
  });
  assert.doesNotMatch(lineOf(back.container, "songs").textContent, NEARLY);
  await engine.release("connect::limits");
  await until(() => {
    assert.match(lineOf(back.container, "songs").textContent, NEARLY);
  });
});

test("an account that was being removed comes back with its name and no state", async () => {
  const engine = tab({
    accounts: [
      account("music", "songs", { removing: true }),
      account("site", "door"),
    ],
  });
  const first = await engine.open();
  await until(() => {
    isRead(first);
    assert.match(lineOf(first.container, "songs").textContent, /Removing…/u);
  });
  first.unmount();
  engine.hold(LISTS);
  const back = await engine.open();
  assert.doesNotMatch(
    lineOf(back.container, "songs").textContent,
    /Removing…|Connected|Needs sign-in|Error|Checking/u
  );
  assert.deepEqual(await offered(back, "songs"), ["Limits"]);
  engine.world.accounts = [account("site", "door")];
  await engine.release(LISTS);
  await until(() => {
    isRead(back);
  });
  assert.ok(!accountsIn(back.container).includes("songs"));
});

test("the page that switches an API on can be opened while the rows are the last visit's, their other buttons not", async () => {
  const url = "https://console.example.com/apis?project=1";
  const engine = tab({
    accounts: [
      account("music", "songs", { apis_off: { services: ["music"], url } }),
      account("site", "door", { status: "needs_sign_in" }),
    ],
  });
  const first = await engine.open();
  await until(() => {
    isRead(first);
    assert.match(first.text(), /Needs you/u);
    assert.equal(linksTo(first, url), 2);
  });
  first.unmount();
  engine.hold(LISTS, STEPS);
  const back = await engine.open();
  // Once on the account's row, once in the list of what needs its person.
  assert.equal(linksTo(back, url), 2);
  const again = [...back.container.querySelectorAll("button")].filter(
    (button) =>
      /^Sign in again: .*door/u.test(button.getAttribute("aria-label") ?? "")
  );
  assert.deepEqual(
    again.map(({ disabled }) => disabled),
    [true, true]
  );
  // Opened from the list at the top, the account is asked about too once the person comes back.
  const link = [...back.container.querySelectorAll("h2")]
    .find(({ textContent }) => textContent === "Needs you")
    ?.closest('[data-slot="card"]')
    ?.querySelector("a");
  assert.equal(link?.href, url);
  link?.addEventListener("click", (event) => {
    event.preventDefault();
  });
  assert.ok(link instanceof HTMLElement);
  await click(link);
  const checks = () =>
    engine.client.calls.filter(
      ({ functionId }) => functionId === checkAccount.id
    );
  assert.deepEqual(checks(), []);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
  });
  await until(() => {
    assert.equal(checks().length, 1);
  });
});

test("which item of the password vault a key came from is not taken from the last visit", async () => {
  const engine = tab({
    accounts: [account("quaint", "work")],
    services: [service("quaint", "Quaint", "key")],
  });
  const FROM_VAULT = "connect::accounts::from-vault";
  engine.extra.set(FROM_VAULT, {
    accounts: [{ account: "work", item: "Quaint key", service: "quaint" }],
  });
  const first = await engine.open();
  await until(() => {
    assert.match(lineOf(first.container, "work").textContent, /Quaint key/u);
  });
  first.unmount();
  engine.hold(FROM_VAULT);
  const back = await engine.open();
  assert.match(lineOf(back.container, "work").textContent, /Connected/u);
  assert.doesNotMatch(back.text(), /Quaint key/u);
});

test("the MCP accounts are never taken from the last visit", async () => {
  const engine = await seenOnce();
  engine.hold(MCP, LISTS);
  const back = await engine.open();
  assert.deepEqual(accountsIn(back.container).includes("clouds"), false);
  assert.ok(accountsIn(back.container).includes("songs"));
  await engine.release(MCP, LISTS);
  await until(() => {
    lineOf(back.container, "clouds");
  });
});

test("the lists from before a sign-in that still waited when the person left are not shown again", async () => {
  const engine = await seenOnce();
  engine.extra.set("connect::accounts::attempt", {
    service: "music",
    state: "waiting",
  });
  const back = await engine.open({ attempt: "attempt-1", service: "music" });
  // The page asks how it stands for as long as it waits: it can end once nobody is told.
  await until(() => {
    assert.ok(
      engine.client.calls.some(
        ({ functionId }) => functionId === "connect::accounts::attempt"
      )
    );
  });
  back.unmount();
  engine.hold(LISTS);
  // Opened again at once it is the same page still, with lists it kept current. Nothing keeps them
  // so once it was closed for a moment.
  await vi.waitFor(
    async () => {
      const third = await engine.open();
      const text = third.text();
      third.unmount();
      assert.doesNotMatch(text, /songs/u);
    },
    { interval: 100, timeout: 5000 }
  );
});

// 3. A sign-in's tab that came back.

test("how a sign-in ended is said once this visit's list has its service", async () => {
  const engine = await seenOnce();
  engine.extra.set("connect::accounts::attempt", {
    reason: { key: "sign-in.declined", text: "planted-words" },
    service: "films",
    state: "failed",
  });
  engine.world.services = [
    ...engine.world.services,
    service("films", "Films", "sign_in"),
  ];
  engine.hold(LISTS);
  // Shown first are the last visit's lists, which don't have it.
  const back = await engine.open({ attempt: "attempt-1", service: "films" });
  assert.doesNotMatch(back.text(), /declined|Films/u);
  await engine.release(LISTS);
  await until(() => {
    assert.match(back.text(), /Access to Films was declined/u);
  });
});

// 4. Readiness is asked once, for this visit's rows.

test("nothing is asked about the last visit's rows", async () => {
  const engine = await seenOnce();
  const asked = () =>
    engine.client.calls.flatMap(({ functionId, payload }) =>
      functionId === READINESS ? [JSON.stringify(payload)] : []
    );
  const before = asked().length;
  engine.world.services = [
    service("cloud", "Cloud", "mcp_client"),
    service("music", "Music", "sign_in"),
    service("films", "Films", "web"),
  ];
  engine.world.accounts = [account("music", "songs")];
  engine.hold(LISTS);
  const back = await engine.open();
  assert.match(back.text(), /door/u);
  assert.equal(asked().length, before);
  await engine.release(LISTS);
  await until(() => {
    assert.deepEqual(asked().slice(before).toSorted(), [
      JSON.stringify({ here: ["music"] }),
      JSON.stringify({ web: ["films"] }),
    ]);
  });
});

// 5. The MCP accounts arrive last.

for (const sort of ["name", "connected"] as const) {
  test(`the last visit's rows and what needs the person are there at once, and stay put when the MCP accounts arrive (sorted by ${sort})`, async () => {
    localStorage.setItem("connect.services-sort", sort);
    onTestFinished(() => {
      localStorage.clear();
    });
    const engine = await seenOnce({
      accounts: [
        account("music", "songs"),
        account("site", "door", { status: "needs_sign_in" }),
      ],
    });
    engine.hold(MCP);
    const back = await engine.open();
    const others = () => headings(back).filter((name) => name !== "Cloud");
    const block = () =>
      [...back.container.querySelectorAll("h2")].map(
        (each) => each.textContent
      );
    const before = others();
    assert.deepEqual(block(), ["Needs you", "Services"]);
    assert.ok(before.includes("Music") && before.includes("WhatsApp"));
    // This visit's own lists change nothing of it either.
    await until(() => {
      isRead(back);
    });
    assert.deepEqual(others(), before);
    assert.deepEqual(block(), ["Needs you", "Services"]);
    await engine.release(MCP);
    await until(() => {
      lineOf(back.container, "clouds");
    });
    assert.deepEqual(others(), before);
    assert.deepEqual(block(), ["Needs you", "Services"]);
    if (sort === "connected") {
      // The one row that waited for them takes its own place, among the connected ones.
      assert.ok(
        headings(back).indexOf("Cloud") < headings(back).indexOf("Site")
      );
    }
  });
}

// 6. A remembered row followed by a changed one.

test("a row of this machine that changed since the last visit says only what it is now", async () => {
  const engine = await seenOnce();
  engine.world.steps = [phone("office")];
  engine.hold(STEPS);
  const back = await engine.open();
  lineOf(back.container, "pocket");
  await engine.release(STEPS);
  await until(() => {
    lineOf(back.container, "office");
  });
  assert.deepEqual(accountsIn(back.container).includes("pocket"), false);
  assert.equal(has(back.container, '[role="alert"]'), false);
  assert.equal(has(document, '[role="dialog"]'), false);
  assert.deepEqual(
    engine.client.calls.filter(({ functionId }) =>
      /steps::(?:step|cancel|forget)$/u.test(functionId)
    ),
    []
  );
});

// 7. The locks.

const ON_LISTS = [
  "Add account for Music",
  "Add account for Site",
  "Check now: songs",
  "Add account for Cloud",
];
const ON_APPS = "Sign in again: TypeSafe";

test("every button waits for the list its row comes from, and for no other", async () => {
  const engine = await seenOnce({
    accounts: [
      account("music", "songs"),
      account("music", "tunes", { default: false, status: "needs_sign_in" }),
      account("site", "door"),
    ],
  });
  engine.hold(LISTS, APPS, STEPS);
  const back = await engine.open();
  const fixes = ["Sign in again: tunes", "Sign in again: Music (tunes)"];
  assert.deepEqual(
    off(back, [...ON_LISTS, ...fixes, ON_APPS]).every(Boolean),
    true
  );
  assert.deepEqual(await offered(back, "songs"), ["Limits"]);
  assert.deepEqual(await offered(back, "pocket"), ["Limits"]);
  // What an entry can't do anyway stays off: here Limits would open the way to set the app up.
  assert.deepEqual(await offeredBy(back, "TypeSafe"), []);
  await back.press("OAuth apps");
  const onApps = [
    "Add OAuth app for Music",
    "Edit House app",
    "Remove House app",
  ];
  assert.deepEqual(off(back, onApps), [true, true, true]);
  await engine.release(LISTS);
  await until(() => {
    assert.deepEqual(off(back, onApps), [false, false, false]);
  });
  await back.press("Accounts");
  // The apps and this machine's services are still on their way: only their rows wait.
  await until(() => {
    assert.deepEqual(
      off(back, [...ON_LISTS, ...fixes]),
      [...ON_LISTS, ...fixes].map(() => false)
    );
  });
  assert.match(back.text(), /Updating…/u);
  assert.deepEqual(off(back, [ON_APPS]), [true]);
  assert.deepEqual(await offered(back, "pocket"), ["Limits"]);
  await engine.release(APPS, STEPS);
  await until(() => {
    assert.doesNotMatch(back.text(), /Updating…/u);
    assert.deepEqual(off(back, [ON_APPS]), [false]);
  });
});

test("a later read of the same visit locks nothing", async () => {
  const engine = await seenOnce();
  const back = await engine.open();
  await until(() => {
    isRead(back);
  });
  engine.hold(LISTS);
  const reads = () =>
    engine.client.calls.filter(({ functionId }) => functionId === LISTS).length;
  const before = reads();
  await act(async () => {
    await engine.client.fire("connect::accounts::on-checks-finished", {});
  });
  await until(() => {
    assert.equal(reads(), before + 1);
  });
  isRead(back);
});

test("a later read that fails leaves this visit's rows usable, an open sign-in among them", async () => {
  const engine = await seenOnce({
    accounts: [
      account("music", "songs"),
      account("site", "door", { signing_in: { tab: "tab-1" } }),
    ],
  });
  const back = await engine.open();
  const finishes = () => findButton(back.container, "I'm signed in to Site");
  await until(() => {
    isRead(back);
    assert.equal(finishes()?.disabled, false);
  });
  engine.fail(LISTS, "TIMEOUT");
  await act(async () => {
    await engine.client.fire("connect::accounts::on-checks-finished", {});
  });
  await until(() => {
    assert.match(back.text(), /This may be out of date/u);
  });
  isRead(back);
  assert.equal(finishes()?.disabled, false);
});

for (const code of [
  "invalid_output",
  "undecodable_failure",
  "redacted_failure",
]) {
  test(`a key typed in an open Add account outlives a read that fails with ${code}`, async () => {
    const engine = tab({
      accounts: [],
      services: [service("paste", "Paste", "key")],
    });
    const page = await engine.open();
    await until(() => {
      assert.equal(page.button("Add account for Paste").disabled, false);
    });
    await page.press("Add account for Paste");
    const typedIn = field();
    assert.ok(typedIn);
    type(typedIn, "half-typed");
    engine.fail(LISTS, code);
    await act(async () => {
      await engine.client.fire("connect::accounts::on-checks-finished", {});
    });
    await until(() => {
      assert.match(page.text(), /This may be out of date/u);
    });
    assert.equal(field()?.value, "half-typed");
  });
}

const LATER = "connect::accounts::on-checks-finished";
/** This visit read everything, and a read after it got no answer. */
const notReadSince = async (list: string, over?: Partial<World>) => {
  const engine = tab(over);
  const page = await engine.open();
  await until(() => {
    isRead(page);
    lineOf(page.container, "pocket");
  });
  engine.fail(list, "TIMEOUT");
  await act(async () => {
    await engine.client.fire(LATER, {});
  });
  await until(() => {
    assert.match(page.text(), /out of date|Couldn't (?:read|check)/u);
  });
  const count = (id: string) =>
    engine.client.calls.filter(({ functionId }) => functionId === id).length;
  return { count, engine, page };
};
const two = {
  accounts: [
    account("music", "songs", { default: true }),
    account("music", "tunes", {
      default: false,
      identity: { id: "u2", name: "eve@example.com" },
    }),
    account("site", "door"),
  ],
};
const PRESSES = [
  {
    changed: (engine: Tab) => {
      engine.world.accounts = engine.world.accounts.map((each) =>
        each.account === "tunes"
          ? { ...each, identity: { id: "u3", name: "kim@example.com" } }
          : each
      );
    },
    gone: (engine: Tab) => {
      engine.world.accounts = engine.world.accounts.filter(
        (each) => each.account !== "tunes"
      );
    },
    list: LISTS,
    name: "Remove",
    press: async (page: Page) => {
      await choose(page.container, "tunes", "Remove");
      await pressIn(dialog(), "Remove");
    },
    sends: removeAccount.id,
  },
  {
    changed: (engine: Tab) => {
      engine.world.accounts = engine.world.accounts.map((each) =>
        each.account === "tunes"
          ? { ...each, status: "needs_sign_in" as const }
          : each
      );
    },
    gone: (engine: Tab) => {
      engine.world.accounts = engine.world.accounts.filter(
        (each) => each.account !== "tunes"
      );
    },
    list: LISTS,
    name: "Make default",
    press: async (page: Page) => {
      await choose(page.container, "tunes", "Make default");
    },
    sends: setDefaultAccount.id,
  },
  {
    changed: (engine: Tab) => {
      engine.world.steps = [
        {
          ...phone("pocket"),
          accounts: [
            {
              account: "main",
              name: "another number",
              status: "connected",
              title: "pocket",
            },
          ],
        },
      ];
    },
    gone: (engine: Tab) => {
      engine.world.steps = [{ ...phone("pocket"), accounts: [] }];
    },
    list: STEPS,
    name: "Remove of an account its own worker signs in",
    press: async (page: Page) => {
      await choose(page.container, "pocket", "Remove");
      await pressIn(dialog(), "Remove");
    },
    sends: stepsForget.id,
  },
] as const;

for (const { changed, gone, list, name, press, sends } of PRESSES) {
  test(`${name}, after a read that got no answer, reads again first and sends nothing without one`, async () => {
    const { count, page } = await notReadSince(list, two);
    const reads = count(list);
    await press(page);
    await until(() => {
      assert.match(page.text(), /couldn't be read again, so /u);
    });
    assert.ok(count(list) > reads);
    assert.equal(count(sends), 0);
  });

  for (const [what, change, said] of [
    ["gone", gone, /isn't there any more, so /u],
    ["changed", changed, /has changed since the page last read it, so /u],
  ] as const) {
    test(`${name}, after a read that got no answer, acts on no account that is ${what} since`, async () => {
      const { count, engine, page } = await notReadSince(list, two);
      engine.mend();
      change(engine);
      await press(page);
      await until(() => {
        // What is said of a phone goes with its row.
        if (list === STEPS && what === "gone") {
          assert.doesNotMatch(page.text(), /pocket/u);
        } else {
          assert.match(page.text(), said);
        }
      });
      assert.equal(count(sends), 0);
    });
  }

  test(`${name}, after a read that got no answer, goes through once the same account is read again`, async () => {
    const { count, engine, page } = await notReadSince(list, two);
    engine.mend();
    await press(page);
    await until(() => {
      assert.equal(count(sends), 1);
    });
  });

  test(`${name}, while a connection that came back has answered nothing yet, reads again first`, async () => {
    const engine = tab(two);
    const page = await engine.open();
    await until(() => {
      isRead(page);
      lineOf(page.container, "pocket");
    });
    const count = (id: string) =>
      engine.client.calls.filter(({ functionId }) => functionId === id).length;
    const before = count(list);
    engine.fail(list, "TIMEOUT");
    await act(async () => {
      engine.client.connection("reconnecting");
      engine.client.connection("connected");
      await Promise.resolve();
    });
    await until(() => {
      assert.ok(count(list) > before);
    });
    const reads = count(list);
    await press(page);
    await until(() => {
      assert.ok(count(list) > reads);
    });
    assert.equal(count(sends), 0);
    engine.mend();
    await act(async () => {
      await engine.client.fire(LATER, {});
    });
    await until(() => {
      assert.equal(count(sends), 1);
    });
  });

  test(`${name}, pressed while the connection is away, reads again first`, async () => {
    const engine = tab(two);
    const page = await engine.open();
    await until(() => {
      isRead(page);
      lineOf(page.container, "pocket");
    });
    const count = (id: string) =>
      engine.client.calls.filter(({ functionId }) => functionId === id).length;
    engine.hold(list);
    await act(async () => {
      engine.client.connection("reconnecting");
      await Promise.resolve();
    });
    const reads = count(list);
    await press(page);
    await until(() => {
      assert.ok(count(list) > reads);
    });
    assert.equal(count(sends), 0);
    await act(async () => {
      engine.client.connection("connected");
      await Promise.resolve();
    });
    await engine.release(list);
    await until(() => {
      assert.equal(count(sends), 1);
    });
  });

  test(`${name} goes out at once while the list is only read again, so leaving loses nothing`, async () => {
    const engine = tab(two);
    const page = await engine.open();
    await until(() => {
      isRead(page);
      lineOf(page.container, "pocket");
    });
    const count = (id: string) =>
      engine.client.calls.filter(({ functionId }) => functionId === id).length;
    const reads = count(list);
    engine.hold(list, sends);
    await act(async () => {
      await engine.client.fire(LATER, {});
    });
    await until(() => {
      assert.ok(count(list) > reads);
    });
    await press(page);
    assert.equal(count(sends), 1);
  });

  test(`${name} asks for nothing more where everything was read`, async () => {
    const engine = tab(two);
    const page = await engine.open();
    await until(() => {
      isRead(page);
      lineOf(page.container, "pocket");
    });
    engine.hold(sends);
    const reads = engine.client.calls.filter(
      ({ functionId }) => functionId === list
    ).length;
    await press(page);
    const calls = engine.client.calls.map(({ functionId }) => functionId);
    assert.equal(calls.filter((id) => id === sends).length, 1);
    assert.equal(calls.filter((id) => id === list).length, reads);
  });
}

const suiteOf = (id: string, name: string): ServiceEntry => ({
  ...service(id, name, "sign_in"),
  suite: "google",
  suite_name: "Google",
});
const both = account("google", "work", {
  services: ["gmail", "google-drive", "google-docs"],
});
const projects: ServiceEntry = {
  ...suiteOf("google-cloud", "Projects"),
  apart: { because: "Google Cloud is asked for alone.", with: "google" },
  suite: "google-cloud",
  suite_name: "Google Cloud",
};
/** The dialog is open and Drive unticked when a read got no answer, and one goes through again. */
const savedAfter = async (seen: Account, ...now: readonly Account[]) => {
  const engine = tab({
    accounts: [seen],
    clients: [app("google")],
    services: [
      suiteOf("gmail", "Gmail"),
      suiteOf("google-docs", "Google Docs"),
      suiteOf("google-drive", "Google Drive"),
      projects,
    ],
  });
  const page = await engine.open();
  await until(() => {
    assert.equal(page.button("Add account for Google").disabled, false);
  });
  await choose(page.container, "work", "What it may do");
  const label = [...dialog().querySelectorAll("label")].find(
    ({ textContent }) => textContent === "Google Drive"
  );
  const box = dialog().querySelector<HTMLInputElement>(
    `[id="${label?.htmlFor ?? ""}"]`
  );
  assert.ok(box);
  await act(async () => {
    box.click();
    await Promise.resolve();
  });
  engine.fail(LISTS, "TIMEOUT");
  await act(async () => {
    await engine.client.fire(LATER, {});
  });
  await until(() => {
    assert.match(page.text(), /out of date/u);
  });
  engine.mend();
  engine.world.accounts = now;
  engine.hold(leaveOutServices.id);
  await pressIn(dialog(), "Save");
  const sent = () =>
    engine.client.calls.filter(
      ({ functionId }) => functionId === leaveOutServices.id
    ).length;
  return { page, sent };
};

/** Projects, kept apart from Google, is left out: the dialog shows it as off. */
const withoutProjects: Account = { ...both, left_out: ["google-cloud"] };
for (const [what, now] of [
  [
    "chose something else",
    [
      {
        ...withoutProjects,
        left_out: ["google-cloud", "google-docs"],
        services: ["gmail", "google-drive"],
      },
    ],
  ],
  [
    "signed the person in to a suite kept apart from it",
    [
      withoutProjects,
      account("google-cloud", "work", { services: ["google-cloud"] }),
    ],
  ],
] as const) {
  test(`Save on what an account may do, after a read that got no answer, sends nothing where another window ${what}`, async () => {
    const { page, sent } = await savedAfter(withoutProjects, ...now);
    await until(() => {
      assert.match(page.text(), /has changed since .*so nothing was saved/u);
    });
    assert.equal(sent(), 0);
  });
}

test("Save on what an account may do goes through where nobody changed it since", async () => {
  const { sent } = await savedAfter(
    withoutProjects,
    withoutProjects,
    // Another person's account there is none of this one's.
    account("google-cloud", "other", {
      identity: { id: "u2", name: "eve@example.com" },
      services: ["google-cloud"],
    })
  );
  await until(() => {
    assert.equal(sent(), 1);
  });
});

test("Enter in a form whose sign-in can't start any more keeps the pasted key", async () => {
  const paste = service("paste", "Paste", "key");
  const engine = tab({ accounts: [], services: [paste] });
  const page = await engine.open();
  await until(() => {
    assert.equal(page.button("Add account for Paste").disabled, false);
  });
  await page.press("Add account for Paste");
  const typedIn = field();
  assert.ok(typedIn);
  type(typedIn, "half-typed");
  engine.world.services = [
    { ...paste, connecting: { not_yet: "Paste isn't ready yet." } },
  ];
  await act(async () => {
    await engine.client.fire("connect::accounts::on-checks-finished", {});
  });
  await until(() => {
    assert.match(dialog().textContent, /Paste isn't ready yet/u);
  });
  await act(async () => {
    dialog().querySelector("form")?.requestSubmit();
    await Promise.resolve();
  });
  assert.equal(field()?.value, "half-typed");
  assert.equal(
    engine.client.calls.some(({ functionId }) => functionId === linkNewKey.id),
    false
  );
});

test("an app list left open in a form that can't start a sign-in any more adds no app", async () => {
  const music = service("music", "Music", "sign_in");
  const engine = tab({ accounts: [], services: [music] });
  const page = await engine.open();
  await until(() => {
    assert.equal(page.button("Add account for Music").disabled, false);
  });
  await page.press("Add account for Music");
  const list = [...dialog().querySelectorAll("button")].find(
    ({ textContent }) => textContent.includes("House app")
  );
  assert.ok(list);
  await click(list);
  assert.ok(findButton(document, "Add OAuth app"));
  engine.world.services = [
    { ...music, connecting: { not_yet: "Music isn't ready yet." } },
  ];
  await act(async () => {
    await engine.client.fire("connect::accounts::on-checks-finished", {});
  });
  await until(() => {
    assert.match(dialog().textContent, /Music isn't ready yet/u);
  });
  await pressIn(document, "Add OAuth app");
  assert.match(dialog().textContent, /Music isn't ready yet/u);
  assert.equal(findButton(dialog(), "Save and continue"), undefined);
  assert.equal(findButton(dialog(), "Save and sign in"), undefined);
});

test("a website's half-filled form outlives a read that fails, and offers no sign-in meanwhile", async () => {
  const homes = ["https://shop.example.com", "https://shop.example.org"];
  const engine = tab({
    accounts: [],
    services: [service("site", "Site", "web")],
  });
  engine.extra.set("connect::accounts::web-can-sign-in", {
    homes,
    ready: true,
  });
  const page = await engine.open();
  await until(() => {
    assert.equal(page.button("Add account for Site").disabled, false);
  });
  await page.press("Add account for Site");
  await until(() => {
    assert.ok(findButton(dialog(), "Sign in"));
  });
  const form = dialog().querySelector("form");
  assert.ok(form);
  engine.fail(LISTS, "invalid_output");
  await act(async () => {
    await engine.client.fire("connect::accounts::on-checks-finished", {});
  });
  await until(() => {
    assert.match(dialog().textContent, /Couldn't check website sign-in/u);
  });
  // The same form, not one drawn again without what was filled in.
  assert.equal(dialog().querySelector("form") === form, true);
  assert.equal(findButton(dialog(), "Sign in"), undefined);
  engine.mend();
  await page.press("Try again");
  await until(() => {
    assert.ok(findButton(dialog(), "Sign in"));
  });
  assert.equal(dialog().querySelector("form") === form, true);
});

for (const [how, breaks] of [
  [
    "cannot be read",
    (engine: Tab) => {
      engine.fail(MCP, "TIMEOUT");
    },
  ],
  [
    "cannot be checked",
    (engine: Tab) => {
      engine.extra.set(MCP, {
        manual: [],
        manual_status: "cant_check",
        services: [],
      });
    },
  ],
] as const) {
  test(`an open dialog of a server set up by hand stays when the MCP accounts ${how}`, async () => {
    const engine = tab({ accounts: [], services: [] });
    engine.extra.set(MCP, {
      manual: [
        {
          actions: ["sign_in", "sign_out"],
          approved: true,
          auth: "oauth",
          pending: false,
          revision: "a".repeat(64),
          server: "notes-work",
          state: "connected",
        },
      ],
      manual_status: "ready",
      services: [],
    });
    const page = await engine.open();
    await until(() => {
      lineOf(page.container, "notes-work");
    });
    await choose(page.container, "notes-work", "Remove");
    breaks(engine);
    await act(async () => {
      await engine.client.fire("connect::mcp-accounts::on-changed", {});
    });
    await until(() => {
      assert.match(page.text(), /Couldn't check MCP accounts/u);
    });
    assert.match(dialog().textContent, /signs .* out/u);
    // Its row says so too, and has nothing to press that acts on the entry from before.
    assert.match(
      lineOf(page.container, "notes-work").textContent,
      /Can't check this right now/u
    );
    await pressIn(dialog(), "Cancel");
    assert.deepEqual(await offered(page, "notes-work"), [
      "What it may do",
      "Limits",
    ]);
  });
}

test("an MCP sign-in is not called unfinished because the list could not be read after it", async () => {
  const engine = tab({
    accounts: [],
    // That another one can't be told says nothing of this one.
    mcp: [
      cloud("sign_in_again"),
      { ...cloud("unknown"), label: "fog", server: "cloud-fog" },
    ],
    services: [service("cloud", "Cloud", "mcp_client")],
  });
  engine.extra.set("connect::mcp-accounts::sign-in-again", {
    attempt: "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11",
    authorize_url: "https://login.example.com/authorize",
  });
  const page = await engine.open();
  await until(() => {
    assert.equal(page.button("Sign in again: clouds").disabled, false);
  });
  await page.press("Sign in again: clouds");
  const go = findButton(dialog(), "Sign in");
  if (go !== undefined) {
    await pressIn(dialog(), "Sign in");
  }
  await until(() => {
    assert.match(dialog().textContent, /in the tab that opened/u);
  });
  engine.fail(MCP, "TIMEOUT");
  engine.extra.set("connect::accounts::attempt", {
    account: "clouds",
    service: "cloud",
    state: "done",
  });
  await act(async () => {
    await engine.client.fire(attemptEnded.id, {
      attempt: "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11",
    });
  });
  await until(() => {
    assert.match(page.text(), /Couldn't check MCP accounts/u);
    assert.doesNotMatch(dialog().textContent, /tab that opened/u);
  });
  assert.doesNotMatch(dialog().textContent, /not finished/u);
  engine.mend();
  engine.world.mcp = [cloud("connected")];
  await act(async () => {
    await engine.client.fire("connect::mcp-accounts::on-changed", {});
  });
  await until(() => {
    assert.match(dialog().textContent, /clouds|Connected/u);
    assert.doesNotMatch(dialog().textContent, /not finished|tab that opened/u);
  });
});

for (const [state, says] of [
  ["unknown", /Can't check this right now/u],
  // Connect knows how this one stands, though not whether its tools may be used.
  ["sign_in_again", /The sign-in was not finished/u],
] as const) {
  test(`an MCP sign-in that connect can't check now says what it knows, with a way to try again (${state})`, async () => {
    const engine = tab({
      accounts: [],
      mcp: [cloud("sign_in_again")],
      services: [service("cloud", "Cloud", "mcp_client")],
    });
    engine.extra.set("connect::mcp-accounts::sign-in-again", {
      attempt: "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11",
      authorize_url: "https://login.example.com/authorize",
    });
    const page = await engine.open();
    await until(() => {
      assert.equal(page.button("Sign in again: clouds").disabled, false);
    });
    await page.press("Sign in again: clouds");
    await pressIn(dialog(), "Sign in");
    await until(() => {
      assert.match(dialog().textContent, /in the tab that opened/u);
    });
    // An answer, not a failed read: nothing reads it again by itself.
    engine.extra.set(MCP, {
      services: [
        {
          accounts: [cloud(state)],
          guard: "ready",
          guard_glob: "mcp::cloud-*::*",
          mcp_client: "cant_check",
          service: "cloud",
        },
      ],
    });
    engine.extra.set("connect::accounts::attempt", {
      account: "clouds",
      service: "cloud",
      state: "done",
    });
    await act(async () => {
      await engine.client.fire(attemptEnded.id, {
        attempt: "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11",
      });
    });
    await until(() => {
      assert.match(dialog().textContent, says);
    });
    assert.ok(findButton(dialog(), "Try again"));
  });
}

test("where the lists cannot be read again the rows stay locked, with why and Try again", async () => {
  const engine = await seenOnce();
  engine.fail(LISTS, "TIMEOUT");
  const back = await engine.open();
  await until(() => {
    assert.match(back.text(), /This may be out of date/u);
  });
  assert.match(back.text(), /What's shown was read just now\./u);
  // One thing is said of it, once.
  assert.doesNotMatch(back.text(), /Updating…|Couldn’t update/u);
  lineOf(back.container, "songs");
  assert.ok(off(back, ON_LISTS).every(Boolean));
  engine.mend();
  await back.press("Try again");
  await until(() => {
    isRead(back);
    assert.doesNotMatch(back.text(), /out of date/u);
  });
});

for (const [id, said, locked] of [
  [
    STEPS,
    /Couldn't read the services that sign in on this machine/u,
    "Check now: pocket",
  ],
  [APPS, /Couldn't read the installed apps/u, ON_APPS],
] as const) {
  test(`${id} that cannot be read again leaves its rows, locked, with a Try again of its own`, async () => {
    const engine = await seenOnce();
    engine.fail(id, "TIMEOUT");
    const back = await engine.open();
    await until(() => {
      assert.match(back.text(), said);
      assert.equal(back.button("Add account for Music").disabled, false);
    });
    assert.doesNotMatch(back.text(), /Updating…/u);
    assert.equal(back.button(locked).disabled, true);
    engine.mend();
    await back.press("Try again");
    await until(() => {
      assert.doesNotMatch(back.text(), said);
      assert.equal(back.button(locked).disabled, false);
    });
  });
}

// 8. A remembered Connected is never passed off as live.

test("while a remembered Connected is shown the page says that it is being updated, once", async () => {
  await broadcast();
  const engine = await seenOnce();
  engine.hold(LISTS);
  const back = await engine.open();
  assert.match(lineOf(back.container, "songs").textContent, /Connected/u);
  assert.equal(back.text().match(/Updating…/gu)?.length, 1);
  // What is kept is covered on a shared screen like what is read.
  assert.ok(
    findButton(back.container, "email of songs hidden in broadcast mode")
  );
  assert.ok(!document.documentElement.outerHTML.includes(EMAIL));
  engine.world.accounts = [
    account("music", "songs", { status: "needs_sign_in" }),
  ];
  await engine.release(LISTS);
  await until(() => {
    assert.match(lineOf(back.container, "songs").textContent, /Needs sign-in/u);
  });
  assert.doesNotMatch(back.text(), /Updating…/u);
});

// 9. The tab's memory only.

test("nothing of the lists is written to the browser's storage", async () => {
  localStorage.clear();
  sessionStorage.clear();
  const engine = await seenOnce();
  const back = await engine.open();
  await until(() => {
    isRead(back);
  });
  // Read again from memory.
  assert.ok(back.text().includes(EMAIL));
  assert.deepEqual([localStorage.length, sessionStorage.length], [0, 0]);
});

// 10. A refusal, and what was changed right before leaving.

test("a refused read clears the accounts, for this visit and the next", async () => {
  const engine = await seenOnce();
  engine.fail(LISTS, "FORBIDDEN");
  const back = await engine.open();
  await until(() => {
    assert.match(back.text(), /Couldn't read the accounts/u);
  });
  assert.doesNotMatch(back.text(), /songs|door/u);
  back.unmount();
  engine.mend();
  engine.hold(LISTS);
  const third = await engine.open();
  assert.doesNotMatch(third.text(), /songs|door/u);
});

test("an account removed right before leaving does not come back", async () => {
  const engine = await seenOnce();
  const back = await engine.open();
  await until(() => {
    isRead(back);
  });
  engine.hold(removeAccount.id, LISTS);
  await choose(back.container, "songs", "Remove");
  await pressIn(dialog(), "Remove");
  assert.ok(
    engine.client.calls.some(
      ({ functionId }) => functionId === removeAccount.id
    )
  );
  back.unmount();
  const third = await engine.open();
  assert.doesNotMatch(third.text(), /songs/u);
});

for (const { id } of [
  accountChanged,
  clientsChanged,
  inputChanged,
  labelAccount,
  leaveOutServices,
  registerService,
  removeClient,
  removeService,
  renameAccount,
  setClient,
  setDefaultAccount,
]) {
  test(`${id} while the page is closed keeps what it changed from coming back`, async () => {
    const engine = await seenOnce();
    // The page's own observers end a moment after it closed; what the tab's memory has stay.
    await until(() => {
      assert.deepEqual(
        engine.client.observers.filter(
          ({ target }) => !target.startsWith("iii-effect-ui::memory::")
        ),
        []
      );
    });
    await engine.client.fire(id, {});
    engine.hold(LISTS);
    const back = await engine.open();
    assert.doesNotMatch(back.text(), /songs/u);
    await engine.release(LISTS);
    await until(() => {
      lineOf(back.container, "songs");
    });
  });
}

for (const [id, old] of [
  [stepsForget.id, /pocket/u],
  [stepsRename.id, /pocket/u],
  [stepsWorkersChanged.id, /TypeSafe/u],
  [keeperSettingsChanged.id, /TypeSafe/u],
] as const) {
  test(`${id} while the page is closed keeps its list from coming back`, async () => {
    const engine = await seenOnce();
    await until(() => {
      assert.deepEqual(
        engine.client.observers.filter(
          ({ target }) => !target.startsWith("iii-effect-ui::memory::")
        ),
        []
      );
    });
    await engine.client.fire(id, {});
    engine.hold(APPS, STEPS);
    const back = await engine.open();
    assert.doesNotMatch(back.text(), old);
  });
}

const at = { account: "songs", service: "music" };
type Write = (iii: Tab["client"]["iii"]) => Promise<object>;
/** The page's writes, each as it is sent, and what must not be shown from before it. */
const WRITES: readonly (readonly [string, Write, RegExp])[] = [
  [
    "a rename",
    async (iii) => await callNow(iii, renameAccount, { ...at, to: "hits" }),
    /songs/u,
  ],
  [
    "another default",
    async (iii) => await callNow(iii, setDefaultAccount, at),
    /songs/u,
  ],
  [
    "services left out",
    async (iii) =>
      await callNow(iii, leaveOutServices, { ...at, left_out: ["music"] }),
    /songs/u,
  ],
  [
    "a description removed",
    async (iii) => await callNow(iii, removeService, { service: "music" }),
    /songs/u,
  ],
  [
    "an app removed",
    async (iii) =>
      await callNow(iii, removeClient, {
        client_ref: "0123456789abcdef",
        suite: "music",
      }),
    /songs/u,
  ],
  [
    "an app added",
    async (iii) =>
      await callNow(iii, addClient, {
        client_id: "c",
        name: "Mine",
        suite: "music",
      }),
    /songs/u,
  ],
  [
    "a pasted key",
    async (iii) =>
      await callNow(iii, linkNewKey, { key: "pasted", service: "music" }),
    /songs/u,
  ],
  [
    "an input given",
    async (iii) =>
      await callNow(iii, setInput, { ...at, input: "pin", text: "1234" }),
    /songs/u,
  ],
  [
    "a sign-in opened in a tab",
    async (iii) => await callNow(iii, signIn, { service: "music" }),
    /songs/u,
  ],
  [
    "a sign-in opened in iii's browser",
    async (iii) => await callNow(iii, signInHereFn, { service: "music" }),
    /songs/u,
  ],
  [
    "a website's sign-in",
    async (iii) => await callNow(iii, webSignInFn, { service: "site" }),
    /songs/u,
  ],
  [
    "an app changed",
    async (iii) =>
      await callNow(iii, updateClient, {
        client_ref: "0123456789abcdef",
        name: "Ours",
        suite: "music",
      }),
    /songs/u,
  ],
  [
    "a sign-in by code",
    async (iii) => await callNow(iii, codeSignIn, { service: "music" }),
    /songs/u,
  ],
  [
    "a sign-in in this tab",
    async (iii) => await callNow(iii, signInTab, { service: "music" }),
    /songs/u,
  ],
  [
    "an account checked",
    async (iii) => await callNow(iii, checkAccount, at),
    /songs/u,
  ],
  [
    "an input taken back",
    async (iii) => await callNow(iii, removeInput, { ...at, input: "pin" }),
    /songs/u,
  ],
  [
    "a website's sign-in checked",
    async (iii) => await callNow(iii, webCheckFn, at),
    /songs/u,
  ],
  [
    "a website's sign-in gone on with",
    async (iii) => await callNow(iii, webContinueFn, at),
    /songs/u,
  ],
  [
    "a website's sign-in ended",
    async (iii) =>
      await callNow(iii, webCancelFn, { ...at, sign_in: "sign-in-1" }),
    /songs/u,
  ],
  [
    "a website's sign-in discarded",
    async (iii) => await callNow(iii, webDiscardFn, at),
    /songs/u,
  ],
  [
    "a phone's next step",
    async (iii) =>
      await callNow(iii, stepsStep, {
        page: "page-0123456789ab",
        service: chat.id,
      }),
    /pocket/u,
  ],
  [
    "a phone checked",
    async (iii) =>
      await callNow(iii, stepsCheck, { account: "main", service: chat.id }),
    /pocket/u,
  ],
  [
    "a phone unlinked",
    async (iii) =>
      await callNow(iii, stepsForget, { account: "main", service: chat.id }),
    /pocket/u,
  ],
  [
    "a phone's new name",
    async (iii) =>
      await callNow(iii, stepsRename, {
        account: "main",
        service: chat.id,
        title: "Work",
      }),
    /pocket/u,
  ],
];

for (const [what, write, old] of WRITES) {
  test(`${what}, right before leaving, is not undone on the next visit`, async () => {
    const engine = await seenOnce();
    const back = await engine.open();
    await until(() => {
      isRead(back);
    });
    const before = engine.client.calls.length;
    // Not answered by the time the page closes.
    void write(engine.client.iii).catch(constVoid);
    await vi.waitFor(() => {
      assert.ok(engine.client.calls.length > before);
    });
    back.unmount();
    engine.hold(LISTS, STEPS);
    const third = await engine.open();
    assert.doesNotMatch(third.text(), old);
  });
}

test("the coding agents are never taken from the last visit", async () => {
  const engine = tab();
  engine.extra.set("connect::mcp-clients::shown", {
    clients: [{ id: "agent-1", label: "Laptop", made: "2026-01-01T00:00:00Z" }],
  });
  const first = await engine.open();
  await first.open("connect-coding-agents");
  await until(() => {
    assert.match(first.text(), /Laptop/u);
  });
  first.unmount();
  engine.hold("connect::mcp-clients::shown");
  const back = await engine.open();
  await back.open("connect-coding-agents");
  assert.doesNotMatch(back.text(), /Laptop/u);
  await click(back.container);
});
