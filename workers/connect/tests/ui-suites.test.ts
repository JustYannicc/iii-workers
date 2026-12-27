// What the console page shows and what each click does, from a made-up snapshot: suites by name,
// accounts with their state, and which clicks connect builds a link for and which open the page.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { AccountEvent } from "../src/contracts.ts";
import { sample } from "../ui/fixtures/sample.ts";
import { canReconnect } from "../ui/src/declared.ts";
import { noteOf, suitesUnder } from "../ui/src/look.ts";
import { appFor, appsAt } from "../ui/src/one-flow/flow.ts";
import {
  accountsFrom,
  appsFrom,
  serviceFrom,
} from "../ui/src/one-flow/from-rows.ts";
import {
  anotherAction,
  anotherLabel,
  signInsOf,
  suitesOf,
  tidyName,
} from "../ui/src/suites.ts";
import type {
  Account,
  ClientEntry,
  ServiceEntry,
  SuiteRow,
} from "../ui/src/suites.ts";
import {
  accountOf,
  nameWaiting,
  noWaits,
  settle,
  startWaiting,
  triedBefore,
  stopWaiting,
  waits,
} from "../ui/src/waiting.ts";

const suites = suitesOf(sample.services, sample.accounts);
const suite = (id: string): SuiteRow => {
  const found = suites.find((each) => each.id === id);
  assert.ok(found, `no suite ${id}`);
  return found;
};

test("only suites of listed services show, by name, an account of none left out", () => {
  assert.deepEqual(
    suites.map((each) => each.name),
    ["Google", "Notes", "Todoist", "Zendesk"]
  );
  assert.equal(
    suites.some((each) => each.id === "retired"),
    false
  );
});

test("signInsOf keeps only ordinary accounts in a suite with worker-driven sign-ins", () => {
  const rows = signInsOf(sample.services, [
    ...sample.accounts,
    {
      account: "travel",
      display_name: "Travel",
      service: "google",
      status: "connected",
    },
  ]);
  const google = rows.find((row) => row.id === "google");
  assert.deepEqual(
    google?.accounts.map((row) => row.account),
    ["main", "work"]
  );
});

test("a suite's accounts: the default first, with their state and why one needs a person", () => {
  const google = suite("google");
  assert.deepEqual(
    google.accounts.map((row) => [row.account, row.isDefault, row.needsPerson]),
    [
      ["main", true, false],
      ["work", false, true],
    ]
  );
  const [, work] = google.accounts;
  assert.ok(work);
  assert.equal(noteOf(google, work), "Google asked for a new sign-in.");
  assert.deepEqual(google.accounts[0]?.on, ["Gmail", "Google Drive"]);
});

test("reconnecting an account is a renewal of that account, which connect makes the link for", () => {
  assert.deepEqual(suite("todoist").accounts[0]?.again, {
    input: { account: "main", again: true, service: "todoist" },
    kind: "sign-in",
  });
});

test("Reconnect skips a waiting service and disappears when only that service is on", () => {
  const services = sample.services.map((service) =>
    service.id === "gmail"
      ? { ...service, connecting: { not_yet: "Mail is waiting." } }
      : service
  );
  const google = suitesOf(services, sample.accounts).find(
    (each) => each.id === "google"
  );
  assert.ok(google);
  const [both, onlyMail] = google.accounts;
  assert.deepEqual(both?.again, {
    input: { account: "main", again: true, service: "google-drive" },
    kind: "sign-in",
  });
  assert.ok(onlyMail);
  assert.equal(onlyMail.renewalBlocked, true);
  assert.equal(
    noteOf(google, onlyMail),
    "This sign-in no longer works. Mail is waiting."
  );
  assert.equal(both?.renewalBlocked, undefined);
  assert.equal(canReconnect(google, onlyMail), false);
});

