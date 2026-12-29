// What connect says of its services, as the data of the one flow: the same rules for all of them.
import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import { dayOf } from "../ui/src/declared.ts";
import { done, needsAttention } from "../ui/src/look.ts";
import { whyNotRename } from "../ui/src/manage.ts";
import { statusFrom } from "../ui/src/one-flow/account-status.ts";
import { withEnd } from "../ui/src/one-flow/ends.ts";
import { menuOf, opened } from "../ui/src/one-flow/flow.ts";
import {
  accountsFrom,
  appsFrom,
  serviceFrom,
} from "../ui/src/one-flow/from-rows.ts";
import { ITS_OWN } from "../ui/src/one-flow/service.ts";
import type { Account as OneAccount } from "../ui/src/one-flow/service.ts";
import { signInFrom } from "../ui/src/one-flow/to-connect.ts";
import {
  leftOutNow,
  turnedOn,
  untickedFor,
  usesFrom,
} from "../ui/src/one-flow/uses.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { AccountRow, OAuthApp, SuiteRow } from "../ui/src/suites.ts";

const suites = suitesOf(sample.services, sample.accounts, sample.clients);
const suite = (id: string): SuiteRow => {
  const found = suites.find((each) => each.id === id);
  assert.ok(found, `the sample has ${id}`);
  return found;
};
const accountOf = (id: string): AccountRow => {
  const [row] = suite(id).accounts;
  assert.ok(row, `${id} has an account`);
  return row;
};

test("a service's kind follows from how it signs in", () => {
  assert.equal(serviceFrom(suite("google")).kind, "oauth");
  assert.equal(serviceFrom(suite("notes")).kind, "key");
  assert.equal(
    serviceFrom({ ...suite("google"), takes: "web" }).kind,
    "website"
  );
  assert.equal(
    serviceFrom({ ...suite("google"), takes: "mcp_client" }).kind,
    "mcp"
  );
  assert.equal(serviceFrom({ ...suite("google"), byCode: true }).kind, "code");
});

test("a service that waits for an app opens on the app's form, with the address to allow", () => {
  const waiting = suite("zendesk");
  assert.ok(waiting.needsApp);
  const service = serviceFrom(waiting);
  assert.equal(service.redirect, waiting.needsApp.redirect);
  assert.equal(service.automatic, undefined);
  assert.equal(opened(service, appsFrom(waiting)).step.at, "app");
});

test("a service is automatic only when it registers its app by itself", () => {
  const { givenApp: _given, needsApp: _needed, ...bare } = suite("google");
  assert.equal(serviceFrom(bare).automatic, true);
  assert.equal(
    serviceFrom({
      ...bare,
      givenApp: { redirect: "https://engine.example.com/connect/callback" },
    }).automatic,
    undefined
  );
});

test("an app names its accounts as their rows do, and an outdated one is not offered", () => {
  const google = suite("google");
  const row = accountOf("google");
  const client = {
    accounts: [row.account, "gone"],
    clientId: "client",
    isDefault: true,
    name: "Default",
    redirects: { redirect: "https://engine.example.com/connect/callback" },
    ref: "one",
    secretSet: true,
    usable: false,
  };
  const withApp = { ...google, clients: [client] };
  const [shown] = accountsFrom(withApp);
  const [app] = appsFrom(withApp);
  assert.deepEqual(
    app?.accounts.map(({ tag }) => tag),
    [shown?.name]
  );
  assert.equal(shown?.app, "one");
  assert.equal(app?.outdated, true);
});

test("a client that gets its own tokens is a key with one more field", () => {
  const notes = suite("notes");
  const service = serviceFrom({
    ...notes,
    keyHere: {
      labels: { key: "Client secret", user: "Client ID" },
      service: "notes",
    },
  });
  assert.equal(service.kind, "key");
  assert.equal(service.keyName, "Client secret");
  assert.deepEqual(service.asks, [{ label: "Client ID", name: "user" }]);
});

