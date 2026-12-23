// How a key service's account reads on the Connections page, from what connect's lists answer: an
// account whose service says nobody's name shows the name it has and nothing under it, and a key
// nobody has checked reads Not checked (never Connected) until its first use says
// whether it works, counted neither connected nor needing the person until then.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  accountLook,
  accountTitle,
  canCheckNow,
  checkLine,
  done,
  needsAttention,
  renameStart,
  renameInput,
  suiteLook,
  servicesOn,
  uncheckedLine,
  noteOf,
} from "../ui/src/look.ts";
import { nextStep } from "../ui/src/next-step.ts";
import { serviceRows } from "../ui/src/service-list.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { Account, ServiceEntry, SuiteRow } from "../ui/src/suites.ts";
import { countsOf, servicesLine, tabsOf } from "../ui/src/tally.ts";

const BASE = "https://engine.example.com:3111";

const EXA: ServiceEntry = {
  accounts: [],
  id: "exa",
  name: "Exa",
  shown_by_use: true,
  sign_in_url: `${BASE}/connect/start?service=exa`,
  suite: "exa",
  suite_name: "Exa",
  takes: "key",
};

/** An Exa key nobody has checked, as connect::accounts::list answers it. */
const exaAccount = (account: string, more: Partial<Account> = {}): Account => ({
  account,
  connected_at: "2026-12-20T09:00:00Z",
  default: true,
  identity: { id: "key:0123456789abcdef", name: account },
  identity_unknown: true,
  key_unchecked: true,
  proof: "none",
  labels: [],
  named: false,
  scopes: [],
  service: "exa",
  services: ["exa"],
  sign_in_url: `${BASE}/connect/start?service=exa&account=${account}`,
  status: "connected",
  ...more,
});

/** The same account once a request with its key went through: no longer unchecked. */
const workedOnce = (account: Account): Account => {
  const { key_unchecked: _unchecked, ...rest } = account;
  return { ...rest, proof: "proved", proved_at: "2026-12-20T09:05:00Z" };
};

/** The same account with an identity its service said. */
const knownAs = (account: Account, name: string): Account => {
  const { identity_unknown: _unknown, ...rest } = account;
  return { ...rest, identity: { id: "u7", name } };
};

const exaSuite = (...accounts: readonly Account[]): SuiteRow => {
  const [suite] = suitesOf([EXA], accounts);
  assert.ok(suite, "Exa is a row");
  return suite;
};

const only = (suite: SuiteRow) => {
  const [row] = suite.accounts;
  assert.ok(row, "the suite has an account");
  return row;
};

const UNCHECKED_LINE = "It shows as connected once Exa has answered.";

test("an account whose service says nobody's name is titled by its name, with nothing under it", () => {
  // Named by connect from the provisional name a link starts with, as connect from before kept it.
  const unnamed = only(
    exaSuite(
      exaAccount("exa", {
        identity: { id: "key:0123456789abcdef", name: "new-1a2b3c4d" },
      })
    )
  );
  assert.deepEqual(accountTitle(unnamed), { title: "Exa" });
  assert.deepEqual(renameStart(unnamed), { initial: "", placeholder: "Exa" });
  const named = only(exaSuite(exaAccount("work", { named: true })));
  assert.deepEqual(accountTitle(named), { title: "work" });
  assert.deepEqual(renameStart(named), {
    initial: "work",
    placeholder: "work",
  });
  // A service that said who the key is keeps its who under the name the person gave.
  const known = only(
    exaSuite(knownAs(exaAccount("work", { named: true }), "ada@example.com"))
  );
  assert.deepEqual(accountTitle(known), {
    title: "work",
    who: "ada@example.com",
  });
});

test("a key nothing can check reads Not checked, with what changes that, and is not counted connected", () => {
  const suite = exaSuite(exaAccount("exa"));
  const row = only(suite);
  const unchecked = { label: "Not checked", status: "disconnected" };
  assert.equal(accountLook(suite, row), null);
  assert.deepEqual(suiteLook(suite), unchecked);
  assert.equal(uncheckedLine(suite), UNCHECKED_LINE);
  assert.equal(done(suite), false, "not connected until it is used");
  assert.equal(needsAttention(suite), false, "nothing for the person to do");
  assert.equal(
    servicesLine(countsOf(tabsOf(serviceRows([suite], [])))),
    "0 of 1 connected."
  );
});