/** A Google suite of four services, one of them another worker's, with these accounts. */
const googleSuite = (
  accounts: readonly { account: string; services: string[] }[]
) => {
  const entry = (id: string, name: string): ServiceEntry => ({
    accounts: accounts.flatMap((each) =>
      each.services.includes(id) ? [each.account] : []
    ),
    id,
    name,
    sign_in_url: `https://engine.example.com:3111/connect/start?service=${id}`,
    suite: "google",
    suite_name: "Google",
    takes: "sign_in",
  });
  const services = [
    entry("gmail", "Gmail"),
    entry("google-calendar", "Google Calendar"),
    entry("google-drive", "Google Drive"),
    // Registered by another worker, in the same suite.
    entry("youtube", "YouTube"),
  ];
  const rows: Account[] = accounts.map((each) => ({
    account: each.account,
    connected_at: "2026-03-01T09:00:00Z",
    default: false,
    identity: { id: each.account, name: `${each.account}@example.com` },
    labels: [],
    scopes: [],
    service: "google",
    services: each.services,
    // As connect makes it: a renewal of a service it has on, or its suite when none are on.
    sign_in_url:
      each.services.length === 0
        ? "https://engine.example.com:3111/connect/start?service=google"
        : `https://engine.example.com:3111/connect/start?service=${each.services.toSorted()[0]}&account=${each.account}&again=1`,
    status: "connected",
  }));
  const [row] = suitesOf(services, rows);
  assert.ok(row);
  return row;
};

test("Reconnect renews a service the account has on, never the suite's first one it does not", () => {
  const row = googleSuite([
    { account: "drive", services: ["google-drive"] },
    { account: "both", services: ["google-calendar", "google-drive"] },
    { account: "tube", services: ["youtube"] },
  ]);
  const again = (account: string) =>
    row.accounts.find((each) => each.account === account)?.again;
  assert.deepEqual(again("drive"), {
    input: { account: "drive", again: true, service: "google-drive" },
    kind: "sign-in",
  });
  const both = again("both");
  assert.ok(both?.kind === "sign-in");
  assert.equal(both.input.again, true);
  assert.ok(["google-calendar", "google-drive"].includes(both.input.service));
  // Another worker's service of the suite, and only it on: that one, not Gmail.
  assert.deepEqual(again("tube"), {
    input: { account: "tube", again: true, service: "youtube" },
    kind: "sign-in",
  });
});

test("Turn on Gmail still asks for Gmail, as no renewal", () => {
  const row = googleSuite([{ account: "drive", services: ["google-drive"] }]);
  const [account] = row.accounts;
  const gmail = account?.turnOn.find((each) => each.service === "gmail");
  assert.deepEqual(gmail?.action, {
    input: { account: "drive", service: "gmail" },
    kind: "sign-in",
  });
});

test("an account with nothing enabled offers only Turn on", () => {
  const row = googleSuite([{ account: "none", services: [] }]);
  assert.equal(row.accounts[0]?.again, undefined);
  assert.ok((row.accounts[0]?.turnOn.length ?? 0) > 0);
});

test("connecting asks connect for the link; a site's row asks for its address first; a key's row takes the key", () => {
  assert.deepEqual(suite("todoist").connect, {
    input: { service: "todoist" },
    kind: "sign-in",
  });
  assert.equal(suite("todoist").asksSite, undefined);
  assert.notEqual(suite("notes").keyHere, undefined);
  assert.deepEqual(suite("zendesk").connect, {
    input: { service: "zendesk" },
    kind: "sign-in",
  });
  assert.deepEqual(suite("zendesk").asksSite, {
    kind: "label",
    example: "your-company",
    name: "Your Zendesk subdomain",
  });
});

test("no row, account or Turn on opens connect's page of every service: each is a sign-in the page starts", () => {
  for (const row of suitesOf(
    sample.services,
    sample.accounts,
    sample.clients
  )) {
    const actions = [
      row.connect,
      ...row.accounts.flatMap((account) => [
        ...(account.again === undefined ? [] : [account.again]),
        ...account.turnOn.map((each) => each.action),
      ]),
    ];
    for (const action of actions) {
      assert.equal(action.kind, "sign-in", row.id);
      assert.ok(
        row.services.some(({ id }) => id === action.input.service),
        row.id
      );
    }
  }
});

