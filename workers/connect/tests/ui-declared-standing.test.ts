// Where a declared row stands for the person, and what it says: the Services card counts Kept,
// Given and Connected as connected and files every row under exactly one tab by whether it still
// needs the person, in every state; each sentence says what its badge does not; a day from another
// year says its year; a key given once reads the lists again; and a copy of one name offers both
// another account and a replacement key.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test, vi } from "vitest";

import {
  declaredAccountLine,
  declaredLines,
  declaredStanding,
  lostBySwitch,
  startReplacing,
  waitsOnKey,
} from "../ui/src/declared.ts";
import type { Standing } from "../ui/src/declared.ts";
import {
  accountLook,
  suiteLook,
  needsAttention,
  reconnectPlace,
  suitesUnder,
} from "../ui/src/look.ts";
import { nextStep, rowOffers } from "../ui/src/next-step.ts";
import { serviceRows } from "../ui/src/service-list.ts";
import { linkKeyHere, pastedOnce, shown, snapshot } from "../ui/src/state.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type {
  AccountRow,
  Action,
  DeclaredRow,
  ServiceEntry,
  SuiteRow,
} from "../ui/src/suites.ts";
import { countsOf, servicesLine, tabsOf } from "../ui/src/tally.ts";
import { keyAccount, service } from "./service-answers.ts";

const ACCOUNT: AccountRow = {
  account: "example-com",
  again: { input: { service: "dns" }, kind: "sign-in" },
  details: [],
  inputs: [],
  isDefault: true,
  labels: [],
  named: false,
  needsPerson: false,
  on: ["DNS"],
  turnOn: [],
  who: "example.com",
};

const row = (
  declared: DeclaredRow,
  accounts: readonly AccountRow[] = [],
  name = "DNS"
): SuiteRow => ({
  accounts,
  canName: false,
  connect: { input: { service: "dns" }, kind: "sign-in" },
  declared,
  id: name.toLowerCase().replaceAll(" ", "-"),
  keyHere: { service: name.toLowerCase().replaceAll(" ", "-") },
  name,
  services: [{ id: "dns", name: "DNS" }],
  takes: "key",
});

const KEY: DeclaredRow = {
  keptElsewhere: false,
  kind: "key",
  owner: "running",
  readers: "owner",
};
const KEPT: DeclaredRow = { ...KEY, oneCopy: true, readers: "none" };
const ONCE: DeclaredRow = { ...KEY, kind: "one_time" };
const GIVEN_AT = "2026-12-19T12:00:00.000Z";

/** Every state a declared row is drawn in, with where it stands for the person. */
const STATES: readonly (readonly [string, SuiteRow, Standing])[] = [
  ["one_time, not given yet", row(ONCE), "available"],
  ["one_time, given", row({ ...ONCE, givenAt: GIVEN_AT }), "done"],
  [
    "one_time, given, its worker stopped",
    row({ ...ONCE, givenAt: GIVEN_AT, owner: "not_running" }),
    "done",
  ],
  [
    "one_time, not given, its worker not known to run",
    row({ ...ONCE, owner: "unknown" }),
    "available",
  ],
  [
    "one_time, a key kept by hand where it goes",
    row({ ...ONCE, keptElsewhere: true }),
    "available",
  ],
  ["key, no account yet", row(KEY), "available"],
  ["key, connected", row(KEY, [ACCOUNT]), "done"],
  ["kept", row(KEPT, [ACCOUNT]), "done"],
  [
    "default saved but the copy has not switched",
    row(KEPT, [{ ...ACCOUNT, deliveryPending: true }]),
    "attention",
  ],
  [
    "kept, its worker stopped",
    row({ ...KEY, owner: "not_running" }, [ACCOUNT]),
    "done",
  ],
  [
    "key, its worker not known to run, no account",
    row({ ...KEY, owner: "unknown" }),
    "available",
  ],
  [
    "needs sign-in",
    row(KEPT, [{ ...ACCOUNT, needsPerson: true }]),
    "attention",
  ],
  [
    "not in use yet: its copy waits on a key kept elsewhere",
    row(KEY, [{ ...ACCOUNT, keptElsewhere: true }]),
    "attention",
  ],
  [
    "not in use yet: signed in somewhere other than this page",
    row(KEY, [{ ...ACCOUNT, signInAgain: true }]),
    "attention",
  ],
  [
    "held, with its key in",
    row({ ...KEPT, held: true }, [ACCOUNT]),
    "attention",
  ],
  ["held, a key given once", row({ ...ONCE, held: true }), "attention"],
  [
    "a sign-in that waits for an app nobody gave yet",
    {
      ...row({ ...KEY, readers: "owner" }),
      needsApp: { redirect: "https://engine.example.com/connect/callback" },
    },
    "attention",
  ],
  [
    "a key kept by hand that this page may not read, its worker stopped",
    row({ ...ONCE, keptUnreadable: true, owner: "not_running" }),
    "attention",
  ],
  [
    "a key given once where the store could not say what is kept",
    row({ ...ONCE, keptUnknown: true }),
    "available",
  ],
  [
    "a key kept by hand that this page may not read, a key given once",
    row({ ...ONCE, keptUnreadable: true }),
    "attention",
  ],
  [
    "a key kept by hand that this page may not read, a token",
    row({ ...KEPT, keptUnreadable: true }),
    "attention",
  ],
];

const TAB_OF: Readonly<
  Record<Standing, "connected" | "attention" | "available">
> = { attention: "attention", available: "available", done: "connected" };

test("a pending switch that needs sign-in asks the person to reconnect", () => {
  const pending = {
    ...ACCOUNT,
    deliveryPending: true,
    needsPerson: true,
  } as const;
  const line = declaredAccountLine(row(KEPT, [pending]), pending);
  assert.match(line ?? "", /Reconnect/u);
  assert.doesNotMatch(line ?? "", /next check/u);
});

test("every declared row stands under exactly one tab, by whether it still needs the person, never by its badge", () => {
  for (const [name, suite, standing] of STATES) {
    assert.equal(declaredStanding(suite), standing, name);
    const under = (["connected", "attention", "available"] as const).filter(
      (tab) => suitesUnder([suite], tab).length === 1
    );
    assert.deepEqual(under, [TAB_OF[standing]], name);
    assert.equal(needsAttention(suite), standing === "attention", name);
    assert.deepEqual(suitesUnder([suite], "all"), [suite], name);
  }
});