test("after its first use a key reads Connected when it worked, or Needs sign-in with why it was refused", () => {
  const worked = exaSuite(workedOnce(exaAccount("exa")));
  assert.deepEqual(accountLook(worked, only(worked)), { status: "connected" });
  assert.deepEqual(suiteLook(worked), { status: "connected" });
  assert.equal(uncheckedLine(worked), null);
  assert.equal(
    servicesLine(countsOf(tabsOf(serviceRows([worked], [])))),
    "1 of 1 connected."
  );
  const why =
    "Exa refused the key on its first use (HTTP 401). Paste a new one.";
  const refused = exaSuite(
    workedOnce(
      exaAccount("exa", {
        reason: why,
        status: "needs_sign_in",
        trouble: "key_refused",
      })
    )
  );
  const row = only(refused);
  assert.deepEqual(accountLook(refused, row), {
    label: "Needs sign-in",
    status: "error",
  });
  assert.equal(
    noteOf(refused, row),
    "Exa doesn't accept this key. Paste a new key."
  );
  assert.equal(uncheckedLine(refused), null);
  assert.equal(
    servicesLine(countsOf(tabsOf(serviceRows([refused], [])))),
    "0 of 1 connected, 1 needs attention."
  );
});

test("one checked account beside an unchecked one keeps the suite connected; each says its own", () => {
  const suite = exaSuite(
    workedOnce(exaAccount("exa")),
    exaAccount("exa-2", { default: false })
  );
  const [checked, unchecked] = suite.accounts;
  assert.ok(checked && unchecked);
  assert.deepEqual(suiteLook(suite), { status: "connected" });
  assert.deepEqual(accountLook(suite, checked), { status: "connected" });
  assert.equal(accountLook(suite, unchecked), null);
  assert.equal(uncheckedLine(suite), UNCHECKED_LINE);
});

test("three unchecked accounts show one badge and share one explanation on the suite", () => {
  const suite = exaSuite(
    exaAccount("home"),
    exaAccount("work"),
    exaAccount("other")
  );
  assert.equal(nextStep(suite), UNCHECKED_LINE);
  for (const row of suite.accounts) {
    assert.equal(accountLook(suite, row), null);
  }
  const mixed = exaSuite(workedOnce(exaAccount("work")), exaAccount("home"));
  assert.equal(nextStep(mixed), UNCHECKED_LINE);
  assert.equal(nextStep(exaSuite(workedOnce(exaAccount("home")))), null);
});

test("only the suite lists its services when every account has all of them", () => {
  const services = [EXA, { ...EXA, id: "sets", name: "Sets" }];
  const both = exaAccount("work", { services: ["exa", "sets"] });
  const [all] = suitesOf(services, [both, { ...both, account: "home" }]);
  assert.ok(all);
  for (const row of all.accounts) {
    assert.deepEqual(servicesOn(all, row), []);
  }
  const [mixed] = suitesOf(services, [
    both,
    exaAccount("home", { default: false }),
  ]);
  assert.ok(mixed);
  assert.deepEqual(
    mixed.accounts.map((row) =>
      servicesOn(mixed, row).map((service) => service.id)
    ),
    [["exa", "sets"], ["exa"]]
  );
});

test("Rename sends the account id even when the displayed name is different", () => {
  const { identity_unknown: _unknown, ...account } = exaAccount("internal", {
    identity: { id: "x", name: "Displayed" },
    named: false,
  });
  const suite = exaSuite(account);
  const input = renameInput(suite, only(suite), "New");
  assert.equal(input.who, "Displayed");
  assert.equal(input.account, "internal");
});

test("key identities from current and older pastes never show the member, provisional name or key id", () => {
  // keys.ts namedFor uses the member name, and an older placement kept the temporary identity.
  const maps: ServiceEntry = {
    ...EXA,
    id: "google-maps-geocoding",
    name: "Google Maps Geocoding",
    suite: "google-maps",
    suite_name: "Google Maps",
  };
  const quality = {
    ...maps,
    id: "google-maps-air-quality",
    name: "Google Maps Air Quality",
  };
  for (const [member, others] of [
    [maps, [quality]],
    [EXA, []],
    [
      {
        ...EXA,
        id: "firecrawl",
        name: "Firecrawl",
        suite: "firecrawl",
        suite_name: "Firecrawl",
      },
      [],
    ],
  ] as const) {
    const account = exaAccount(member.id, {
      identity: { id: "key:0123456789abcdef", name: "new-1234abcd" },
      service: member.suite,
      services: [member.id],
    });
    const { identity_unknown: _unknown, ...legacy } = account;
    for (const entry of [
      account,
      legacy,
      { ...legacy, identity: { id: "u7", name: member.id } },
      {
        ...legacy,
        account: "new-1234abcd",
        identity: { id: "u7", name: "new-1234abcd" },
      },
      { ...legacy, identity: { id: "u7", name: "0123456789abcdef" } },
      {
        ...legacy,
        identity: { id: "0123456789abcdef", name: "0123456789abcdef" },
      },
    ]) {
      const [suite] = suitesOf([member, ...others], [entry]);
      assert.ok(suite);
      const row = only(suite);
      assert.deepEqual(accountTitle(row), { title: member.suite_name });
      assert.deepEqual(renameStart(row), {
        initial: "",
        placeholder: member.suite_name,
      });
      assert.equal(renameInput(suite, row, "work").account, entry.account);
    }
  }
});