test("an account is in one of four states, what only the person can do first", () => {
  const google = suite("google");
  const {
    proof: _proof,
    provedAt: _at,
    seenAt: _seen,
    told: _told,
    ...row
  } = {
    ...accountOf("google"),
    needsPerson: false,
  };
  const at = "2026-02-20T12:00:00Z";
  const stateOf = (more: Partial<AccountRow>) =>
    statusFrom(google, { ...row, ...more });
  assert.deepEqual(stateOf({ proof: "proved", seenAt: at }), {
    state: "connected",
    workedAt: Date.parse(at),
  });
  assert.deepEqual(stateOf({ needsPerson: true }), {
    fix: { does: "sign-in" },
    state: "needs_sign_in",
  });
  assert.deepEqual(stateOf({ proof: "checking" }), { state: "checking" });
  assert.deepEqual(stateOf({ proof: "refused", seenAt: at }), {
    fix: { does: "sign-in" },
    state: "error",
    workedAt: Date.parse(at),
  });
  assert.deepEqual(stateOf({ proof: "unpaid" }), {
    fix: { does: "check" },
    state: "error",
  });
  assert.equal(
    stateOf({ needsPerson: true, openSignIn: { service: "gmail" } }).state,
    "needs_sign_in"
  );
  // Signing it in again takes nothing from an account that works.
  assert.equal(
    stateOf({ openSignIn: { service: "gmail" }, proof: "proved" }).state,
    "connected"
  );
  assert.equal(
    stateOf({
      needsPerson: true,
      openSignIn: { checking: true, service: "gmail" },
    }).state,
    "checking"
  );
  assert.equal(
    stateOf({ needsPerson: true, unconfirmed: { service: "gmail" } }).state,
    "error"
  );
});

