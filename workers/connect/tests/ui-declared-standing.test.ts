// Where a declared row stands for the person, and what it says: the Services card counts Kept and
// Connected as connected, a key given once as neither connected nor to connect, since nothing here
// can check it, and files every other row under exactly one tab by whether it still needs the
// person; each sentence says what its badge does not; a day from another year says its year; a key
// given once reads the lists again; and a copy of one name takes both another account and a new key.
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
  UNCHECKED,
  waitsOnKey,
} from "../ui/src/declared.ts";
import type { Standing } from "../ui/src/declared.ts";
import { done, needsAttention, suitesUnder } from "../ui/src/look.ts";
import { statusFrom } from "../ui/src/one-flow/account-status.ts";
import { accountsFrom, serviceFrom } from "../ui/src/one-flow/from-rows.ts";
import type { Given } from "../ui/src/one-flow/service.ts";
import { replacedBy, signInFrom } from "../ui/src/one-flow/to-connect.ts";
import { serviceRows } from "../ui/src/service-list.ts";
import { linkKeyHere, pastedOnce, shown, snapshot } from "../ui/src/state.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type {
  AccountRow,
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
  connectedAt: "2026-01-01T00:00:00Z",
  isDefault: true,
  labels: [],
  named: false,
  needsPerson: false,
  proof: "proved",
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
  ["one_time, given", row({ ...ONCE, givenAt: GIVEN_AT }), "unchecked"],
  [
    "one_time, given, its worker stopped",
    row({ ...ONCE, givenAt: GIVEN_AT, owner: "not_running" }),
    "unchecked",
  ],
  [
    "one_time, not given, its worker not known to run",
    row({ ...ONCE, owner: "unknown" }),
    "available",
  ],
  [
    "one_time, a key kept by hand where it goes",
    row({ ...ONCE, keptElsewhere: true }),
    "unchecked",
  ],
  [
    "one_time, a key kept by hand, its worker stopped",
    row({ ...ONCE, keptElsewhere: true, owner: "not_running" }),
    "unchecked",
  ],
  [
    "one_time, a key kept by hand that cannot be this one",
    row({ ...ONCE, keptElsewhere: true, keptUnlike: true }),
    "attention",
  ],
  ["key, no account yet", row(KEY), "available"],
  [
    "key, no account yet, a key kept by hand where its copy goes",
    row({ ...KEY, keptElsewhere: true }),
    "available",
  ],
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
    "available",
  ],
  [
    "a sign-in with an account, whose app is gone",
    {
      ...row({ ...KEY, readers: "owner" }, [ACCOUNT]),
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

/** What the dialog hands on where nothing was asked. */
const NOTHING: Given = { asked: {}, leftOut: [] };

const TABS_OF: Readonly<
  Record<Standing, readonly ("connected" | "attention" | "available")[]>
> = {
  attention: ["attention"],
  available: ["available"],
  done: ["connected"],
  unchecked: [],
};

test("a copy for the default account alone is not done while that account is still asked about, whatever another one is", () => {
  const checked = { ...ACCOUNT, useChecking: true } as const;
  const other = { ...ACCOUNT, account: "example-org", isDefault: false };
  const one = { ...KEY, oneCopy: true } as const;
  assert.equal(declaredStanding(row(one, [checked, other])), undefined);
  assert.equal(declaredStanding(row(one, [ACCOUNT, other])), "done");
  // Where each account has a copy of its own, the other one is known to be used.
  assert.equal(declaredStanding(row(KEY, [checked, other])), "done");
});

test("a pending switch that needs sign-in asks the person to sign in again", () => {
  const pending = {
    ...ACCOUNT,
    deliveryPending: true,
    needsPerson: true,
  } as const;
  const line = declaredAccountLine(row(KEPT, [pending]), pending);
  assert.match(line ?? "", /^Sign in again/u);
  assert.doesNotMatch(line ?? "", /next check/u);
});

test("every declared row stands under one tab, by whether it still needs the person, never by its badge, or under All alone", () => {
  for (const [name, suite, standing] of STATES) {
    assert.equal(declaredStanding(suite), standing, name);
    const under = (["connected", "attention", "available"] as const).filter(
      (tab) => suitesUnder([suite], tab).length === 1
    );
    assert.deepEqual(under, TABS_OF[standing], name);
    assert.equal(needsAttention(suite), standing === "attention", name);
    assert.deepEqual(suitesUnder([suite], "all"), [suite], name);
  }
});

test("the Services card counts Kept as connected, a key given once not, and each tab's number is its rows", () => {
  const kept = row(KEPT, [ACCOUNT], "Cloudflare DNS");
  const given = row({ ...ONCE, givenAt: GIVEN_AT }, [], "Home exit node");
  assert.equal(
    servicesLine(countsOf(tabsOf(serviceRows([kept, given], [])))),
    "1 of 2 connected."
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
    UNCHECKED,
  ]);
  vi.setSystemTime(new Date("2026-12-31T09:00:00.000Z"));
  assert.deepEqual(declaredLines(given), [
    "Given to Home exit node on 30 December.",
    UNCHECKED,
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

test("a declared key takes another account and a new key for each it has, unless it is held", () => {
  for (const declared of [KEPT, { ...KEY, oneCopy: true as const }, KEY]) {
    const suite = row(declared, [ACCOUNT]);
    const { blocked, cannotStart } = serviceFrom(suite);
    assert.equal(blocked, undefined);
    assert.equal(cannotStart, undefined);
    assert.equal(accountsFrom(suite)[0]?.cannot, undefined);
  }
  const failed = { ...ACCOUNT, needsPerson: true };
  assert.deepEqual(statusFrom(row(KEPT, [failed]), failed), {
    fix: { does: "sign-in" },
    state: "needs_sign_in",
  });
  const held = row({ ...KEPT, held: true }, [failed]);
  assert.deepEqual(accountsFrom(held)[0]?.cannot, ["again", "app"]);
  assert.deepEqual(statusFrom(held, failed), { state: "needs_sign_in" });
});

test("a new key is sent for its account, so connect keeps it there rather than naming one anew", async () => {
  const console = fakeConsole(() => ({
    account: "example-com",
    connected_at: GIVEN_AT,
    default: true,
    identity: { id: "zone-1", name: "example.com" },
    labels: [],
    service: "dns",
    services: ["dns"],
    proof: "proved",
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
      "A key for this is already kept on this server, and this page can't replace it. Remove it on the server first, then connect it here.",
    ]);
    assert.equal(serviceFrom(suite).blocked, declaredLines(suite).join(" "));
    assert.equal(serviceFrom(suite).note, undefined);
    assert.equal(declaredStanding(suite), "attention");
  }
});

test("a key kept where the copy goes that this page may not read wins over a stopped or unknown worker, in one line; a store that could not say is said as that, with the paste still offered", () => {
  for (const owner of ["not_running", "unknown"] as const) {
    const suite = row({ ...ONCE, keptUnreadable: true, owner });
    assert.equal(declaredStanding(suite), "attention");
    assert.deepEqual(declaredLines(suite), [
      "A key for this is already kept on this server, and this page can't replace it. Remove it on the server first, then connect it here.",
    ]);
  }
  const unknown = row({ ...ONCE, keptUnknown: true }, [], "Home exit node");
  assert.deepEqual(declaredLines(unknown), [
    "This page couldn't check whether a key for this is already kept on this server. A paste is tried as usual; look again in a moment.",
  ]);
  assert.equal(serviceFrom(unknown).blocked, undefined);
  assert.equal(serviceFrom(unknown).note, declaredLines(unknown).join(" "));
});

test("an account is offered nothing connect would refuse: not while its key is already kept or it is held; a stopped worker or a store that could not say takes a new key still", () => {
  for (const [declared, cannot] of [
    [{ ...KEPT, keptUnreadable: true }, ["again", "app"]],
    [{ ...KEPT, held: true }, ["again", "app"]],
    [{ ...KEPT, owner: "not_running" }, undefined],
    [{ ...KEPT, owner: "unknown" }, undefined],
    [{ ...KEPT, keptUnknown: true }, undefined],
  ] as const) {
    const suite = row(declared, [ACCOUNT]);
    assert.deepEqual(accountsFrom(suite)[0]?.cannot, cannot);
    assert.equal(
      serviceFrom(suite).blocked !== undefined,
      cannot !== undefined
    );
  }
});

test("a sole account whose copy is not confirmed never reads as connected on its service", () => {
  const pending = row(KEY, [{ ...ACCOUNT, deliveryPending: true }]);
  assert.equal(accountsFrom(pending)[0]?.status.state, "error");
  assert.equal(done(pending), false);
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
    /^Turn on Files under What it may do in its menu to finish the switch\./u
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

test("a sign-in replaces the key kept elsewhere of the very service it blocks, and asks for no other", () => {
  const { home, suite } = acme("sign_in", { Files: COPIED, Mail: BLOCKED });
  assert.equal(home.keptElsewhere, true);
  assert.equal(home.again?.input.service, "mail");
  assert.equal(waitsOnKey(suite, "home", "mail"), true);
  assert.equal(waitsOnKey(suite, "home", "files"), false);
  // Another account of the sign-in waits on neither.
  assert.equal(waitsOnKey(suite, "work", "mail"), false);
  // Its sign-in replaces that very service's key, and turning another on replaces none.
  assert.equal(replacedBy(suite, home, NOTHING), "mail");
  assert.equal(
    replacedBy(suite, home, { ...NOTHING, turnsOn: ["notes"] }),
    undefined
  );
  assert.equal(signInFrom(suite, home, NOTHING).input.service, "mail");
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

test("a key kept where a service that is off would go asks for no new sign-in", () => {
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

test("no account is told to sign in again while its row does not offer it", () => {
  for (const stuck of [{ held: true }, { kept_unreadable: true }] as const) {
    const { home, suite } = acme("sign_in", {
      Files: { ...COPIED, ...stuck },
      Mail: BLOCKED,
    });
    assert.equal(home.keptElsewhere, undefined);
    assert.deepEqual(accountsFrom(suite)[0]?.cannot, ["again", "app"]);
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
    assert.doesNotMatch(line, /\b(?:Sign in again|Turn on|Paste)\b/u);
  }
});

/** One account's own copy of a service, of several kept side by side. */
const PER_ACCOUNT = {
  kept_elsewhere_accounts: ["home"],
  kind: "key",
  owner: "running",
  readers: "owner",
} as const;

test("turning a service on asks for the key kept where this account's copy of it goes", () => {
  const { home, suite } = acme("sign_in", { Files: PER_ACCOUNT }, ["mail"]);
  // The account's row waits on nothing: that service is off.
  assert.equal(home.keptElsewhere, undefined);
  const adding = { ...NOTHING, turnsOn: ["files"] };
  assert.equal(replacedBy(suite, home, adding), "files");
  assert.equal(signInFrom(suite, home, adding).input.service, "files");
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
  assert.equal(statusFrom(suite, settled).state, "error");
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
    /^Sign in again to use this account\./u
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
    /^Turn on Files under What it may do in its menu to finish the switch\./u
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
    assert.equal(statusFrom(suite, work).state, "error");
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
    return [];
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
        EACH.map((mail) => ({
          pending,
          states: [
            { ...files, name: "Files" },
            { ...mail, name: "Mail" },
          ],
          takes,
        }))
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
  assert.equal(cases.length, 4 * EACH.length ** 2);
});

/** A row of one service whose copy follows its active account, home; work is signed in beside it. */
/** An account its service has answered for. */
const worked = (account: string) => ({
  ...keyAccount("acme", account),
  proof: "proved" as const,
  services: ["acme"],
});

const oneService = (
  declared: NonNullable<ServiceEntry["declared"]>,
  home: {
    readonly delivery_pending?: true;
    readonly status?: "needs_sign_in";
  } = {},
  others: readonly ServiceEntry[] = [],
  inputs: NonNullable<ServiceEntry["inputs"]> = []
) => {
  const [suite] = suitesOf(
    [{ ...service("acme", "Acme", "sign_in"), declared, inputs }, ...others],
    [
      { ...worked("home"), ...home },
      { ...worked("work"), default: false },
    ]
  );
  const work = suite?.accounts.find((each) => each.account === "work");
  assert.ok(suite !== undefined && work !== undefined);
  return { suite, work };
};

test("a switch is asked about only when it ends the Allow of a copy that is kept for another account", () => {
  const kept = { ...COPIED, kept_for: "home", on_allow: true } as const;
  const asked = oneService(kept);
  assert.equal(
    lostBySwitch(asked.suite, asked.work),
    "Acme stops working on this server at once, until you review and allow it for this account. Switching back needs a new Allow too."
  );
  const { kept_for: _home, ...nothingKept } = kept;
  const { on_allow: _allow, ...moves } = kept;
  for (const declared of [
    nothingKept,
    moves,
    { ...kept, kept_for: "work" },
    { ...kept, kept_elsewhere: true },
    { ...kept, kept_unreadable: true },
  ] as const) {
    const { suite, work } = oneService(declared);
    assert.equal(lostBySwitch(suite, work), undefined);
  }
});

test("a row of one service counts as connected only while its active account is in use", () => {
  assert.equal(done(oneService(COPIED).suite), true);
  // The other account works, and gives the server nothing.
  for (const [home, state] of [
    [{ delivery_pending: true }, "error"],
    [{ status: "needs_sign_in" }, "needs_sign_in"],
  ] as const) {
    const { suite } = oneService(COPIED, home);
    assert.equal(accountsFrom(suite)[0]?.status.state, state);
    assert.equal(declaredStanding(suite), "attention");
  }
  // Nor does one that works while the active one lacks what its service cannot do without.
  const needed = {
    needed: "always",
    kind: "text",
    label: "Its password",
    name: "password",
  } as const;
  const lacking = oneService(COPIED, {}, [], [needed]).suite;
  const [active, other] = lacking.accounts;
  assert.ok(active?.isDefault === true && other !== undefined);
  const given = other.inputs.map((input) => ({ ...input, given: true }));
  const beside = {
    ...lacking,
    accounts: [active, { ...other, inputs: given }],
  };
  assert.equal(declaredStanding(beside), "attention");
  // Each account still says its own: the other one works.
  const both = oneService(PER_ACCOUNT, { status: "needs_sign_in" }).suite;
  assert.deepEqual(
    accountsFrom(both).map(({ status }) => status.state),
    ["needs_sign_in", "connected"]
  );
});

test("a key connect vouches for is done only once its service answered; kept, stopped and given rows stand as before", () => {
  const unproved: AccountRow = { ...ACCOUNT, proof: "checking" };
  for (const proof of ["checking", "unreachable", "none"] as const) {
    const suite = row(KEY, [{ ...ACCOUNT, proof }]);
    const under = (["connected", "attention", "available"] as const).filter(
      (tab) => suitesUnder([suite], tab).length === 1
    );
    assert.deepEqual(under, [], proof);
  }
  assert.equal(declaredStanding(row(KEY, [unproved, ACCOUNT])), "done");
  assert.equal(declaredStanding(row(KEPT, [unproved])), "done");
  assert.equal(
    declaredStanding(row({ ...KEY, owner: "not_running" }, [unproved])),
    "done"
  );
});

test("an account nothing can tell of now is not called connected, says nothing of a check, and offers none", () => {
  for (const suite of [
    row({ ...KEY, owner: "not_running" }, [ACCOUNT]),
    row({ ...KEY, owner: "unknown" }, [ACCOUNT]),
    row(KEY, [{ ...ACCOUNT, reviewUnknown: true }]),
  ]) {
    const [account] = suite.accounts;
    assert.ok(account);
    const checked = { ...account, provedAt: GIVEN_AT };
    const [listed] = accountsFrom({ ...suite, accounts: [checked] });
    assert.ok(listed);
    assert.notEqual(listed.status.state, "connected");
    assert.equal(listed.status.workedAt, undefined);
    assert.equal(listed.checks, undefined);
  }
});

const besideAcme = (
  id: string,
  name: string,
  declared: NonNullable<ServiceEntry["declared"]>
) => ({ ...service(id, name, "sign_in"), declared, suite: "acme" });
/** What the page says before work, which has `on` turned on, becomes the default. */
const switchSaid = (
  on: readonly string[],
  declared: NonNullable<ServiceEntry["declared"]>,
  ...others: readonly ServiceEntry[]
) => {
  const [suite] = suitesOf(
    [{ ...service("acme", "Acme", "sign_in"), declared }, ...others],
    [worked("home"), { ...worked("work"), default: false, services: [...on] }]
  );
  const work = suite?.accounts.find((each) => each.account === "work");
  assert.ok(suite !== undefined && work !== undefined);
  return lostBySwitch(suite, work);
};

test("on a row of several services, a switch names each one that stops, and why", () => {
  const kept = { ...COPIED, kept_for: "home", on_allow: true } as const;
  const { on_allow: _allow, ...moves } = kept;
  const all = ["acme", "acme-2", "acme-3"];
  assert.equal(
    switchSaid(all, kept, besideAcme("acme-2", "Files", kept)),
    "Acme and Files stop working on this server at once, until you review and allow them for this account. Switching back needs a new Allow for each."
  );
  assert.equal(
    switchSaid(all, moves, besideAcme("acme-2", "Files", kept)),
    "Files stops working on this server at once, until you review and allow it for this account. Switching back needs a new Allow too."
  );
  // Nothing to allow for an account that has not turned it on; its Allow ends all the same.
  assert.equal(
    switchSaid(["acme"], moves, besideAcme("acme-2", "Files", kept)),
    "Files isn't turned on for this account, so it stops working on this server. Switching back needs a new Allow."
  );
  assert.equal(
    switchSaid(
      ["acme"],
      moves,
      besideAcme("acme-2", "Files", moves),
      besideAcme("acme-3", "Notes", moves)
    ),
    "Files and Notes aren't turned on for this account, so they stop working on this server."
  );
  // While none can switch, all keep the account they have, renewed no more.
  assert.equal(
    switchSaid([], moves, besideAcme("acme-2", "Files", moves)),
    "Acme and Files aren't turned on for this account and can stop working on this server."
  );
  // Its copy is this account's already, or was never connect's.
  assert.equal(
    switchSaid(
      ["acme"],
      moves,
      besideAcme("acme-2", "Files", { ...moves, kept_for: "work" }),
      besideAcme("acme-3", "Notes", { ...moves, kept_elsewhere: true })
    ),
    undefined
  );
});

test("a switch that ends Allows beside other services says which need a new one", () => {
  const moves = { ...COPIED, kept_for: "home" } as const;
  const kept = { ...moves, on_allow: true } as const;
  assert.equal(
    switchSaid(
      ["acme-3"],
      kept,
      besideAcme("acme-2", "Files", kept),
      besideAcme("acme-3", "Mail", moves),
      besideAcme("acme-4", "Notes", moves)
    ),
    "Acme, Files and Notes aren't turned on for this account, so they stop working on this server. Switching back needs a new Allow for Acme and Files."
  );
  assert.equal(
    switchSaid(
      ["acme-2", "acme-3"],
      moves,
      besideAcme("acme-2", "Files", kept),
      besideAcme("acme-3", "Mail", moves)
    ),
    "Files stops working on this server at once, until you review and allow it for this account. Acme isn't turned on for this account, so it stops working on this server. Switching back needs a new Allow for Files."
  );
});

test("a switch to an account connected somewhere other than this page says it moves nothing to it yet", () => {
  const moves = {
    ...COPIED,
    kept_for: "home",
    sign_in_to_switch_accounts: ["work"],
  } as const;
  const kept = { ...moves, on_allow: true } as const;
  const all = ["acme", "acme-2"];
  assert.equal(
    switchSaid(all, moves),
    "This account was connected somewhere other than this page. Sign it in again here first. Until then Acme can stop working on this server."
  );
  assert.equal(
    switchSaid(all, kept),
    "Acme stops working on this server at once, until you sign in to this account again on this page, then review and allow it. Switching back needs a new Allow too."
  );
  // One sign-in is enough for both, and is asked for once.
  assert.equal(
    switchSaid(all, moves, besideAcme("acme-2", "Files", kept)),
    "Files stops working on this server at once, until you sign in to this account again on this page, then review and allow it. Acme can stop working too until you have signed in. Switching back needs a new Allow for Files."
  );
  // Nothing has moved, so what is not turned on has not stopped yet either.
  assert.equal(
    switchSaid(["acme"], moves, besideAcme("acme-2", "Files", moves)),
    "This account was connected somewhere other than this page. Sign it in again here first. Until then Acme can stop working on this server. Files isn't turned on for this account and can stop working on this server."
  );
  // Its own copy, from before, is not kept current either; one it may keep is not said to stop.
  assert.equal(
    switchSaid(all, { ...moves, kept_for: "work" }),
    "This account was connected somewhere other than this page. Sign it in again here first. Until then Acme can stop working on this server."
  );
  assert.equal(switchSaid(all, { ...COPIED, kept_for: "work" }), undefined);
  // Another account's sign-in says nothing of this one.
  assert.equal(
    switchSaid(all, { ...moves, sign_in_to_switch_accounts: ["other"] }),
    undefined
  );
  // A key connect took over moves by itself, and still waits for a sign-in where an Allow is asked.
  const { sign_in_to_switch_accounts: _elsewhere, ...takenOver } = moves;
  assert.equal(
    switchSaid(all, takenOver, besideAcme("acme-2", "Files", kept)),
    "Files stops working on this server at once, until you sign in to this account again on this page, then review and allow it. Switching back needs a new Allow too."
  );
});

/** What the page says before work, which needs a sign-in, becomes the default. */
const signedOutSaid = (
  declared: NonNullable<ServiceEntry["declared"]>,
  ...others: readonly ServiceEntry[]
) => {
  const [suite] = suitesOf(
    [{ ...service("acme", "Acme", "sign_in"), declared }, ...others],
    [
      worked("home"),
      { ...worked("work"), default: false, status: "needs_sign_in" },
    ]
  );
  const work = suite?.accounts.find((each) => each.account === "work");
  assert.ok(suite !== undefined && work !== undefined);
  return lostBySwitch(suite, work);
};

test("a switch to an account that needs a sign-in says so, and what may stop until it has one", () => {
  const moves = { ...COPIED, kept_for: "home" } as const;
  const kept = { ...moves, on_allow: true } as const;
  assert.equal(
    signedOutSaid(moves),
    "This account needs a sign-in first. Until then Acme can stop working on this server."
  );
  assert.equal(
    signedOutSaid(kept),
    "Acme stops working on this server at once, until you sign in to this account again, then review and allow it. Switching back needs a new Allow too."
  );
  // An Allow ends whatever the others do.
  assert.equal(
    signedOutSaid(moves, besideAcme("acme-2", "Files", kept)),
    "This account needs a sign-in first. Until then Acme can stop working on this server. Files isn't turned on for this account, so it stops working on this server. Switching back needs a new Allow for Files."
  );
  // Nothing has switched before the sign-in, so what is not turned on has not stopped yet either.
  assert.equal(
    signedOutSaid(moves, besideAcme("acme-2", "Files", moves)),
    "This account needs a sign-in first. Until then Acme can stop working on this server. Files isn't turned on for this account and can stop working on this server."
  );
});