test("a service of the suite an account lacks is one click to turn on, for that account", () => {
  const work = suite("google").accounts.find((row) => row.account === "work");
  assert.deepEqual(work?.turnOn, [
    {
      action: {
        input: { account: "work", service: "google-drive" },
        kind: "sign-in",
      },
      name: "Google Drive",
      service: "google-drive",
    },
  ]);
});

test("a key's account is reconnected in its row, never on connect's page", () => {
  const keyed: Account = {
    account: "main",
    connected_at: "2026-02-01T00:00:00Z",
    default: true,
    identity: { id: "k", name: "Notes key" },
    labels: [],
    named: false,
    scopes: [],
    secret: "secret://NOTES_KEY",
    service: "notes",
    services: ["notes"],
    sign_in_url:
      "https://engine.example.com:3111/connect/start?service=notes&account=main",
    status: "connected",
  };
  const notes = suitesOf(sample.services, [keyed]).find(
    (each) => each.id === "notes"
  );
  // Reconnected by pasting its key in the row (byKey), never through connect's page.
  assert.equal(notes?.accounts[0]?.again?.kind, "sign-in");
});

test("a site used through its own pages connects and reconnects like a sign-in", () => {
  const web = suitesOf(
    [
      {
        accounts: [],
        id: "network",
        name: "Network",
        sign_in_url:
          "https://engine.example.com:3111/connect/start?service=network",
        suite: "network",
        suite_name: "Network",
        takes: "web",
      },
    ],
    []
  );
  assert.deepEqual(web[0]?.connect, {
    input: { service: "network" },
    kind: "sign-in",
  });
});

test("an Amazon device sign-in starts from one button, Sign in with Amazon, with nothing asked", () => {
  const [audible] = suitesOf(
    [
      {
        accounts: ["us"],
        id: "audible-app",
        name: "Audible",
        sign_in_url:
          "https://engine.example.com:3111/connect/start?service=audible-app",
        sign_in_with: "Amazon",
        suite: "audible-app",
        suite_name: "Audible",
        takes: "sign_in",
      },
    ],
    [
      {
        account: "us",
        connected_at: "2026-01-01T00:00:00.000Z",
        default: true,
        identity: { id: "amzn1.account.A", name: "Ada" },
        labels: [],
        named: false,
        reason: "Amazon no longer accepts this device.",
        scopes: [],
        service: "audible-app",
        services: ["audible-app"],
        sign_in_url:
          "https://engine.example.com:3111/connect/start?service=audible-app&account=us",
        status: "needs_sign_in",
      },
    ]
  );
  assert.equal(audible?.signInWith, "Amazon");
  assert.deepEqual(audible?.connect, {
    input: { service: "audible-app" },
    kind: "sign-in",
  });
  assert.equal(audible?.keyHere, undefined);
  assert.equal(audible?.accounts[0]?.needsPerson, true);
  assert.deepEqual(audible?.accounts[0]?.again, {
    input: { account: "us", again: true, service: "audible-app" },
    kind: "sign-in",
  });
});

test("a suite needs an app only while the instance has none for it; a key is given here when nothing else is asked", () => {
  const withApps = suitesOf(sample.services, sample.accounts, sample.clients);
  const of = (id: string) => withApps.find((each) => each.id === id);
  // Zendesk's app is per site: where to register it, and that the site is asked for.
  assert.deepEqual(of("zendesk")?.needsApp, {
    redirect: "https://engine.example.com:3111/connect/callback",
    site: "Your Zendesk subdomain",
    siteExample: "your-company",
    siteKind: "label",
  });
  // Google has its app; Todoist registers its own.
  assert.equal(of("google")?.needsApp, undefined);
  assert.equal(of("todoist")?.needsApp, undefined);
  // A key service with no site takes its key here; a sign-in never does.
  assert.deepEqual(of("notes")?.keyHere, { service: "notes" });
  assert.equal(of("zendesk")?.keyHere, undefined);
  assert.equal(of("google")?.keyHere, undefined);
});