test("an account with a service whose API is switched off is no working one, and has the one button", () => {
  const google = suite("google");
  const row = { ...accountOf("google"), needsPerson: false };
  const url = "https://console.cloud.google.com/flows/enableapi?apiid=a,b";
  const statusOf = (names: readonly string[], more: Partial<AccountRow> = {}) =>
    statusFrom(google, {
      ...row,
      apisOff: { names, url },
      proof: "proved",
      ...more,
    });
  assert.deepEqual(statusOf(["Gmail"]), {
    apis: true,
    fix: { does: "switch-on", url },
    said: "Gmail can't work yet: its API is switched off in the project of the app iii signs in with. Switch it on with the account that owns that project. It can take a few minutes.",
    saved: true,
    state: "error",
  });
  const said = (names: readonly string[]) => statusOf(names).said ?? "";
  assert.match(said(["Gmail", "Drive"]), /^Gmail and Drive can't .* their/u);
  assert.match(said(["A", "B", "C"]), /^A, B and C can't/u);
  assert.match(said(["A", "B", "C", "D", "E"]), /^A, B and 3 more can't/u);
  // Without the project's page there is nothing to press.
  assert.equal(
    statusOf(["Gmail"], { apisOff: { names: ["Gmail"] } }).fix,
    undefined
  );
  // It counts as one that needs the person, never as a connected one.
  const one = {
    ...google,
    accounts: [
      { ...row, apisOff: { names: ["Gmail"], url }, proof: "proved" as const },
    ],
  };
  assert.deepEqual([needsAttention(one), done(one)], [true, false]);
  // Without its app's secret the sign-in itself ends soon: that is asked for first.
  const [app] = google.clients ?? [];
  assert.ok(app);
  const lost = statusFrom(
    { ...google, clients: [app] },
    {
      ...row,
      apisOff: { names: ["Gmail"], url },
      proof: "proved",
      trouble: "app_secret_missing",
    }
  );
  assert.deepEqual([lost.state, lost.fix?.does], ["error", "app"]);
  // Where another row has the app, there is nothing to press here, and its line says where.
  const elsewhere = { ...google, appSetupOn: "Google", clients: [] };
  const apart = { ...row, trouble: "app_secret_missing" } as const;
  assert.equal(
    statusFrom(elsewhere, { ...apart, apisOff: { names: ["Gmail"], url } })
      .said,
    statusFrom(elsewhere, apart).said
  );
  // What only the person can do for the account itself comes first.
  assert.equal(
    statusOf(["Gmail"], { needsPerson: true }).state,
    "needs_sign_in"
  );
});

test("a check that got no answer leaves a working account connected, and says so", () => {
  const google = suite("google");
  const {
    provedAt: _at,
    seenAt: _seen,
    told: _told,
    ...row
  } = accountOf("google");
  const at = "2026-02-20T12:00:00Z";
  const away = { ...row, needsPerson: false, proof: "unreachable" } as const;
  assert.deepEqual(statusFrom(google, { ...away, provedAt: at, seenAt: at }), {
    state: "connected",
    unanswered: true,
    workedAt: Date.parse(at),
  });
  assert.deepEqual(statusFrom(google, away), {
    said: "Google hasn't confirmed this account yet. iii keeps trying.",
    state: "checking",
  });
});

test("where nothing shows whether an account works it has no state: only why, and what to press", () => {
  const google = suite("google");
  const {
    provedAt: _at,
    seenAt: _seen,
    told: _told,
    ...row
  } = {
    ...accountOf("google"),
    needsPerson: false,
  };
  assert.deepEqual(
    statusFrom(google, { ...row, checkEnded: true, proof: "unreachable" }),
    {
      fix: { does: "check" },
      said: "Google hasn't confirmed this account. Check it now.",
    }
  );
  assert.deepEqual(statusFrom(google, { ...row, proof: "none" }), {
    said: "Nothing here can check this account yet.",
  });
});

test("an account whose app lost its secret opens that app's form, also while it still works", () => {
  const google = suite("google");
  const [app] = google.clients ?? [];
  assert.ok(app);
  const { told: _told, ...row } = {
    ...accountOf("google"),
    needsPerson: false,
  };
  const lost = { ...row, trouble: "app_secret_missing" } as const;
  for (const proof of ["proved", "refused"] as const) {
    assert.deepEqual(
      statusFrom({ ...google, clients: [app] }, { ...lost, proof }).fix,
      { does: "app" },
      proof
    );
  }
});

test("an account nothing may use yet is an error with the one thing to press", () => {
  const google = suite("google");
  const declared: SuiteRow = {
    ...google,
    declared: {
      keptElsewhere: false,
      kind: "key",
      owner: "running",
      readers: "owner",
    },
  };
  const row = { ...accountOf("google"), needsPerson: false };
  const status = statusFrom(declared, {
    ...row,
    review: { url: "https://engine.example.com/connect/allow" },
  });
  assert.equal(status.state, "error");
  assert.deepEqual(status.fix, {
    does: "allow",
    url: "https://engine.example.com/connect/allow",
  });
  assert.match(status.said ?? "", /until you allow it/u);
});

const clientOf = (ref: string, accounts: readonly string[]): OAuthApp => ({
  accounts,
  clientId: `${ref}-id`,
  isDefault: ref === "one",
  name: ref,
  redirects: { redirect: "https://engine.example.com/connect/callback" },
  ref,
  secretSet: true,
  usable: true,
});

test("of several accounts, a row says the name approvals use wherever it shows another", () => {
  const google = suite("google");
  const row = accountOf("google");
  const first = { ...row, account: "main", title: "private" };
  const second = { ...row, account: "main-2", title: "office" };
  const own = { ...row, account: "work", named: true };
  const said = (accounts: readonly AccountRow[]) =>
    accountsFrom({ ...google, accounts }).map(({ about = [], name }) => [
      name,
      about.find((line) => line.startsWith("Approvals")),
    ]);
  assert.deepEqual(said([first, second, own]), [
    ["private", "Approvals may call it main."],
    ["office", "Approvals may call it main-2."],
    ["work", undefined],
  ]);
  // One alone is the one an approval means.
  assert.deepEqual(said([first]), [["private", undefined]]);
});

test("an account's own fixed name takes the name it was given off again, main too", () => {
  const google = suite("google");
  const row = accountOf("google");
  const first = { ...row, account: "main", title: "private" };
  const second = { ...row, account: "main-2", title: "office" };
  const both = { ...google, accounts: [first, second] };
  assert.equal(whyNotRename(both, first, "main"), null);
  assert.equal(whyNotRename(both, second, "main-2"), null);
  assert.match(whyNotRename(both, first, "main-2") ?? "", /Pick a name/u);
  assert.match(whyNotRename(both, first, "main-3") ?? "", /Pick a name/u);
  const { title: _title, ...bare } = first;
  assert.match(
    whyNotRename({ ...google, accounts: [bare] }, bare, "main") ?? "",
    /has that name already/u
  );
});

test("an account keeps its app when two are listed under its name, until the person picks one", () => {
  const google = suite("google");
  const row = accountOf("google");
  // One kept apart from it shares its name, and may be signed in through another app.
  const both = {
    ...google,
    clients: [
      clientOf("one", [row.account]),
      clientOf("two", [row.account]),
      clientOf("three", []),
    ],
  };
  const service = serviceFrom(both, row);
  const flow = opened(service, appsFrom(both), {
    app: accountsFrom(both)[0]?.app,
  });
  assert.equal(flow.app, ITS_OWN);
  const startedWith = (app: string) =>
    signInFrom(both, row, { app, asked: {}, leftOut: [] }).input.client_ref;
  assert.equal(startedWith(ITS_OWN), undefined);
  assert.equal(startedWith("two"), "two");
});

test("one signed in through another service's app offers no app and no account of its own", () => {
  const service = serviceFrom({
    ...suite("google"),
    apart: true,
    clients: [],
  });
  assert.equal(service.appElsewhere, true);
  assert.equal(menuOf(service).includes("app"), false);
  assert.equal(opened(service, []).step.at === "app", false);
});

test("what cannot be turned on now is shown off, and never asked for", () => {
  const google = suite("google");
  const row: AccountRow = {
    ...accountOf("google"),
    choice: { cannot: [], leftOut: [], on: ["gmail"], withheld: [] },
    turnOn: [],
  };
  const uses = usesFrom(google, row);
  assert.deepEqual(
    uses.map(({ fixed, id, on }) => [id, fixed, on]),
    [
      ["gmail", undefined, true],
      ["google-drive", "off", undefined],
    ]
  );
  assert.deepEqual(turnedOn(uses, []), []);
  // Showing it off is no choice of the person's: nothing new is left out.
  assert.equal(
    leftOutNow(google, row, untickedFor(google, row, undefined)),
    undefined
  );
});

test("a service that is on is turned off though an old entry still says it was left out", () => {
  const google = suite("google");
  const row: AccountRow = {
    ...accountOf("google"),
    choice: {
      cannot: [],
      leftOut: ["google-drive"],
      on: ["gmail", "google-drive"],
      withheld: [],
    },
    turnOn: [],
  };
  assert.deepEqual(leftOutNow(google, row, ["google-drive"]), ["google-drive"]);
  // The person changed nothing: the old entry alone is no choice to send.
  assert.equal(leftOutNow(google, row, []), undefined);
});

test("a service that is on, but not in the list now, is never turned off by what is saved for another", () => {
  const google = suite("google");
  const choices = google.choices?.filter(({ id }) => id !== "google-drive");
  assert.ok(choices);
  const listed: SuiteRow = { ...google, choices };
  const row: AccountRow = {
    ...accountOf("google"),
    choice: {
      cannot: [],
      leftOut: ["google-drive"],
      on: ["gmail", "google-drive"],
      withheld: [],
    },
    turnOn: [],
  };
  // Nothing was changed, so there is nothing to save.
  assert.equal(leftOutNow(listed, row, []), undefined);
  assert.deepEqual(leftOutNow(listed, row, ["gmail"]), ["gmail"]);
});

test("a working account says the day it ends, and offers a new sign-in only where one helps", () => {
  const now = new Date();
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 5, 12);
  const day = dayOf(at.toISOString(), now);
  const ends = { at: at.toISOString(), latest: false, soon: true };
  const account: OneAccount = {
    id: "main",
    name: "ada",
    status: { state: "connected", workedAt: 1 },
  };
  const fix = { does: "sign-in" };
  const shown = (
    end: Parameters<typeof withEnd>[1],
    of: OneAccount = account
  ) => {
    const { ends: line, status } = withEnd(of, end, "Board");
    return { line, status };
  };
  assert.deepEqual(shown(undefined), {
    line: undefined,
    status: account.status,
  });
  // Far off, it is a quiet line beside when it was last checked.
  assert.deepEqual(shown({ ...ends, soon: false }), {
    line: `Works until ${day}.`,
    status: account.status,
  });
  assert.deepEqual(shown(ends), {
    line: `Ends on ${day}.`,
    status: { fix, state: "connected" },
  });
  // Opening its app keeps it, and so does linking it again.
  assert.deepEqual(shown({ ...ends, open_app: true }).status, {
    fix,
    state: "connected",
  });
  // A new one ends that day too, and one that cannot be signed in again has nothing to press.
  for (const [end, of] of [
    [{ ...ends, final: true }, account],
    [ends, { ...account, cannot: ["again"] }],
  ] as const) {
    assert.deepEqual(shown(end, of).status, { state: "connected" });
  }
  // One whose APIs are switched off is signed in: it says the day too, and keeps its own button.
  const lacking: OneAccount = {
    ...account,
    status: {
      apis: true,
      fix: { does: "switch-on", url: "https://example.com/apis" },
      state: "error",
    },
  };
  assert.deepEqual(shown(ends, lacking), {
    line: `Ends on ${day}.`,
    status: lacking.status,
  });
  assert.equal(withEnd(lacking, { ...ends, soon: false }, "Board"), lacking);
  // One that needs its person says that alone.
  const signedOut: OneAccount = {
    ...account,
    status: { state: "needs_sign_in" },
  };
  assert.equal(withEnd(signedOut, ends, "Board"), signedOut);
});

test("a service that takes no new sign-in now leaves a working account connected", () => {
  const google = suite("google");
  const closed = { ...google, notYet: "Google takes no new sign-in yet." };
  const { told: _told, ...row } = {
    ...accountOf("google"),
    needsPerson: false,
  };
  assert.equal(
    statusFrom(closed, { ...row, proof: "proved" }).state,
    "connected"
  );
  assert.deepEqual(statusFrom(closed, { ...row, proof: "checking" }), {
    said: "Google takes no new sign-in yet.",
    state: "error",
  });
});

test("an account whose end can be done away with says how in every state, with the page to open and the sign-in after it", () => {
  const at = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const for_good = {
    at: "https://console.cloud.google.com/auth/audience?project=1234567",
    because: "Google ends it after 7 days",
    fix: "Press Publish app, then sign in here once more",
  };
  const says =
    "Google ends it after 7 days. Press Publish app, then sign in here once more.";
  const ends = { at, for_good, latest: false, soon: false };
  const account: OneAccount = {
    id: "main",
    name: "ada",
    status: { state: "connected", workedAt: 1 },
  };
  const cure = { button: "Open Google's page", url: for_good.at };
  const known = withEnd(account, ends, "Google");
  assert.equal(known.ends, `Ends on ${dayOf(at)}. ${says}`);
  assert.deepEqual(known.cure, cure);
  assert.deepEqual(known.status, {
    fix: { does: "sign-in" },
    state: "connected",
    workedAt: 1,
  });
  // What its row has to press already stays: no sign-in works without the app's secret.
  for (const does of ["app", "check"] as const) {
    const own = { ...account.status, fix: { does } };
    const busy = { ...account, status: own };
    assert.deepEqual(withEnd(busy, ends, "Google").status, own);
    const soon = withEnd(busy, { at, latest: false, soon: true }, "Google");
    assert.deepEqual(soon.status.fix, { does });
  }
  // It stopped: that comes first, and the cure stands with it.
  const status = { fix: { does: "sign-in" }, state: "needs_sign_in" } as const;
  const over = { ...ends, at: "2020-01-01T00:00:00.000Z" };
  const stopped = withEnd({ ...account, status }, over, "Google");
  assert.deepEqual(
    [stopped.ends, stopped.cure, stopped.status],
    [says, cure, status]
  );
  // No page to open: what to do is said all the same.
  const plain = { ...for_good, at: "http://example.com/" };
  const without = withEnd(account, { ...ends, for_good: plain }, "Google");
  assert.equal(without.cure, undefined);
  assert.equal(without.ends, known.ends);
});