test("a display name survives the list read and a chosen alias keeps the original login", () => {
  const account = { ...exaAccount("exa-2"), display_name: "Exa 2" };
  const row = only(exaSuite(account));
  assert.deepEqual(accountTitle(row), { title: "Exa 2" });
  assert.deepEqual(
    accountTitle(
      only(exaSuite(knownAs(exaAccount("work", { named: true }), "reader")))
    ),
    { title: "work", who: "reader" }
  );
});

test("only anonymous keys share a numbered fallback, ordered by connection time then label", () => {
  const suite = exaSuite(
    exaAccount("exa-3", {
      default: true,
      connected_at: "2026-03-03T00:00:00Z",
    }),
    exaAccount("2026", {
      named: true,
      default: false,
      connected_at: "2026-03-01T00:00:00Z",
    }),
    exaAccount("exa-2", {
      default: false,
      connected_at: "2026-03-02T00:00:00Z",
    }),
    knownAs(
      exaAccount("account-1", {
        default: false,
        connected_at: "2026-03-01T00:00:00Z",
      }),
      "reader"
    ),
    exaAccount("exa", { default: false, connected_at: "2026-03-02T00:00:00Z" })
  );
  assert.deepEqual(
    Object.fromEntries(
      suite.accounts.map((row) => [row.account, accountTitle(row).title])
    ),
    {
      exa: "Exa",
      "exa-2": "Exa 2",
      "exa-3": "Exa 3",
      "2026": "2026",
      "account-1": "reader",
    }
  );
});

test("an open sign-in is said before any check, unless the account works meanwhile", () => {
  const [web] = suitesOf(
    [{ ...EXA, takes: "web" }],
    [exaAccount("exa", { proof: "checking", signing_in: {} })]
  );
  assert.ok(web);
  const waiting = "Waiting for you to sign in";
  assert.equal(accountLook(web, only(web))?.label, waiting);
  assert.equal(suiteLook(web).label, waiting);
  assert.equal(checkLine(web, only(web), Date.now()), undefined);
  assert.equal(canCheckNow(web, only(web)), false);
  const [works] = suitesOf(
    [{ ...EXA, takes: "web" }],
    [workedOnce(exaAccount("exa", { signing_in: {} }))]
  );
  assert.ok(works);
  assert.deepEqual(accountLook(works, only(works)), { status: "connected" });
});

test("an account not checked yet, or whose service is away, needs nobody; one its service refuses does", () => {
  for (const [proof, needs] of [
    ["checking", false],
    ["unreachable", false],
    ["none", false],
    ["refused", true],
    ["unpaid", true],
  ] as const) {
    assert.equal(
      needsAttention(exaSuite(exaAccount("exa", { proof }))),
      needs,
      proof
    );
  }
});

test("an account nothing can check says so; only a key whose use shows it works is said to connect", () => {
  const account = exaAccount("exa");
  const { shown_by_use: _use, ...unshown } = EXA;
  for (const takes of ["sign_in", "key"] as const) {
    const [suite] = suitesOf([{ ...unshown, takes }], [account]);
    assert.ok(suite);
    assert.equal(
      uncheckedLine(suite),
      "Nothing here can check this account yet.",
      takes
    );
  }
  assert.equal(uncheckedLine(exaSuite(account)), UNCHECKED_LINE);
});

test("beside a connect that answers no proof, an account reads as it did before", () => {
  const { proof: _proof, ...unchecked } = exaAccount("exa");
  const before = exaSuite(unchecked);
  assert.equal(suiteLook(before).label, "Not checked");
  const { key_unchecked: _unchecked, ...working } = unchecked;
  const plain = exaSuite(working);
  assert.deepEqual(suiteLook(plain), { status: "connected" });
  assert.equal(done(plain), true);
  assert.equal(checkLine(plain, only(plain), Date.now()), undefined);
  const pending = exaSuite({ ...working, check_pending: true });
  assert.deepEqual(suiteLook(pending), { status: "connected" });
  assert.match(
    checkLine(pending, only(pending), Date.now()) ?? "",
    /^Couldn't check just now\./u
  );
  const failed = exaSuite({ ...working, last_error: "Exa answered 500." });
  assert.deepEqual(suiteLook(failed), { status: "connected" });
  assert.equal(
    noteOf(failed, only(failed)),
    "Exa couldn't be checked just now."
  );
});