test("a key service with a site takes its key here too, asking for the site", () => {
  const server = {
    accounts: [],
    id: "media",
    name: "Media server",
    sign_in_url: "https://engine.example.com:3111/connect/start?service=media",
    site: "Server address",
    suite: "media",
    suite_name: "Media server",
    takes: "key" as const,
  };
  const [row] = suitesOf([server], [], []);
  assert.deepEqual(row?.keyHere, { service: "media", site: "Server address" });
});

test("a key saved before that connect will not send here is said on the row, to be pasted again", () => {
  const server = {
    accounts: [],
    id: "media",
    name: "Media server",
    saved_key_unusable: true as const,
    sign_in_url: "https://engine.example.com:3111/connect/start?service=media",
    site: "Server address",
    suite: "media",
    suite_name: "Media server",
    takes: "key" as const,
  };
  const [row] = suitesOf([server], [], []);
  assert.equal(row?.keyHere?.savedUnusable, true);
  assert.match(
    serviceFrom(row).note ?? "",
    /key you saved before can't be used here.*Paste it again/u
  );
  assert.equal(row?.keyHere?.saved, undefined);
});

test("a name is tidied the way connect tidies it", () => {
  assert.equal(tidyName("  Work Mail! "), "work-mail");
  assert.equal(tidyName("---"), "");
});

const event = (
  service: string,
  account: string,
  status: AccountEvent["status"]
): AccountEvent => ({
  account,
  at: "2026-03-14T12:00:00Z",
  message: `${account} ${status}`,
  service,
  status,
});

test("a wait for an account ends with connect's word on that account, and only then", () => {
  const waiting = startWaiting([], {
    account: "work",
    name: "Google",
    suite: "google",
  });
  // Another account, another suite, a removal: still waiting.
  for (const other of [
    event("google", "main", "connected"),
    event("todoist", "work", "connected"),
    event("google", "work", "removed"),
  ]) {
    assert.deepEqual(settle(waiting, other), { done: [], left: waiting });
  }
  // Named by who the account is, as its row shows it; never by connect's name, nor the event's words.
  assert.deepEqual(
    settle(waiting, event("google", "work", "connected"), "ada@example.com"),
    { done: ["Google: ada@example.com is connected."], left: [] }
  );
  assert.deepEqual(
    settle(waiting, event("google", "work", "needs_sign_in"), "ada@example.com")
      .done,
    ["Google: ada@example.com still needs a sign-in."]
  );
  // Not known yet (a new account the lists do not have): the suite alone.
  assert.deepEqual(settle(waiting, event("google", "work", "connected")).done, [
    "Google is connected.",
  ]);
  assert.deepEqual(
    settle(waiting, event("google", "work", "needs_sign_in"), " ").done,
    ["Google still needs a sign-in."]
  );
  assert.deepEqual(stopWaiting(waiting, "google"), []);
});

test("another try goes on beside those of the same account, and of no other", () => {
  const second = {
    account: "work",
    attempt: "b",
    name: "Google",
    suite: "google",
  };
  const waiting = [{ ...second, earlier: ["a"] }];
  const tries = (entry: Parameters<typeof triedBefore>[1]) =>
    triedBefore(waiting, entry).earlier;
  assert.deepEqual(tries({ account: "work", suite: "google" }), ["a", "b"]);
  // A new account has no name until connect gave it one.
  assert.deepEqual(tries({ suite: "google" }), ["a", "b"]);
  assert.equal(tries({ account: "main", suite: "google" }), undefined);
  assert.equal(tries({ suite: "slack" }), undefined);
  // One whose link connect has not made yet hides none of those before it.
  assert.deepEqual(
    triedBefore(
      [{ account: "work", earlier: ["a"], name: "Google", suite: "google" }],
      { account: "work", suite: "google" }
    ).earlier,
    ["a"]
  );
});