test("the Services card counts Kept and Given as connected, and each tab's number is its rows", () => {
  const kept = row(KEPT, [ACCOUNT], "Cloudflare DNS");
  const given = row({ ...ONCE, givenAt: GIVEN_AT }, [], "Home exit node");
  assert.equal(
    servicesLine(countsOf(tabsOf(serviceRows([kept, given], [])))),
    "2 of 2 connected."
  );
  const fresh = row(KEPT, [], "Cloudflare DNS");
  const notGiven = row(ONCE, [], "Home exit node");
  assert.deepEqual(countsOf(tabsOf(serviceRows([fresh, notGiven], []))), {
    all: 2,
    attention: 0,
    available: 2,
    connected: 0,
  });
  assert.equal(
    servicesLine(countsOf(tabsOf(serviceRows([fresh, notGiven], [])))),
    "0 of 2 connected."
  );
  const suites = STATES.map(([name, suite]) => ({ ...suite, name }));
  const wanted = (standing: Standing) =>
    STATES.filter((state) => state[2] === standing).length;
  assert.deepEqual(countsOf(tabsOf(serviceRows(suites, []))), {
    all: STATES.length,
    attention: wanted("attention"),
    available: wanted("available"),
    connected: wanted("done"),
  });
  assert.equal(
    servicesLine(countsOf(tabsOf(serviceRows(suites, [])))),
    `${wanted("done")} of ${STATES.length} connected, ${wanted("attention")} need attention.`
  );
  assert.equal(
    servicesLine({ all: 3, attention: 1, available: 0, connected: 2 }),
    "2 of 3 connected, 1 needs attention."
  );
});

