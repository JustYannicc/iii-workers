// How a key service's account reads on the Connections page, from what connect's lists answer: an
// account whose service says nobody's name shows the name it has and nothing under it, and a key
// nobody has checked has no state (never Connected) until its first use says whether it works,
// counted neither connected nor needing the person until then.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  accountTitle,
  done,
  needsAttention,
  renameInput,
  renameWords,
} from "../ui/src/look.ts";
import { accountsFrom } from "../ui/src/one-flow/from-rows.ts";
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

/** What the row says of each account's state. */
const statesOf = (suite: SuiteRow) =>
  accountsFrom(suite).map(({ status }) => status.state);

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
  const named = only(exaSuite(exaAccount("work", { named: true })));
  assert.deepEqual(accountTitle(named), { title: "work" });
  // A service that said who the key is keeps its who under the name the person gave.
  const known = only(
    exaSuite(knownAs(exaAccount("work", { named: true }), "ada@example.com"))
  );
  assert.deepEqual(accountTitle(known), {
    title: "work",
    who: "ada@example.com",
  });
  const [shown] = accountsFrom(
    exaSuite(knownAs(exaAccount("work", { named: true }), "ada@example.com"))
  );
  assert.equal(shown?.name, "work");
  assert.deepEqual(shown.called?.details, ["ada@example.com"]);
  assert.equal(shown.about, undefined);
});

test("a key nothing can check has no state, says what changes that, and is not counted connected", () => {
  const suite = exaSuite(exaAccount("exa"));
  assert.deepEqual(accountsFrom(suite)[0]?.status, { said: UNCHECKED_LINE });
  assert.equal(done(suite), false, "not connected until it is used");
  assert.equal(needsAttention(suite), false, "nothing for the person to do");
  assert.equal(
    servicesLine(countsOf(tabsOf(serviceRows([suite], [])))),
    "0 of 1 connected."
  );
});

test("after its first use a key reads Connected when it worked, or Needs sign-in with why it was refused", () => {
  const worked = exaSuite(workedOnce(exaAccount("exa")));
  assert.deepEqual(statesOf(worked), ["connected"]);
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
  assert.deepEqual(statesOf(refused), ["needs_sign_in"]);
  assert.deepEqual(accountsFrom(refused)[0]?.about?.slice(1), [
    "Exa doesn't accept this key. Paste a new key.",
  ]);
  assert.equal(
    servicesLine(countsOf(tabsOf(serviceRows([refused], [])))),
    "0 of 1 connected, 1 needs attention."
  );
});

test("an account that works beside one nobody checked: the service counts as connected, and each says its own", () => {
  const suite = exaSuite(
    workedOnce(exaAccount("exa")),
    exaAccount("exa-2", { default: false })
  );
  assert.equal(done(suite), true);
  assert.deepEqual(statesOf(suite), ["connected", undefined]);
});

test("Rename sends the account id even when the displayed name is different", () => {
  const { identity_unknown: _unknown, ...account } = exaAccount("internal", {
    identity: { id: "x", name: "Displayed" },
    named: false,
  });
  const suite = exaSuite(account);
  const input = renameInput(suite, only(suite), "New");
  assert.deepEqual(input.who, { live: "", open: "Displayed" });
  assert.equal(input.account, "internal");
});

test("Rename says what keeps working: everything the first time, and never what was set to the title it replaces", () => {
  const first = only(exaSuite(exaAccount("main")));
  assert.equal(
    renameWords(exaSuite(), first),
    "Only the name shown here changes. Everything set to use this account keeps working, under its fixed name main."
  );
  const titled = only(exaSuite(exaAccount("main", { title: "work" })));
  assert.equal(
    renameWords(exaSuite(), titled),
    "Anything set to the name work has to change. It still goes by its fixed name main."
  );
  // Nothing could be set to a website account's title.
  assert.match(renameWords({ takes: "web" }, titled), /^Only the name shown/u);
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
  const [waits] = accountsFrom(web);
  assert.deepEqual(waits?.status, { state: "needs_sign_in" });
  assert.equal(waits.checks, undefined);
  const [works] = suitesOf(
    [{ ...EXA, takes: "web" }],
    [workedOnce(exaAccount("exa", { signing_in: {} }))]
  );
  assert.ok(works);
  assert.deepEqual(statesOf(works), ["connected"]);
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
      accountsFrom(suite)[0]?.status.said,
      "Nothing here can check this account yet.",
      takes
    );
  }
  assert.equal(accountsFrom(exaSuite(account))[0]?.status.said, UNCHECKED_LINE);
});

test("beside a connect that answers no proof, an account reads as it did before", () => {
  const { proof: _proof, ...unchecked } = exaAccount("exa");
  assert.deepEqual(statesOf(exaSuite(unchecked)), [undefined]);
  const { key_unchecked: _unchecked, ...working } = unchecked;
  const plain = exaSuite(working);
  assert.deepEqual(accountsFrom(plain)[0]?.status, { state: "connected" });
  assert.equal(done(plain), true);
  const pending = exaSuite({ ...working, check_pending: true });
  assert.deepEqual(accountsFrom(pending)[0]?.status, {
    state: "connected",
    unanswered: true,
  });
  const failed = exaSuite({ ...working, last_error: "Exa answered 500." });
  assert.deepEqual(accountsFrom(failed)[0]?.status, {
    said: "Exa couldn't be checked just now.",
    state: "connected",
  });
});