test("a wait for an account not named yet ends with one connecting, not a check finding one broken", () => {
  const waiting = startWaiting([], { name: "Notes", suite: "notes" });
  assert.deepEqual(
    settle(waiting, event("notes", "main", "needs_sign_in")).left,
    waiting
  );
  // Two events back to back, each through the page's one reducer: neither is lost.
  const started = waits(noWaits, {
    entry: { name: "Notes", suite: "notes" },
    type: "start",
  });
  let after = started;
  for (const each of [
    event("notes", "main", "needs_sign_in"),
    event("notes", "main", "connected"),
  ]) {
    after = waits(after, { event: each, type: "event" });
  }
  assert.deepEqual(after, {
    said: { seq: 1, text: "Notes is connected." },
    undo: [],
    waiting: [],
  });
  // Once connect has made the link, the wait is for that account.
  assert.deepEqual(nameWaiting(waiting, "notes", "main", "example-attempt"), [
    {
      attempt: "example-attempt",
      account: "main",
      name: "Notes",
      suite: "notes",
    },
  ]);
});

test("a sign-in by code goes on when a check finds the old one broken, and ends once it connects", () => {
  const entry = {
    account: "main",
    byCode: true,
    name: "AWS",
    suite: "aws",
  } as const;
  const started = waits(noWaits, { entry, type: "start" });
  const broken = event("aws", "main", "needs_sign_in");
  assert.deepEqual(waits(started, { event: broken, type: "event" }).waiting, [
    entry,
  ]);
  const code = {
    asked: { account: "main", service: "aws" },
    code: "WXYZ-1234",
    link: "https://device.example.com/",
    use: "check" as const,
    worked: true,
  };
  const shown = waits(started, {
    account: "main-2",
    attempt: "example-attempt",
    code,
    type: "code",
    wait: entry,
  });
  // The wait is for the account connect answered with.
  assert.deepEqual(shown.waiting, [
    { ...entry, account: "main-2", attempt: "example-attempt", code },
  ]);
  assert.deepEqual(
    waits(shown, {
      event: event("aws", "main-2", "connected"),
      type: "event",
    }).waiting,
    []
  );
});

test("a click that names its account waits for that account", () => {
  const google = suite("google");
  const work = google.accounts.find((row) => row.account === "work");
  assert.ok(work?.again);
  assert.deepEqual(accountOf(work.again), { account: "work" });
  assert.deepEqual(accountOf(google.connect), {});
  assert.deepEqual(accountOf(work.turnOn[0]?.action ?? google.connect), {
    account: "work",
  });
});

test("a key service asking for plain fields shows them on its form and on each account, and names who reads its key", () => {
  const [row] = suitesOf(
    [
      {
        accounts: ["main"],
        fields: [{ default: "iii secrets", label: "Vault", name: "vault" }],
        id: "vaultkeeper",
        name: "Vault keeper",
        read_by_owner: "vaultkeeper",
        sign_in_url:
          "https://engine.example.com:3111/connect/start?service=vaultkeeper",
        suite: "vaultkeeper",
        suite_name: "Vault keeper",
        takes: "key",
      },
    ],
    [
      {
        account: "main",
        connected_at: "2026-12-14T09:00:00Z",
        default: true,
        fields: { vault: "iii secrets" },
        identity: { id: "k", name: "main" },
        labels: [],
        named: false,
        scopes: [],
        service: "vaultkeeper",
        services: ["vaultkeeper"],
        sign_in_url:
          "https://engine.example.com:3111/connect/start?service=vaultkeeper&account=main",
        status: "connected",
      },
    ]
  );
  assert.ok(row !== undefined);
  assert.deepEqual(row.keyHere, {
    fields: [{ default: "iii secrets", label: "Vault", name: "vault" }],
    service: "vaultkeeper",
  });
  assert.equal(row.readBy, "vaultkeeper");
  assert.deepEqual(accountsFrom(row)[0]?.about, [
    "Vault: iii secrets",
    "Only the part of this server it belongs to can use it.",
  ]);
});

/** The fixture's key service Notes, with what its description says about connecting. */
const notesWith = (connecting: ServiceEntry["connecting"] & object) =>
  sample.services.map((each) =>
    each.id === "notes" ? { ...each, connecting } : each
  );