test("each sentence says what its badge does not: Not given yet and Can't check are said once", () => {
  assert.deepEqual(declaredLines(row(ONCE, [], "Home exit node")), [
    "Paste the key to give it to Home exit node.",
  ]);
  assert.deepEqual(
    declaredLines(row({ ...KEY, owner: "not_running" }, [ACCOUNT])),
    [
      "The part of the server that uses this isn't running right now. This comes back by itself once it runs.",
    ]
  );
  assert.deepEqual(declaredLines(row({ ...KEY, owner: "unknown" })), [
    "The server didn't say whether the part that uses this is running. Look again in a moment.",
  ]);
  for (const [name, suite] of STATES) {
    for (const line of declaredLines(suite)) {
      assert.doesNotMatch(line, /^(?:Not given yet|Can't check)/u, name);
    }
  }
});

test("a copy nothing in iii reads says it is kept for the server's own setup, never where", () => {
  assert.deepEqual(declaredLines(row(KEPT, [ACCOUNT])), [
    "Kept for the server's own setup to use; nothing on this page uses it.",
  ]);
  for (const line of declaredLines(row(KEPT, [ACCOUNT]))) {
    assert.doesNotMatch(line, /on this server|outside iii|1Password|store/iu);
  }
});

test("a key given on 30 December says its year when read on 3 January, and not when read that December", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const given = row(
    { ...ONCE, givenAt: "2026-12-30T12:00:00.000Z" },
    [],
    "Home exit node"
  );
  vi.setSystemTime(new Date("2027-01-03T09:00:00.000Z"));
  assert.deepEqual(declaredLines(given), [
    "Given to Home exit node on 30 December 2026.",
  ]);
  vi.setSystemTime(new Date("2026-12-31T09:00:00.000Z"));
  assert.deepEqual(declaredLines(given), [
    "Given to Home exit node on 30 December.",
  ]);
});

test("a key given once reads the lists again: connect raises nothing the page hears for it", async () => {
  const console = fakeConsole((functionId) => {
    switch (functionId) {
      case "connect::accounts::link-new-key": {
        return { given_at: GIVEN_AT, service: "home-exit-node" };
      }
      case "connect::services::list": {
        return { services: [] };
      }
      case "connect::accounts::list": {
        return { accounts: [] };
      }
      case "connect::clients::list": {
        return { clients: [] };
      }
      default: {
        throw new Error(`not connect's: ${functionId}`);
      }
    }
  });
  const registry = console.registry();
  registry.mount(shown);
  await Effect.runPromise(AtomRegistry.getResult(registry, snapshot));
  const reads = () =>
    console.calls.filter(
      ({ functionId }) => functionId === "connect::services::list"
    ).length;
  assert.equal(reads(), 1);
  const exitNode = row(ONCE, [], "Home exit node");
  registry.set(linkKeyHere, {
    key: pastedOnce("tskey-auth-made-up-0000"),
    service: exitNode.id,
    suite: exitNode,
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
  );
  await Effect.runPromise(
    AtomRegistry.getResult(registry, snapshot, { suspendOnWaiting: true })
  );
  assert.equal(reads(), 2);
});

test("a copy of one name offers another account and keeps Replace key on each account", () => {
  const kept = row(KEPT, [ACCOUNT]);
  assert.equal(rowOffers(kept), "another");
  assert.deepEqual(reconnectPlace(kept, ACCOUNT), {
    byKey: false,
    inMenu: false,
    onRow: false,
    replaceKey: true,
  });
  // Connected as well as Kept.
  assert.equal(
    reconnectPlace(row({ ...KEY, oneCopy: true }, [ACCOUNT]), ACCOUNT)
      .replaceKey,
    true
  );
  // A copy per account keeps another account, and Replace key too: a key's account has no
  // sign-in to reconnect with, in its menu or anywhere.
  const perAccount = row(KEY, [ACCOUNT]);
  assert.equal(rowOffers(perAccount), "another");
  assert.deepEqual(reconnectPlace(perAccount, ACCOUNT), {
    byKey: false,
    inMenu: false,
    onRow: false,
    replaceKey: true,
  });
  // Not while it needs the person (Reconnect on the row pastes its key), nor when it is held.
  const failed = { ...ACCOUNT, needsPerson: true };
  assert.deepEqual(reconnectPlace(row(KEPT, [failed]), failed), {
    byKey: true,
    inMenu: false,
    onRow: false,
    replaceKey: false,
  });
  assert.equal(
    reconnectPlace(row({ ...KEPT, held: true }, [ACCOUNT]), ACCOUNT).replaceKey,
    false
  );
  // A sign-in's row has no key to replace.
  const { keyHere: _key, ...signsIn } = kept;
  assert.equal(reconnectPlace(signsIn, ACCOUNT).replaceKey, false);
});

test("Replace key sends the key for its account, so connect keeps it there rather than naming one anew", async () => {
  const console = fakeConsole(() => ({
    account: "example-com",
    connected_at: GIVEN_AT,
    default: true,
    identity: { id: "zone-1", name: "example.com" },
    labels: [],
    service: "dns",
    services: ["dns"],
    status: "connected",
  }));
  const registry = console.registry();
  const kept = row(KEPT, [ACCOUNT]);
  registry.set(linkKeyHere, {
    account: ACCOUNT.account,
    key: pastedOnce("made-up-key-0002"),
    service: kept.id,
    suite: kept,
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
  );
  assert.deepEqual(
    console.calls.filter(
      ({ functionId }) => functionId === "connect::accounts::link-new-key"
    ),
    [
      {
        functionId: "connect::accounts::link-new-key",
        payload: {
          account: "example-com",
          key: "made-up-key-0002",
          service: "dns",
        },
      },
    ]
  );
});

test("a key kept where the copy goes that this page may not read says so and what has to happen, and offers no paste", () => {
  for (const declared of [
    { ...ONCE, keptUnreadable: true as const },
    { ...KEPT, keptUnreadable: true as const },
  ]) {
    const suite = row(declared, [], "Home exit node");
    assert.deepEqual(declaredLines(suite), [
      "A key for this is already kept on this server, and this page can't replace it. Remove it on the server first, then paste the key here.",
    ]);
    assert.deepEqual(suiteLook(suite), {
      label: "Already kept",
      status: "error",
    });
    assert.equal(rowOffers(suite), "none");
    assert.equal(nextStep(suite), null);
  }
});

test("a key kept where the copy goes that this page may not read wins over a stopped or unknown worker, in one line; a store that could not say is said as that, with the paste still offered", () => {
  for (const owner of ["not_running", "unknown"] as const) {
    const suite = row({ ...ONCE, keptUnreadable: true, owner });
    assert.deepEqual(suiteLook(suite), {
      label: "Already kept",
      status: "error",
    });
    assert.deepEqual(declaredLines(suite), [
      "A key for this is already kept on this server, and this page can't replace it. Remove it on the server first, then paste the key here.",
    ]);
  }
  const unknown = row({ ...ONCE, keptUnknown: true }, [], "Home exit node");
  assert.deepEqual(declaredLines(unknown), [
    "This page couldn't check whether a key for this is already kept on this server. A paste is tried as usual; look again in a moment.",
    "Paste the key to give it to Home exit node.",
  ]);
  assert.equal(rowOffers(unknown), "first");
});

test("an account's row offers nothing connect would refuse: Already kept and held offer nothing; a stopped worker or a store that could not say still offers Replace key", () => {
  const nothing = {
    byKey: false,
    inMenu: false,
    onRow: false,
    replaceKey: false,
  };
  for (const declared of [
    { ...KEPT, keptUnreadable: true as const },
    { ...KEPT, held: true as const },
  ]) {
    assert.deepEqual(
      reconnectPlace(row(declared, [ACCOUNT]), ACCOUNT),
      nothing
    );
  }
  for (const declared of [
    { ...KEPT, owner: "not_running" as const },
    { ...KEPT, owner: "unknown" as const },
    { ...KEPT, keptUnknown: true as const },
  ]) {
    assert.equal(
      reconnectPlace(row(declared, [ACCOUNT]), ACCOUNT).replaceKey,
      true
    );
  }
});

test("a sole account whose copy is not confirmed never reads as connected on its service", () => {
  const pending = row(KEY, [{ ...ACCOUNT, deliveryPending: true }]);
  assert.deepEqual(suiteLook(pending), {
    label: "Not in use yet",
    status: "error",
  });
});

test("a pending switch says what the person has to do when no check can finish it", () => {
  const declared = {
    kind: "key",
    one_copy: true,
    owner: "running",
    readers: "owner",
  } as const;
  const mail = { ...service("mail", "Mail", "sign_in"), suite: "acme" };
  const files = { ...service("files", "Files", "sign_in"), suite: "acme" };
  const account = {
    ...keyAccount("acme", "home"),
    delivery_pending: true as const,
    services: ["mail"],
  };
  // The only copy is of a service the account has not turned on.
  const [off] = suitesOf([mail, { ...files, declared }], [account]);
  assert.deepEqual(off?.accounts[0]?.switchNeeds, ["Files"]);
  const [on] = suitesOf(
    [mail, { ...files, declared }],
    [{ ...account, services: ["files", "mail"] }]
  );
  assert.equal(on?.accounts[0]?.switchNeeds, undefined);
  const [pending] = off?.accounts ?? [];
  assert.ok(off !== undefined && pending !== undefined);
  assert.match(
    declaredAccountLine(off, pending) ?? "",
    /^Turn on Files for this account to finish the switch\./u
  );
  // A later service of the sign-in waits for the person's Allow.
  const url = "https://connect.example.com/connect/deliver?service=mail";
  const [review] = suitesOf(
    [
      { ...files, declared },
      {
        ...mail,
        declared: { ...declared, review_accounts: [{ account: "home", url }] },
      },
    ],
    [{ ...account, services: ["files", "mail"] }]
  );
  assert.deepEqual(review?.accounts[0]?.review, { url });
});

const COPIED = {
  kind: "key",
  one_copy: true,
  owner: "running",
  readers: "owner",
} as const;
const BLOCKED = { ...COPIED, kept_elsewhere_accounts: ["home"] };
/** One sign-in's services, each with a copy of one name, drawn from Files. */
const acme = (
  takes: "key" | "sign_in",
  copied: Readonly<Record<string, ServiceEntry["declared"]>>,
  services: readonly string[] = ["files", "mail"]
) => {
  const [suite] = suitesOf(
    ["Files", "Mail", "Notes"].map((name): ServiceEntry => {
      const plain = {
        ...service(name.toLowerCase(), name, takes),
        suite: "acme",
      };
      const declared = copied[name];
      return declared === undefined ? plain : { ...plain, declared };
    }),
    [
      { ...keyAccount("acme", "home"), delivery_pending: true, services },
      { ...keyAccount("acme", "work"), default: false, services },
    ]
  );
  assert.ok(suite !== undefined);
  const home = suite.accounts.find((each) => each.account === "home");
  assert.ok(home !== undefined);
  return { home, suite };
};
const CANNOT_REPLACE =
  /^A key for Mail is already kept on this server, and this page can't replace it\./u;

test("a sign-in replaces the key kept elsewhere of the very service it blocks, and asks for no other", async () => {
  const { home, suite } = acme("sign_in", { Files: COPIED, Mail: BLOCKED });
  assert.equal(home.keptElsewhere, true);
  assert.equal(home.again?.input.service, "mail");
  assert.equal(waitsOnKey(suite, "home", "mail"), true);
  assert.equal(waitsOnKey(suite, "home", "files"), false);
  // Another account of the sign-in waits on neither.
  assert.equal(waitsOnKey(suite, "work", "mail"), false);
  const asked: string[] = [];
  const consented: (readonly [string | undefined, string])[] = [];
  const started: Action[] = [];
  const start = async (action: Action | undefined) => {
    assert.ok(action !== undefined);
    await startReplacing(
      suite,
      action,
      true,
      async () => {
        asked.push(action.input.service);
        return await Promise.resolve(true);
      },
      async (account, at) => {
        consented.push([account, at]);
        return await Promise.resolve("consent");
      },
      (sent) => {
        started.push(sent);
      }
    );
  };
  await start(home.again);
  await start(home.turnOn.find((each) => each.service === "notes")?.action);
  assert.deepEqual(asked, ["mail"]);
  // The consent is for the very account and service that sign-in is for.
  assert.deepEqual(consented, [["home", "mail"]]);
  assert.deepEqual(
    started.map(({ input, replace }) => [input.service, replace]),
    [
      ["mail", "consent"],
      ["notes", undefined],
    ]
  );
});

test("a pasted key always goes to the service its row is drawn from, whatever another one's copy waits on", () => {
  const { home, suite } = acme("key", { Files: COPIED, Mail: BLOCKED });
  assert.equal(suite.keyHere?.service, "files");
  assert.equal(home.keptElsewhere, undefined);
  assert.equal(waitsOnKey(suite, "home"), false);
  assert.match(declaredAccountLine(suite, home) ?? "", CANNOT_REPLACE);
  const own = acme("key", { Files: BLOCKED, Mail: COPIED });
  assert.equal(own.home.keptElsewhere, true);
  assert.equal(waitsOnKey(own.suite, "home"), true);
});

test("a key kept where a service that is off would go asks for no reconnect", () => {
  const { home } = acme("sign_in", { Files: BLOCKED, Mail: COPIED }, ["mail"]);
  assert.equal(home.keptElsewhere, undefined);
  assert.equal(home.again?.input.service, "mail");
});

test("a key this page cannot replace is said so, not promised a retry", () => {
  const { home, suite } = acme("sign_in", {
    Files: COPIED,
    Mail: { ...COPIED, kept_unreadable: true },
  });
  assert.match(declaredAccountLine(suite, home) ?? "", CANNOT_REPLACE);
});

test("only the account a name follows is asked to replace the key kept there", () => {
  const kept = { ...BLOCKED, kept_elsewhere: true } as const;
  for (const takes of ["key", "sign_in"] as const) {
    const { suite } = acme(takes, { Files: kept });
    assert.equal(waitsOnKey(suite, "home"), true, takes);
    assert.equal(waitsOnKey(suite, "work"), false, takes);
    // The name is that one service's: turning another on replaces nothing there.
    assert.equal(waitsOnKey(suite, "home", "notes"), false, takes);
    // Another being added, whatever it will be called.
    assert.equal(waitsOnKey(suite, undefined), false, takes);
    assert.equal(waitsOnKey(suite, "new"), false, takes);
    // The first account is the one the name will follow.
    assert.equal(
      waitsOnKey({ ...suite, accounts: [] }, undefined),
      true,
      takes
    );
  }
  // A default account signed in elsewhere waits on its sign-in first, and still replaces the key.
  const { suite } = acme("key", {
    Files: {
      ...COPIED,
      kept_elsewhere: true,
      sign_in_again_accounts: ["home"],
    },
  });
  assert.equal(waitsOnKey(suite, "home"), true);
  assert.equal(waitsOnKey(suite, "work"), false);
});

test("no account is told to reconnect while its row offers no reconnect", () => {
  for (const stuck of [{ held: true }, { kept_unreadable: true }] as const) {
    const { home, suite } = acme("sign_in", {
      Files: { ...COPIED, ...stuck },
      Mail: BLOCKED,
    });
    assert.equal(home.keptElsewhere, undefined);
    assert.equal(reconnectPlace(suite, home).onRow, false);
    assert.match(declaredAccountLine(suite, home) ?? "", CANNOT_REPLACE);
  }
});

test("a key that is off for the service its row is drawn from is pasted again, not turned on", () => {
  const { home, suite } = acme("key", { Files: COPIED }, ["mail"]);
  assert.match(
    declaredAccountLine(suite, home) ?? "",
    /^Paste this account's key again to turn on Files for it/u
  );
  const blocked = acme("key", { Files: BLOCKED }, ["mail"]);
  assert.equal(waitsOnKey(blocked.suite, "home"), true);
});

test("a name declared for one account is replaced for that account alone", () => {
  const kept = {
    copy_account: "work",
    kept_elsewhere: true,
    kind: "key",
    owner: "running",
    readers: "owner",
  } as const;
  // Whether or not that account waits on a sign-in of its own first.
  for (const again of [{}, { sign_in_again_accounts: ["work"] }]) {
    const { suite } = acme("key", { Files: { ...kept, ...again } });
    assert.equal(waitsOnKey(suite, "work"), true);
    assert.equal(waitsOnKey(suite, "home"), false);
    assert.equal(waitsOnKey(suite, undefined), false);
  }
  const { suite } = acme("key", { Files: { ...kept, copy_account: "team" } });
  assert.equal(waitsOnKey(suite, "team"), true);
  assert.equal(waitsOnKey(suite, "home"), false);
  // One given for nobody named may turn out to be that account's.
  assert.equal(waitsOnKey(suite, undefined), true);
});

test("an account's line names only what its row offers", () => {
  const unreadable = { ...COPIED, kept_unreadable: true } as const;
  const signIn = acme("sign_in", { Files: unreadable });
  const waiting = { ...signIn.home, needsPerson: true };
  const cannot =
    /^A key for Files is already kept on this server, and this page can't replace it\./u;
  assert.match(declaredAccountLine(signIn.suite, waiting) ?? "", cannot);
  const off = acme("key", { Files: unreadable }, ["mail"]);
  assert.match(declaredAccountLine(off.suite, off.home) ?? "", cannot);
  // Where the site refuses the account, no button on the row can finish the switch.
  const blocked = {
    ...acme("sign_in", { Files: COPIED }).home,
    siteBlocked: true,
  };
  const { suite } = acme("sign_in", { Files: COPIED });
  for (const stuck of [
    { ...blocked, needsPerson: true },
    { ...blocked, switchNeeds: ["Files"], turnOn: [] },
    { ...blocked, keptElsewhere: true as const },
  ]) {
    const line = declaredAccountLine(suite, stuck) ?? "";
    assert.notEqual(line, "");
    assert.doesNotMatch(line, /\b(?:Reconnect|Turn on|Paste)\b/u);
  }
});

/** One account's own copy of a service, of several kept side by side. */
const PER_ACCOUNT = {
  kept_elsewhere_accounts: ["home"],
  kind: "key",
  owner: "running",
  readers: "owner",
} as const;

test("turning a service on asks for the key kept where this account's copy of it goes", async () => {
  const { home, suite } = acme("sign_in", { Files: PER_ACCOUNT }, ["mail"]);
  // The account's row waits on nothing: that service is off.
  assert.equal(home.keptElsewhere, undefined);
  const turnOn = home.turnOn.find((each) => each.service === "files")?.action;
  assert.ok(turnOn !== undefined);
  const consented: (readonly [string | undefined, string])[] = [];
  const started: Action[] = [];
  await startReplacing(
    suite,
    turnOn,
    true,
    async () => await Promise.resolve(true),
    async (account, at) => {
      consented.push([account, at]);
      return await Promise.resolve("consent");
    },
    (sent) => {
      started.push(sent);
    }
  );
  assert.deepEqual(consented, [["home", "files"]]);
  assert.deepEqual(started, [{ ...turnOn, replace: "consent" }]);
});

/** One sign-in whose Files cannot be connected yet, beside the services `others` names. */
const filesNotYet = (
  declared: NonNullable<ServiceEntry["declared"]>,
  others: readonly ServiceEntry[],
  services: readonly string[],
  takes: "key" | "sign_in" = "sign_in"
) => {
  const files = {
    ...service("files", "Files", takes),
    connecting: { not_yet: "Files waits for its app." },
    declared,
    suite: "acme",
  };
  const [suite] = suitesOf(
    [files, ...others.map((other) => ({ ...other, suite: "acme" }))],
    [{ ...keyAccount("acme", "home"), delivery_pending: true, services }]
  );
  const [home] = suite?.accounts ?? [];
  assert.ok(suite !== undefined && home !== undefined);
  return { home, suite };
};

test("an account whose copy is blocked never reads as connected while its service cannot sign in", () => {
  const { home, suite } = filesNotYet(PER_ACCOUNT, [], ["files"]);
  const { deliveryPending: _pending, ...settled } = home;
  assert.equal(accountLook(suite, settled)?.label, "Not in use yet");
  assert.equal(
    declaredStanding({ ...suite, accounts: [settled] }),
    "attention"
  );
  assert.match(
    declaredAccountLine(suite, settled) ?? "",
    /^A key for Files is already kept on this server/u
  );
});

test("a key kept for another account's name is not what the chosen account waits for", () => {
  const { home, suite } = acme("sign_in", {
    Files: COPIED,
    Mail: {
      copy_account: "team",
      kept_unreadable: true,
      kind: "key",
      owner: "running",
      readers: "owner",
    },
  });
  assert.match(
    declaredAccountLine(suite, { ...home, needsPerson: true }) ?? "",
    /^Reconnect this account to use it\./u
  );
});

test("a pending switch names only a service its row can turn on", () => {
  const { kept_elsewhere_accounts: _kept, ...own } = PER_ACCOUNT;
  const { home, suite } = filesNotYet(
    COPIED,
    [
      { ...service("mail", "Mail", "sign_in"), declared: own },
      service("notes", "Notes", "sign_in"),
    ],
    ["mail"]
  );
  assert.deepEqual(
    home.turnOn.map(({ name }) => name),
    ["Notes"]
  );
  assert.match(
    declaredAccountLine(suite, home) ?? "",
    /^Your default is saved/u
  );
  // Nor a paste, where no key can turn that service on yet.
  const keys = filesNotYet(
    COPIED,
    [{ ...service("mail", "Mail", "key"), declared: own }],
    ["mail"],
    "key"
  );
  assert.ok(keys.suite.keyHere !== undefined);
  assert.match(
    declaredAccountLine(keys.suite, keys.home) ?? "",
    /^Your default is saved/u
  );
  // Nor one whose name holds a key this page cannot replace.
  const stuck = acme(
    "sign_in",
    { Files: { ...COPIED, kept_unreadable: true } },
    ["mail"]
  );
  assert.match(
    declaredAccountLine(stuck.suite, stuck.home) ?? "",
    /^A key for Files is already kept on this server/u
  );
});

test("a switch that one free name can finish is not blamed on another that is stuck", () => {
  const unreadable = { ...COPIED, kept_unreadable: true } as const;
  const copied = { Files: COPIED, Mail: unreadable };
  const turnsOn = acme("sign_in", copied, ["notes"]);
  assert.match(
    declaredAccountLine(turnsOn.suite, turnsOn.home) ?? "",
    /^Turn on Files for this account to finish the switch\./u
  );
  // One paste turns on every service that takes the key, the stuck one too.
  const pastes = acme("key", copied, ["notes"]);
  assert.match(
    declaredAccountLine(pastes.suite, pastes.home) ?? "",
    CANNOT_REPLACE
  );
});

test("a switch is never blamed on a name it does not wait for", () => {
  const named = {
    copy_account: "home",
    kept_unreadable: true,
    kind: "key",
    owner: "running",
    readers: "owner",
  } as const;
  const { home } = acme(
    "sign_in",
    { Files: named, Mail: { ...COPIED, kept_unreadable: true } },
    ["notes"]
  );
  assert.equal(home.copyBlocked, "Mail");
  const free = filesNotYet(
    COPIED,
    [
      { ...service("mail", "Mail", "sign_in"), declared: named },
      service("notes", "Notes", "sign_in"),
    ],
    ["notes"]
  );
  assert.equal(free.home.copyBlocked, undefined);
});

test("turning a service on asks for its key though the account waits for a Review too", () => {
  for (const waits of [
    { review_accounts: [{ account: "home" }] },
    { review_unknown_accounts: ["home"] },
    { sign_in_again_accounts: ["home"] },
  ]) {
    const { suite } = acme(
      "sign_in",
      { Files: { ...COPIED, ...waits }, Mail: PER_ACCOUNT },
      ["files"]
    );
    assert.equal(waitsOnKey(suite, "home", "mail"), true);
    assert.equal(waitsOnKey(suite, "home", "files"), false);
  }
});

test("an account never reads as connected while the name declared for it holds a key connect may not read", () => {
  const named = {
    copy_account: "work",
    kept_unreadable: true,
    kind: "key",
    owner: "running",
    readers: "owner",
  } as const;
  for (const takes of ["key", "sign_in"] as const) {
    const { suite } = acme(takes, { Files: COPIED, Mail: named });
    const work = suite.accounts.find((each) => each.account === "work");
    assert.ok(work !== undefined);
    assert.equal(accountLook(suite, work)?.label, "Not in use yet");
    assert.match(declaredAccountLine(suite, work) ?? "", CANNOT_REPLACE);
    assert.equal(declaredStanding({ ...suite, accounts: [work] }), "attention");
    // It says nothing of an account that has that service off.
    for (const off of [
      acme(takes, { Files: COPIED, Mail: named }, ["files"]),
      // Nor when it is the service the row is drawn from.
      acme(takes, { Files: named, Mail: COPIED }, ["mail"]),
    ]) {
      const other = off.suite.accounts.find((each) => each.account === "work");
      assert.ok(other !== undefined);
      assert.equal(other.copyBlocked, undefined);
    }
  }
});

/** What a declaration can keep of one service, for the account `home` or for another. */
const { one_copy: _oneCopy, ...DECLARED } = COPIED;
const KINDS = [
  { declared: DECLARED, kind: "none" },
  { declared: COPIED, kind: "free" },
  { declared: { ...COPIED, kept_unreadable: true }, kind: "stuck" },
  { declared: { ...DECLARED, copy_account: "home" }, kind: "named" },
  {
    declared: { ...DECLARED, copy_account: "home", kept_unreadable: true },
    kind: "namedStuck",
  },
  {
    declared: { ...DECLARED, copy_account: "team", kept_unreadable: true },
    kind: "otherStuck",
  },
] as const;

/** Every state of one service: what is kept of it, whether it is on, whether it can sign in. */
const EACH = KINDS.flatMap((kept) =>
  [true, false].flatMap((on) =>
    [true, false].map((ready) => ({ ...kept, on, ready }))
  )
);
type State = (typeof EACH)[number] & { readonly name: string };

/** The names the row may blame, by the rules in words: none when nothing stands in the way. */
const mayBlame = (
  states: readonly State[],
  takes: "key" | "sign_in",
  pending: boolean
): readonly string[] => {
  const names = (these: readonly State[]) => these.map(({ name }) => name);
  // The account's own declared name, while it has that service on.
  const own = states.filter(({ kind, on }) => kind === "namedStuck" && on);
  if (own.length > 0) {
    return names(own);
  }
  const copied = states.filter(
    ({ kind }) => kind === "free" || kind === "stuck"
  );
  const stuck = copied.filter(({ kind }) => kind === "stuck");
  if (!pending) {
    // The only account has nothing in use, and every name that would follow it is stuck.
    const inUse = states.some(
      ({ kind, on }) =>
        on && (kind === "none" || kind === "named" || kind === "free")
    );
    const nothing = !inUse && !stuck.some(({ on }) => on);
    return nothing && stuck.length === copied.length ? names(stuck) : [];
  }
  if (copied.some(({ on }) => on)) {
    return names(stuck.filter(({ on }) => on));
  }
  // None is on. A key turns on every one that can sign in; a click turns on one.
  const reachable = stuck.filter(({ ready }) => ready);
  const free = copied.some(({ kind, ready }) => kind === "free" && ready);
  if (takes === "sign_in" && free) {
    return [];
  }
  return names(reachable.length > 0 || free ? reachable : stuck);
};

const WITH_THIRD: ReadonlySet<string> = new Set(["free", "stuck"]);

/** The account's row, with the services in these states. */
const rowIn = (
  states: readonly State[],
  takes: "key" | "sign_in",
  pending: boolean
) => {
  const account = {
    ...keyAccount("acme", "home"),
    services: states.flatMap(({ name, on }) =>
      on ? [name.toLowerCase()] : []
    ),
  };
  const [suite] = suitesOf(
    states.map(({ declared, name, ready }): ServiceEntry => {
      const plain = {
        ...service(name.toLowerCase(), name, takes),
        declared,
        // One key turns on every one that can sign in.
        ...(takes === "key" && {
          pasted_with: states.flatMap((each) =>
            each.ready && each.name !== name ? [each.name.toLowerCase()] : []
          ),
        }),
        suite: "acme",
      };
      return ready ? plain : { ...plain, connecting: { not_yet: "Not yet." } };
    }),
    [pending ? { ...account, delivery_pending: true } : account]
  );
  return suite?.accounts[0];
};

test("a row blames a stuck name exactly when it stands in this account's way, in every state", () => {
  const cases = (["key", "sign_in"] as const).flatMap((takes) =>
    [true, false].flatMap((pending) =>
      EACH.flatMap((files) =>
        EACH.flatMap((mail) =>
          // A third in the states that can change the answer beside two others.
          [undefined, ...EACH.filter(({ kind }) => WITH_THIRD.has(kind))].map(
            (notes) => ({
              pending,
              states: [
                { ...files, name: "Files" },
                { ...mail, name: "Mail" },
                ...(notes === undefined ? [] : [{ ...notes, name: "Notes" }]),
              ],
              takes,
            })
          )
        )
      )
    )
  );
  for (const { pending, states, takes } of cases) {
    const blamed = rowIn(states, takes, pending)?.copyBlocked;
    const expected = mayBlame(states, takes, pending);
    const said = JSON.stringify({ blamed, expected, pending, states, takes });
    if (blamed === undefined) {
      assert.deepEqual(expected, [], said);
    } else {
      assert.ok(expected.includes(blamed), said);
    }
  }
  assert.equal(cases.length, 4 * EACH.length ** 2 * (1 + 4 * WITH_THIRD.size));
});

test("an approval that could not be checked does not hide another service's blocked copy", () => {
  const unknown = { ...COPIED, review_unknown_accounts: ["home"] };
  const stuck = acme("sign_in", {
    Files: unknown,
    Mail: { ...COPIED, kept_unreadable: true },
  });
  assert.equal(accountLook(stuck.suite, stuck.home)?.label, "Can't check");
  assert.match(
    declaredAccountLine(stuck.suite, stuck.home) ?? "",
    CANNOT_REPLACE
  );
  assert.equal(declaredStanding(stuck.suite), "attention");
  const kept = acme("sign_in", { Files: unknown, Mail: PER_ACCOUNT });
  assert.equal(kept.home.again?.input.service, "mail");
  assert.match(
    declaredAccountLine(kept.suite, kept.home) ?? "",
    /Reconnect to replace it\.$/u
  );
  // With nothing else in the way it still says what could not be checked.
  const alone = acme("sign_in", { Files: unknown, Mail: COPIED });
  assert.match(
    declaredAccountLine(alone.suite, alone.home) ?? "",
    /^Your previous approval couldn’t be checked/u
  );
});

test("signing an account in again goes to a service no other key blocks, and asks only when all are", () => {
  const again = { ...COPIED, sign_in_again_accounts: ["home"] };
  const blocked = { ...again, kept_elsewhere: true } as const;
  for (const copied of [
    { Files: again, Mail: blocked },
    { Files: blocked, Mail: again },
  ]) {
    const free = copied.Files === again ? "files" : "mail";
    const { home, suite } = acme("sign_in", copied, ["files", "mail"]);
    assert.equal(home.signInAgain, true);
    assert.equal(home.again?.input.service, free);
    assert.equal(waitsOnKey(suite, "home", free), false);
  }
  // Nor to one whose name connect may not read.
  const unreadable = { ...again, kept_unreadable: true } as const;
  const past = acme(
    "sign_in",
    { Files: again, Mail: unreadable, Notes: again },
    ["mail", "notes"]
  );
  assert.equal(past.home.again?.input.service, "notes");
  // Only the blocked one is on: the question comes at once, for that account and service.
  const { home, suite } = acme("sign_in", { Files: again, Mail: blocked }, [
    "mail",
  ]);
  assert.equal(home.again?.input.service, "mail");
  assert.equal(waitsOnKey(suite, "home", "mail"), true);
  assert.equal(waitsOnKey(suite, "work", "mail"), false);
});

type Listed = Parameters<typeof suitesOf>[1][number];

/** What is said before `work` becomes the default instead of `home`, which has every service on. */
const switching = (
  takes: "key" | "sign_in",
  copied: Readonly<Record<string, ServiceEntry["declared"]>>,
  on: readonly string[],
  more: { readonly home?: object; readonly work?: object } = {},
  others: readonly Listed[] = []
) => {
  const [suite] = suitesOf(
    ["Files", "Mail", "Notes"].map((name): ServiceEntry => {
      const plain = {
        ...service(name.toLowerCase(), name, takes),
        suite: "acme",
      };
      const declared = copied[name];
      return declared === undefined ? plain : { ...plain, declared };
    }),
    [
      {
        ...keyAccount("acme", "home"),
        services: ["files", "mail", "notes"],
        ...more.home,
      },
      {
        ...keyAccount("acme", "work"),
        default: false,
        services: on,
        ...more.work,
      },
      ...others,
    ]
  );
  const work = suite?.accounts.find((each) => each.account === "work");
  assert.ok(suite !== undefined && work !== undefined);
  return lostBySwitch(suite, work);
};

/** A copy of one name connect keeps for the active account, and one kept only on its Allow. */
const HELD = { ...COPIED, kept_for: "home" } as const;
const ALLOWED = { ...HELD, on_allow: true } as const;
const FIRST =
  "Sign in, turn services on or paste a key before you allow anything: each of these can end an Allow already given.";
const BACK = "Switching back needs a new Allow too.";
const BACK_EACH = "Switching back needs a new Allow for each of them too.";
const AT_ONCE = "stops working on this server at once";
const ONCE_MOVED =
  "stops working on this server once another service has switched to this account, or when the sign-in it uses now expires, unless it is turned on for this account by then.";
const UNSIGNED =
  "stops working on this server when the sign-in it uses now expires, unless this account is signed in here by then.";
const EXPIRED = { status: "needs_sign_in" } as const;

test("making an account active says what the server loses, when, and what each needs", () => {
  const { one_copy: _one, kept_for: _kept, ...own } = ALLOWED;
  const cases: readonly (readonly [string | undefined, string | undefined])[] =
    [
      // Everything is on, or the one that is off keeps no copy. With none on, the first to be turned
      // on takes the others away.
      [
        switching("sign_in", { Files: HELD, Mail: HELD }, ["files", "mail"]),
        undefined,
      ],
      [switching("sign_in", { Files: HELD }, ["files"]), undefined],
      [
        switching("sign_in", { Files: HELD, Mail: HELD }, ["notes"]),
        "Files and Mail stop working on this server once another service has switched to this account, or when the sign-in it uses now expires, unless they are turned on for this account by then.",
      ],
      // Off for the account while another moves.
      [
        switching("sign_in", { Files: HELD, Mail: HELD }, ["files"]),
        `Mail ${AT_ONCE}. It isn't turned on for this account.`,
      ],
      [
        switching("key", { Files: HELD, Mail: HELD, Notes: HELD }, ["files"]),
        "Mail and Notes stop working on this server at once. They aren't turned on for this account.",
      ],
      // Nothing moves before a sign-in: one that ran out, or was made elsewhere.
      [
        switching("sign_in", { Files: HELD, Mail: HELD }, ["files"], {
          work: EXPIRED,
        }),
        `Mail ${ONCE_MOVED} Files ${UNSIGNED}`,
      ],
      [
        switching(
          "sign_in",
          {
            Files: { ...HELD, sign_in_before_switch_accounts: ["work"] },
            Mail: HELD,
          },
          ["files"]
        ),
        `Mail ${ONCE_MOVED} Files ${UNSIGNED}`,
      ],
      // A copy kept on an Allow ends at once, whatever the account waits for.
      [
        switching("sign_in", { Files: ALLOWED }, ["files"]),
        `Files ${AT_ONCE}, until you review and allow it for this account. ${BACK}`,
      ],
      [
        switching("sign_in", { Files: ALLOWED }, ["notes"]),
        `Files ${AT_ONCE}. It isn't turned on for this account, and needs your Allow after that. ${FIRST} ${BACK}`,
      ],
      [
        switching(
          "sign_in",
          { Files: ALLOWED, Mail: ALLOWED },
          ["files", "mail"],
          { work: EXPIRED }
        ),
        `Files and Mail stop working on this server at once, until you review and allow each of them for this account. ${FIRST} ${BACK_EACH}`,
      ],
      [
        switching("sign_in", { Files: ALLOWED, Mail: HELD }, ["files"]),
        `Files ${AT_ONCE}, until you review and allow it for this account. Mail ${ONCE_MOVED} ${FIRST} ${BACK}`,
      ],
      // The Allow of a copy of the account's own can end as well.
      [
        switching("sign_in", { Files: HELD, Mail: HELD, Notes: own }, [
          "files",
          "notes",
        ]),
        `Mail ${AT_ONCE}. It isn't turned on for this account. ${FIRST}`,
      ],
      // The active account can bring nothing back while it needs a sign-in itself.
      [
        switching("sign_in", { Files: HELD, Mail: HELD }, ["files"], {
          home: EXPIRED,
        }),
        `Mail ${AT_ONCE}. It isn't turned on for this account. The account that is active now needs a sign-in, so switching back alone doesn't bring anything back.`,
      ],
    ];
  for (const [said, expected] of cases) {
    assert.equal(said, expected);
  }
});

test("only a copy connect keeps for another account is said to stop", () => {
  for (const [kept, stopped] of [
    [HELD, true],
    // Left with an account from before, while an earlier switch waits.
    [{ ...HELD, kept_for: "before" }, true],
    // Nothing is kept, it is the account's already, or another key is kept under its name.
    [COPIED, false],
    // Kept for it from before, with the service off since.
    [{ ...HELD, kept_for: "work" }, true],
    [{ ...HELD, kept_elsewhere: true }, false],
    [{ ...HELD, kept_unreadable: true }, false],
  ] as const) {
    for (const on_allow of [undefined, true] as const) {
      const mail = on_allow === undefined ? kept : { ...kept, on_allow };
      const said = switching("sign_in", { Files: HELD, Mail: mail }, ["files"]);
      assert.equal(said?.startsWith(`Mail ${AT_ONCE}.`) ?? false, stopped);
    }
  }
});

test("a service is told from another of the same name", () => {
  const { home: _home, suite } = acme("sign_in", { Mail: HELD });
  const [follower] = suite.followsDefault ?? [];
  assert.ok(follower !== undefined);
  const work = suite.accounts.find((each) => each.account === "work");
  assert.ok(work !== undefined);
  const twin = { ...follower, id: "mail-2" };
  assert.match(
    lostBySwitch({ ...suite, followsDefault: [follower, twin] }, work) ?? "",
    /^Mail stops working on this server at once\. It isn't turned on/u
  );
});

test("an account whose sign-in ran out goes to a service no other key blocks, and asks about the blocked one after", () => {
  const { home, suite } = acme("sign_in", { Files: BLOCKED, Mail: COPIED });
  assert.equal(home.again?.input.service, "files");
  assert.equal(home.keptElsewhere, true);
  const expired = (services: readonly string[]) => {
    const [found] = suitesOf(
      ["Files", "Mail"].map((name): ServiceEntry => ({
        ...service(name.toLowerCase(), name, "sign_in"),
        declared: name === "Files" ? BLOCKED : COPIED,
        suite: "acme",
      })),
      [{ ...keyAccount("acme", "home"), services, status: "needs_sign_in" }]
    );
    const [first] = found?.accounts ?? [];
    assert.ok(found !== undefined && first !== undefined);
    return { first, found };
  };
  const free = expired(["files", "mail"]);
  assert.equal(free.first.again?.input.service, "mail");
  assert.equal(waitsOnKey(free.found, "home", "mail"), false);
  assert.equal(expired(["files"]).first.again?.input.service, "files");
  assert.equal(waitsOnKey(suite, "home", "files"), true);
});

test("a service reads as connected only while the account its copy follows is in use", () => {
  const { suite } = acme("sign_in", { Files: COPIED }, ["files"]);
  const [home, work] = suite.accounts;
  assert.ok(home?.isDefault === true && work !== undefined);
  // The other account works, and gives the server nothing.
  assert.equal(suiteLook(suite).label, "Not in use yet");
  const { deliveryPending: _pending, ...settled } = home;
  assert.equal(
    suiteLook({ ...suite, accounts: [settled, work] }).status,
    "connected"
  );
  assert.equal(
    suiteLook({ ...suite, accounts: [{ ...settled, needsPerson: true }, work] })
      .label,
    "Needs sign-in"
  );
  // One that is only another account's sign-in changes nothing for the server.
  assert.equal(
    suiteLook({ ...suite, accounts: [settled, { ...work, needsPerson: true }] })
      .status,
    "connected"
  );
});

test("a service that is off is turned on before it is allowed, never sent to the Allow page", () => {
  const url = "https://connect.example.com/connect/deliver?service=files";
  const waits = {
    on_allow: true,
    review_accounts: [{ account: "home", url }],
  } as const;
  const onlyMail = [
    {
      ...keyAccount("acme", "home"),
      services: ["mail"],
      status: "connected" as const,
    },
  ];
  const drawn = (
    takes: "key" | "sign_in",
    declared: NonNullable<ServiceEntry["declared"]>,
    mail?: ServiceEntry["declared"],
    services: readonly string[] = ["mail"]
  ) => {
    const files = { ...service("files", "Files", takes), suite: "acme" };
    const other = { ...service("mail", "Mail", takes), suite: "acme" };
    const [suite] = suitesOf(
      [
        { ...files, declared },
        mail === undefined ? other : { ...other, declared: mail },
      ],
      onlyMail.map((each) => ({ ...each, services }))
    );
    const [home] = suite?.accounts ?? [];
    assert.ok(suite !== undefined && home !== undefined);
    return { home, suite };
  };
  // One copy that follows the default, and one per account.
  for (const copy of [
    { ...COPIED, ...waits },
    { ...DECLARED, ...waits },
  ]) {
    const key = drawn("key", copy);
    assert.equal(key.home.review, undefined);
    assert.equal(reconnectPlace(key.suite, key.home).replaceKey, true);
    assert.match(
      declaredAccountLine(key.suite, key.home) ?? "",
      /^Paste this account's key again to turn on Files for it\./u
    );
    assert.equal(suiteLook(key.suite).label, "Not in use yet");
    assert.equal(declaredStanding(key.suite), "attention");
    const signIn = drawn("sign_in", copy);
    assert.match(
      declaredAccountLine(signIn.suite, signIn.home) ?? "",
      /^Turn on Files for this account\./u
    );
    // On, it is allowed, and a new key would only end that.
    const on = drawn("key", copy, undefined, ["files", "mail"]);
    assert.deepEqual(on.home.review, { url });
    assert.equal(on.home.copyNeeds, undefined);
    assert.equal(reconnectPlace(on.suite, on.home).replaceKey, false);
  }
  // Left off while another copy of the account is in use, nothing is asked: one that follows the
  // default, or one per account.
  for (const copy of [
    { ...COPIED, ...waits },
    { ...DECLARED, ...waits },
  ]) {
    const left = drawn("key", copy, COPIED);
    assert.equal(left.home.copyNeeds, undefined);
    assert.equal(suiteLook(left.suite).status, "connected");
  }
  // Nor while a copy of its own is in use, unless another account has the service on.
  const mine = drawn("key", COPIED, DECLARED);
  assert.equal(mine.home.copyNeeds, undefined);
  // With nothing of the row in use it is said, whichever service the row is drawn from.
  assert.deepEqual(drawn("key", COPIED).home.copyNeeds, ["Files"]);
  const second = drawn(
    "sign_in",
    { ...DECLARED, readers: "no_copy" },
    { ...COPIED, on_allow: true },
    ["files"]
  );
  assert.deepEqual(second.home.copyNeeds, ["Mail"]);
  assert.equal(suiteLook(second.suite).label, "Not in use yet");
  // A name another key holds moves nothing yet, but does once that key is replaced or removed.
  for (const taken of [
    { ...COPIED, kept_unreadable: true },
    { ...COPIED, kept_elsewhere: true },
  ] as const) {
    assert.equal(
      switching("sign_in", { Files: taken, Mail: HELD }, ["files"]),
      `Mail ${ONCE_MOVED}`
    );
  }
  // The only copy of the row stays, and is renewed no more; a key's has nothing to renew.
  assert.equal(
    switching("sign_in", { Mail: HELD }, ["files"]),
    "Mail stops working on this server when the sign-in it uses now expires, unless it is turned on for this account by then."
  );
  assert.equal(
    switching("sign_in", { Mail: HELD }, ["mail"], { work: EXPIRED }),
    `Mail ${UNSIGNED}`
  );
  assert.equal(switching("key", { Mail: HELD }, ["files"]), undefined);
  // Its own, with the service off since, goes at once though nothing else can move.
  assert.equal(
    switching("sign_in", { Mail: { ...HELD, kept_for: "work" } }, ["files"]),
    `Mail ${AT_ONCE}. It isn't turned on for this account.`
  );
  // A name connect may not read takes nothing once it is on, so it is not said to be turned on.
  const stuck = drawn(
    "sign_in",
    { ...DECLARED, readers: "no_copy" },
    { ...COPIED, kept_unreadable: true },
    ["files"]
  );
  assert.equal(stuck.home.copyNeeds, undefined);
  assert.equal(stuck.home.copyBlocked, "Mail");
});

/** What the only account's row says, when a paste turns on these others and Mail's copy waits. */
const pastedRow = (pasted_with: readonly string[], pending: boolean) => {
  const files = {
    ...service("files", "Files", "key"),
    declared: { ...DECLARED, readers: "no_copy" as const },
    suite: "acme",
  };
  const mail = {
    ...service("mail", "Mail", "key"),
    declared: COPIED,
    suite: "acme",
  };
  const account = { ...keyAccount("acme", "home"), services: ["files"] };
  const [suite] = suitesOf(
    [{ ...files, pasted_with }, mail],
    [pending ? { ...account, delivery_pending: true } : account]
  );
  const [home] = suite?.accounts ?? [];
  assert.ok(suite !== undefined && home !== undefined);
  assert.equal(suiteLook(suite).label, "Not in use yet");
  return declaredAccountLine(suite, home) ?? "";
};

test("a key's row names only the services a paste on it turns on", () => {
  for (const pending of [true, false]) {
    assert.match(
      pastedRow(["mail"], pending),
      /^Paste this account's key again to turn on Mail for it/u
    );
    assert.doesNotMatch(pastedRow([], pending), /[Pp]aste|[Tt]urn on/u);
  }
});

test("a name connect may not read blocks only the account it is declared for", () => {
  const own = {
    ...DECLARED,
    copy_account: "team",
    kept_unreadable: true,
  } as const;
  const { home, suite } = acme(
    "sign_in",
    {
      Files: { ...BLOCKED, sign_in_again_accounts: ["home"] },
      Mail: { ...own, sign_in_again_accounts: ["home"] },
    },
    ["files", "mail"]
  );
  assert.equal(home.again?.input.service, "mail");
  assert.equal(waitsOnKey(suite, "home", "mail"), false);
});