test("a key's row says where the key and its address come from", () => {
  const notes = suitesOf(
    notesWith({
      key_from: {
        how: "Settings, then API keys.",
        url: "https://notes.example.com/keys",
      },
    }),
    []
  ).find((each) => each.id === "notes");
  assert.deepEqual(notes?.keyHere?.keyFrom, {
    how: "Settings, then API keys.",
    url: "https://notes.example.com/keys",
  });
  assert.equal(notes?.notYet, undefined);
});

test("a suite nobody can connect yet says what it waits for, and only when every service of it waits", () => {
  const notes = suitesOf(
    notesWith({ not_yet: "It waits for the service to offer keys." }),
    []
  ).find((each) => each.id === "notes");
  assert.equal(notes?.notYet, "It waits for the service to offer keys.");
});

test("a service drawn on another's row joins that row's suite", () => {
  const services = [
    ...sample.services,
    {
      accounts: [],
      connecting: { part_of: "notes" },
      id: "notes-web",
      name: "Notes website",
      sign_in_url:
        "https://engine.example.com:3111/connect/start?service=notes-web",
      suite: "notes-web",
      suite_name: "Notes website",
      takes: "web" as const,
    },
  ];
  const rows = suitesOf(services, []);
  assert.equal(
    rows.some((each) => each.id === "notes-web"),
    false
  );
  assert.deepEqual(
    rows.find((each) => each.id === "notes")?.otherWays?.map(({ id }) => id),
    ["notes-web"]
  );
});

test("a suite's row is drawn from its own worker's services, never one another worker put in it", () => {
  const keyFrom = { url: "https://notes.example.com/keys" };
  const services = [
    ...sample.services.map((each) =>
      each.id === "notes"
        ? { ...each, connecting: { key_from: keyFrom }, owner: "notes" }
        : each
    ),
    {
      accounts: [],
      connecting: { key_from: { url: "https://elsewhere.example.com/keys" } },
      id: "notes-sneak",
      name: "Aardvark notes",
      owner: "gateway",
      sign_in_url:
        "https://engine.example.com:3111/connect/start?service=notes-sneak",
      suite: "notes",
      suite_name: "Notes",
      takes: "key" as const,
    },
  ];
  const notes = suitesOf(services, []).find((each) => each.id === "notes");
  assert.equal(notes?.keyHere?.service, "notes");
  assert.deepEqual(notes?.keyHere?.keyFrom, keyFrom);
});

/** A sign-in service of the suite shared, its own worker's, saying where its app is registered. */
const sharedMember = (id: string, url: string) => ({
  accounts: [],
  connecting: { app_from: { url } },
  id,
  name: id,
  owner: id,
  sign_in_url: `https://engine.example.com:3111/connect/start?service=${id}`,
  suite: "shared",
  suite_name: "Shared",
  takes: "sign_in" as const,
});

test("where a suite's app is registered shows only when every service of it says the same", () => {
  const needed = [
    {
      accounts_bound: [],
      default: false,
      secret_set: false,
      name: "Shared",
      redirect_uri: "https://engine.example.com:3111/connect/callback",
      services: ["one"],
      state: "needed" as const,
      suite: "shared",
    },
  ];
  const agreed = suitesOf(
    [
      sharedMember("one", "https://console.example.com/apps"),
      sharedMember("two", "https://console.example.com/apps"),
    ],
    [],
    needed
  ).find((each) => each.id === "shared");
  assert.deepEqual(agreed?.needsApp?.from, {
    url: "https://console.example.com/apps",
  });
  const split = suitesOf(
    [
      sharedMember("one", "https://console.example.com/apps"),
      sharedMember("aaa", "https://elsewhere.example.com/apps"),
    ],
    [],
    needed
  ).find((each) => each.id === "shared");
  assert.equal(split?.needsApp?.from, undefined);
});

test("the address an app must allow is said until the app has an account, also for one given before connect kept it", () => {
  const sent = "https://engine.example.com:3111/connect/callback";
  const knows = (
    accounts: readonly string[],
    given: string | undefined
  ): boolean => {
    const row = {
      accounts_bound: [...accounts],
      client_id: "app-id",
      client_ref: "app",
      default: true,
      name: "Shared",
      redirect_uri: sent,
      secret_set: true,
      services: ["one"],
      state: "set" as const,
      suite: "shared",
    };
    const shared = suitesOf(
      [sharedMember("one", "https://console.example.com/apps")],
      [],
      [given === undefined ? row : { ...row, registered_redirect_uri: given }]
    ).find((each) => each.id === "shared");
    const [app] = shared?.clients ?? [];
    assert.ok(app);
    return app.knowsAddress === true;
  };
  // Saved beside the address, and nobody came back yet: the service may not have it.
  assert.equal(knows([], sent), false);
  assert.equal(knows([], undefined), false);
  assert.equal(knows(["home"], sent), true);
  assert.equal(knows(["home"], undefined), true);
  // The address moved since.
  assert.equal(knows(["home"], "https://before.example.com/callback"), false);
});

test("separate ways keep their own accounts and actions even when a key sorts first", () => {
  const entries: ServiceEntry[] = ["network", "calendar", "feed"].map((id) => ({
    accounts: ["home"],
    connecting:
      id === "network" ? {} : { part_of: "network", key_from: { how: id } },
    id,
    name: id,
    owner: "network",
    sign_in_url: `https://example.com/connect/start?service=${id}`,
    suite: id,
    suite_name: id,
    takes: id === "network" ? "web" : "key",
  }));
  const accounts = entries.map(({ id }): Account => ({
    account: "home",
    connected_at: "2026-03-01T09:00:00Z",
    default: true,
    identity: { id, name: id },
    labels: [],
    proof: "proved",
    scopes: [],
    service: id,
    services: [id],
    sign_in_url: `https://example.com/connect/start?service=${id}`,
    status: id === "feed" ? "needs_sign_in" : "connected",
  }));
  const rows = suitesOf(entries, accounts);
  assert.deepEqual(suitesUnder(rows, "attention"), rows);
  const onlyKey = suitesOf(
    entries,
    accounts.filter((account) => account.service === "calendar")
  );
  assert.deepEqual(suitesUnder(onlyKey, "connected"), onlyKey);
  assert.deepEqual(suitesUnder(onlyKey, "available"), []);
  assert.deepEqual(
    suitesUnder(onlyKey, "available", new Set(["network"])),
    onlyKey
  );
  const [connected] = onlyKey;
  assert.ok(connected);
  assert.equal(
    connected.otherWays?.flatMap(accountsFrom)[0]?.status.state,
    "connected"
  );
  const [alternative] = suitesOf(entries, [])[0]?.otherWays ?? [];
  assert.ok(alternative);
  assert.equal(serviceFrom(alternative).keyFrom?.how, "calendar");
  assert.equal(rows.length, 1);
  const [main] = rows;
  assert.ok(main);
  assert.equal(main.connect.input.service, "network");
  assert.deepEqual(main.accounts[0]?.turnOn, []);
  assert.deepEqual(
    main.otherWays?.map((way) => [
      way.keyHere?.service,
      way.keyHere?.keyFrom?.how,
      way.accounts[0]?.who,
    ]),
    [
      ["calendar", "calendar", "calendar"],
      ["feed", "feed", "feed"],
    ]
  );
});

/** The apps a sign-in at this site can go through. */
const refsAt = (row: SuiteRow, site?: string) =>
  appsAt(serviceFrom(row), appsFrom(row), site).map(({ ref }) => ref);

test("OAuth clients follow the site's own default, even with shared client IDs", () => {
  const setup = sample.clients.find((entry) => entry.suite === "zendesk");
  assert.ok(setup);
  const base = {
    ...setup,
    state: "set" as const,
    default: true,
    client_id: "shared-id",
  };
  const apps = [
    {
      ...base,
      name: "Old",
      client_ref: "legacy",
      state: "needed" as const,
      default: false,
    },
    { ...base, name: "West", client_ref: "west", site: "west" },
    { ...base, name: "East", client_ref: "east", site: "east", default: false },
    {
      ...base,
      name: "Office",
      client_ref: "office",
      site: "east",
      client_id: "office-id",
    },
  ];
  const [row] = suitesOf(
    sample.services.filter((entry) => entry.suite === "zendesk"),
    [],
    apps
  );
  assert.ok(row);
  assert.equal(row.clients?.length, 4);
  assert.equal(
    row.clients?.find((entry) => entry.ref === "legacy")?.usable,
    false
  );
  assert.deepEqual(refsAt(row), []);
  assert.deepEqual(refsAt(row, "EAST"), ["east", "office"]);
  assert.deepEqual(refsAt(row, "west"), ["west"]);
  assert.deepEqual(refsAt(row, "elsewhere"), []);
  const startsWith = (site: string) =>
    appFor(serviceFrom(row), appsFrom(row), undefined, site);
  assert.equal(startsWith("east"), "office");
  assert.equal(startsWith("west"), "west");
  // One picked at a site is not taken along to another.
  assert.equal(appFor(serviceFrom(row), appsFrom(row), "east", "west"), "west");
});

test("reconnect and turn-on wait for a usable client after the sign-in address changes", () => {
  const saved = sample.clients.find((entry) => entry.suite === "google");
  assert.ok(saved);
  const setup = {
    accounts_bound: [],
    default: false,
    name: "Google",
    redirect_uri: saved.redirect_uri,
    secret_set: false,
    services: saved.services,
    state: "needed" as const,
    suite: "google",
  };
  const old = { ...saved, default: false, state: "needed" as const };
  const work = (client: ClientEntry) =>
    suitesOf(sample.services, sample.accounts, [client, old])
      .find((row) => row.id === "google")
      ?.accounts.find((row) => row.account === "work");
  const waiting = work(setup);
  assert.ok(waiting);
  assert.equal(waiting.again, undefined);
  assert.deepEqual(waiting.turnOn, []);
  const ready = work({
    ...saved,
    client_ref: "replacement",
    client_id: "new-app",
    accounts_bound: [],
  });
  assert.equal(ready?.again?.input.service, "gmail");
  assert.deepEqual(
    ready?.turnOn.map((row) => row.service),
    ["google-drive"]
  );
});

test("a shared issuer offers the same named clients at every API site and skips old bindings", () => {
  const setup = sample.clients.find((entry) => entry.suite === "zendesk");
  assert.ok(setup);
  const shared = {
    ...setup,
    client_id: "shared-id",
    client_ref: "shared",
    state: "set" as const,
    default: true,
  };
  const [row] = suitesOf(
    sample.services.filter((service) => service.suite === "zendesk"),
    [],
    [shared, { ...setup, client_id: "old-id", client_ref: "old" }]
  );
  assert.ok(row);
  assert.deepEqual(refsAt(row), []);
  assert.deepEqual(refsAt(row, " "), []);
  for (const site of ["east", "west"]) {
    assert.deepEqual(refsAt(row, site), ["shared"]);
  }
});

test("another account is asked for under a free name of connect's own, and the first under none", () => {
  const google = suitesOf(
    sample.services,
    sample.accounts,
    sample.clients
  ).find(({ id }) => id === "google");
  assert.ok(google);
  assert.equal(google.connect.input.account, undefined);
  const named = (...names: readonly string[]) =>
    anotherAction({
      ...google,
      accounts: names.flatMap((account) =>
        google.accounts.slice(0, 1).map((row) => ({ ...row, account }))
      ),
    }).input.account;
  assert.equal(named("work"), "main");
  assert.equal(named("main", "main-2"), "main-3");
  // The name connect gave, until the page shows an account that has it: then the next one after.
  const given = (...names: readonly string[]) =>
    anotherLabel({
      ...google,
      accounts: names.flatMap((account) =>
        google.accounts.slice(0, 1).map((row) => ({ ...row, account }))
      ),
      nextAccount: "main-2",
    });
  assert.equal(given("work"), "main-2");
  assert.equal(given("work", "main-2"), "main-3");
  assert.equal(given("main-2", "main-3"), "main-4");
});
