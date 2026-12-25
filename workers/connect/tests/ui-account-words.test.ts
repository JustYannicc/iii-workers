// Every sentence an account's row can show, in every state and with every phrase connect can give for
// one: plain words for a person, never a status, a token or an endpoint.
import assert from "node:assert/strict";

import { test } from "vitest";

import { AccountProof, AccountTrouble } from "../src/contracts.ts";
import { checkPhrases } from "../src/phrases/check.ts";
import { credentialsPhrases } from "../src/phrases/credentials.ts";
import { oauthPhrases } from "../src/phrases/oauth.ts";
import { reportPhrases } from "../src/phrases/report.ts";
import { suiteReplacedPhrases } from "../src/phrases/suite-replaced.ts";
import { tokenStorePhrases } from "../src/phrases/token-store.ts";
import { webAccountsPhrases } from "../src/phrases/web-accounts.ts";
import { troubleOf } from "../src/proof.ts";
import { cantCheck, canReconnect } from "../ui/src/declared.ts";
import { listedEnds } from "../ui/src/ends-accounts.ts";
import { endsLines } from "../ui/src/ends-words.ts";
import {
  appOf,
  canCheckNow,
  done,
  needsAttention,
  noteOf,
} from "../ui/src/look.ts";
import { accountsFrom } from "../ui/src/one-flow/from-rows.ts";
import { STATE_WORDS, workedWords } from "../ui/src/one-flow/status.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { Account, ClientEntry, ServiceEntry } from "../ui/src/suites.ts";
import { keyAccount, service } from "./service-answers.ts";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const EARLIER = "2026-12-23T09:00:00.000Z";
const NOT_PLAIN = /HTTP|\b\d{3}\b|endpoint|token|\{\{/iu;

/** Every phrase connect can keep with an account, its parts the most technical connect has. */
const PHRASES = Object.entries({
  ...checkPhrases,
  ...credentialsPhrases,
  ...oauthPhrases,
  ...reportPhrases,
  ...suiteReplacedPhrases,
  ...tokenStorePhrases,
  ...webAccountsPhrases,
}).map(([id, phrase]) => ({
  id,
  text: phrase
    .replaceAll(/\{\{(?:service|suite)\}\}/gu, "Exa")
    .replaceAll("{{what}}", "sign-in")
    .replaceAll("{{answer}}", "HTTP 429, too many requests")
    .replaceAll(/\{\{[a-z]+\}\}/gu, "the token endpoint answered HTTP 403"),
}));

/** An account's trouble as connect tells it: the sentence for agents, and its name where it has one. */
const told = ({ id, text }: (typeof PHRASES)[number]) => {
  const trouble = troubleOf({ id });
  return trouble === undefined ? { text } : { text, trouble };
};
const LAST_ERRORS: readonly Partial<Account>[] = [
  {},
  ...PHRASES.map(told).map(({ text, ...rest }) => ({
    last_error: text,
    ...rest,
  })),
  ...AccountTrouble.literals.map((trouble) => ({ trouble })),
];
/** Why an account needs the person is a sentence; its detail, a fragment, is only ever last_error. */
const REASONS: readonly Partial<Account>[] = PHRASES.filter(
  ({ id, text }) =>
    /^[A-Z].*\.$/u.test(text) &&
    // Said of a connected account alone.
    id !== "check.unpaid"
)
  .map(told)
  .map(({ text, ...rest }) => ({ reason: text, ...rest }));

const { key_unchecked: _unchecked, ...ACCEPTED } = keyAccount("exa");
const key = service("exa", "Exa", "key");
const signedIn = service("exa", "Exa", "sign_in");
const declared = { kind: "key", owner: "running", readers: "owner" } as const;
const app: ClientEntry = {
  accounts_bound: [],
  client_id: "example",
  client_ref: "app_example",
  default: true,
  name: "Work",
  redirect_uri: "https://engine.example.com/connect/callback",
  secret_set: false,
  services: ["exa"],
  state: "set",
  suite: "exa",
};

interface Kind {
  readonly clients?: readonly ClientEntry[];
  readonly entry: ServiceEntry;
}
const KINDS = {
  "a client ID and secret": {
    entry: {
      ...key,
      key_labels: { key: "Client secret", user: "Client ID" },
    },
  },
  "a declared key": { entry: { ...key, declared } },
  "a declared key connect can't keep current": {
    entry: { ...key, declared: { ...declared, held: true } },
  },
  "a declared key nothing in iii reads": {
    entry: { ...key, declared: { ...declared, readers: "none" } },
  },
  "a declared key whose place holds one it may not read": {
    entry: { ...key, declared: { ...declared, kept_unreadable: true } },
  },
  "a declared key whose worker is stopped": {
    entry: { ...key, declared: { ...declared, owner: "not_running" } },
  },
  "a key": { entry: key },
  "a service that can't be connected yet": {
    entry: { ...signedIn, connecting: { not_yet: "Exa is not ready." } },
  },
  "a sign-in": { entry: signedIn },
  "a sign-in with an app": { clients: [app], entry: signedIn },
  "a website": { entry: service("exa", "Exa", "web") },
} satisfies Readonly<Record<string, Kind>>;

/** The state and the lines of one account's row, and what the row offers. */
const shown = ({ clients = [], entry }: Kind, more: Partial<Account>) => {
  const [suite] = suitesOf([entry], [{ ...ACCEPTED, ...more }], clients);
  const [row] = suite?.accounts ?? [];
  assert.ok(suite && row);
  const [account] = accountsFrom(suite);
  assert.ok(account);
  const { status } = account;
  return {
    badge: status.state && STATE_WORDS[status.state],
    cantCheck: cantCheck(suite, row),
    fix: status.fix?.does,
    lines: [
      workedWords(status, NOW) ?? [],
      // Of who it is, its row says the day it was added.
      (account.about ?? []).filter((line) => !line.startsWith("Added on")),
      status.said ?? [],
    ].flat(),
    note: noteOf(suite, row),
    offers: {
      appSetup: status.fix?.does === "app",
      checkNow: account.checks === true && canCheckNow(suite, row),
      signInAgain: canReconnect(suite, row),
    },
  };
};

/** What a line tells the person to do, by what their row must offer for it. */
const ADVICE = {
  appSetup: /client secret.*Give it again/u,
  checkNow: /check it (?:here|now)/iu,
  signInAgain:
    /sign(?:ing)? (?:it )?in again|paste a|give (?:it|them|a client|a key)|link it again/iu,
} as const;
/** Sentences that speak of these to say they are not needed, or don't help. */
const NOT_ADVICE =
  /You don't have to sign in again\.|Signing in again won't help|app\. Give it again/gu;

/** What a row says while connect goes on checking, and only then. */
const ASKS_AGAIN = /iii (?:asks again|keeps trying)/u;

const STATES: readonly Partial<Account>[] = [
  ...AccountProof.literals,
  undefined,
].flatMap((proof) =>
  [{}, { proved_at: EARLIER }].flatMap((time) =>
    [{}, { check_pending: true as const }, { check_ended: true as const }].map(
      (end) => ({
        ...time,
        ...end,
        ...(proof === undefined ? undefined : { proof }),
        status: "connected" as const,
      })
    )
  )
);
const EVERY: readonly Partial<Account>[] = [
  ...STATES.flatMap((state) =>
    LAST_ERRORS.map((failed) => ({ ...state, ...failed }))
  ),
  ...REASONS.flatMap((reason) => [
    { ...reason, status: "needs_sign_in" as const },
    {
      ...reason,
      not_confirmed: true as const,
      status: "needs_sign_in" as const,
    },
  ]),
];

test.each(Object.entries(KINDS))(
  "every line of %s is plain, and tells the person only what its row offers",
  (_name, kind) => {
    const seen = new Set<string>();
    const wrong = new Set<string>();
    for (const state of EVERY) {
      const { cantCheck: silent, lines, note, offers } = shown(kind, state);
      for (const line of lines) {
        seen.add(line);
        const advice = line.replaceAll(NOT_ADVICE, "");
        if (
          NOT_PLAIN.test(line) ||
          (ADVICE.checkNow.test(advice) && !offers.checkNow) ||
          (ADVICE.appSetup.test(line) && !offers.appSetup) ||
          (ASKS_AGAIN.test(line) &&
            (state.status === "needs_sign_in" || state.check_ended === true) &&
            // A renewal costs nothing, so its hourly asking never ends.
            state.trouble !== "renewal_refused") ||
          (state.not_confirmed !== true &&
            ADVICE.signInAgain.test(advice) &&
            !offers.signInAgain)
        ) {
          wrong.add(line);
        }
      }
      if (silent && note !== undefined) {
        wrong.add(`beside what nothing can tell: ${note}`);
      }
    }
    assert.ok(seen.size > 4, [...seen].join("\n"));
    assert.deepEqual([...wrong], []);
  }
);

// The words themselves, by kind and state: what the person reads.
const WAS = { proved_at: EARLIER } as const;
const PAID = { check_ended: true } as const;
const KEEPS =
  "Exa keeps refusing to renew this sign-in. iii asks again every hour";
const KEPT = "a declared key whose place holds one it may not read";
const cases: readonly [
  keyof typeof KINDS,
  Partial<Account>,
  string | undefined,
  readonly string[],
][] = [
  [
    "a key",
    { proof: "unreachable" },
    "Checking",
    ["Exa hasn't confirmed this account yet. iii keeps trying."],
  ],
  [
    "a key",
    { ...PAID, proof: "unreachable" },
    undefined,
    ["Exa hasn't confirmed this account. Check it now."],
  ],
  [
    "a key",
    { proof: "refused" },
    "Error",
    [
      "Exa refuses this key. iii asks again by itself. If it stays this way, paste a new key.",
    ],
  ],
  [
    "a sign-in",
    { proof: "refused" },
    "Error",
    [
      "Exa refuses this sign-in. iii asks again by itself. If it stays this way, sign in again.",
    ],
  ],
  [
    KEPT,
    { proof: "refused" },
    "Error",
    ["Exa refuses this key. iii asks again by itself."],
  ],
  [
    "a key",
    { ...PAID, proof: "refused" },
    "Error",
    [
      "Exa refuses this key. Paste a new key, or check it here once that is sorted out at Exa.",
    ],
  ],
  [
    "a key",
    { proof: "unpaid" },
    "Error",
    [
      "Exa wants a payment before it answers. Sort that out at Exa. iii asks again by itself.",
    ],
  ],
  [
    "a key",
    { ...PAID, proof: "unpaid" },
    "Error",
    [
      "Exa wants a payment before it answers. Sort that out at Exa, then check it here.",
    ],
  ],
  [
    "a sign-in",
    { proof: "refused", trouble: "access_missing" },
    "Error",
    [
      "Exa doesn't allow what iii needs with this account. iii asks again by itself. If it stays this way, sign in again and allow that access.",
    ],
  ],
  [
    "a key",
    { proof: "refused", trouble: "access_missing" },
    "Error",
    [
      "Exa doesn't allow what iii needs with this account. iii asks again by itself. If it stays this way, paste a key that has that access.",
    ],
  ],
  [
    KEPT,
    { proof: "refused", trouble: "access_missing" },
    "Error",
    [
      "Exa doesn't allow what iii needs with this account. iii asks again by itself.",
    ],
  ],
  [
    "a client ID and secret",
    { proof: "refused", trouble: "access_missing" },
    "Error",
    [
      "Exa doesn't allow what iii needs with this account. iii asks again by itself. If it stays this way, give a client ID and secret that have that access.",
    ],
  ],
  [
    "a key",
    { ...PAID, proof: "refused", trouble: "access_missing" },
    "Error",
    [
      "Exa doesn't allow what iii needs with this account. Paste a key that has that access, or check it here once that is sorted out at Exa.",
    ],
  ],
  [
    "a key",
    { status: "needs_sign_in", trouble: "access_missing" },
    "Needs sign-in",
    [
      "Exa doesn't allow what iii needs with this account. Paste a key that has that access.",
    ],
  ],
  [
    KEPT,
    { status: "needs_sign_in", trouble: "access_missing" },
    "Needs sign-in",
    ["Exa doesn't allow what iii needs with this account."],
  ],
  [
    "a declared key whose worker is stopped",
    { proof: "refused", trouble: "access_missing" },
    undefined,
    [],
  ],
  [
    "a sign-in",
    { proof: "refused", trouble: "renewal_refused" },
    "Error",
    [`${KEEPS}; signing in again fixes it at once.`],
  ],
  [
    "a client ID and secret",
    { proof: "refused", trouble: "renewal_refused" },
    "Error",
    [
      "Exa refuses this client ID and secret. iii asks again by itself. If it stays this way, give them again.",
    ],
  ],
  [
    "a client ID and secret",
    { status: "needs_sign_in", trouble: "key_refused" },
    "Needs sign-in",
    ["Exa doesn't accept this client ID and secret. Give them again."],
  ],
  [
    "a sign-in with an app",
    { ...WAS, proof: "refused", trouble: "app_secret_missing" },
    "Error",
    [
      "Last worked 3 hours ago.",
      "iii no longer has the client secret of Exa's app. Give it again.",
    ],
  ],
  [
    "a sign-in with an app",
    { ...WAS, proof: "proved", trouble: "app_secret_missing" },
    "Connected",
    [
      "Checked 3 hours ago",
      "iii no longer has the client secret of Exa's app. Give it again.",
    ],
  ],
  [
    "a sign-in",
    { ...WAS, proof: "unreachable", trouble: "saved_unreadable" },
    "Connected",
    [
      "Last checked 3 hours ago.",
      "iii isn't allowed to read what's saved for this account, so it can't check it. Whoever runs this server needs to allow that.",
    ],
  ],
  [
    "a key",
    { proof: "unreachable", trouble: "saved_unreadable" },
    undefined,
    [
      "iii isn't allowed to read what's saved for this account, so it can't check it. Whoever runs this server needs to allow that.",
    ],
  ],
];
test.each(cases)("%s that is %j says %s: %j", (kind, stands, badge, lines) => {
  const said = shown(KINDS[kind], {
    last_error: "Exa answered HTTP 403, does not allow it",
    ...stands,
  });
  assert.equal(said.badge, badge);
  assert.deepEqual(said.lines, lines);
});

test("a sign-in whose app lacks its secret isn't sent to sign in first: that fails for the same reason", () => {
  const { fix } = shown(KINDS["a sign-in with an app"], {
    proof: "refused",
    trouble: "app_secret_missing",
  });
  assert.equal(fix, "app");
});

test("one whose app lacks its secret needs attention while it still works", () => {
  const { entry } = KINDS["a sign-in with an app"];
  const of = (more: Partial<Account>) =>
    suitesOf([entry], [{ ...ACCEPTED, ...more, proof: "proved" }], [app])[0] ??
    assert.fail();
  assert.equal(needsAttention(of({})), false);
  assert.equal(needsAttention(of({ trouble: "app_secret_missing" })), true);
});

test.each([
  ["running", true],
  ["not_running", false],
] as const)(
  "one of a declared service whose worker is %s needs attention for it: %s",
  (owner, needs) => {
    const { entry } = KINDS["a sign-in with an app"];
    const [suite] = suitesOf(
      [{ ...entry, declared: { ...declared, owner } }],
      [{ ...ACCEPTED, proof: "proved", trouble: "app_secret_missing" }],
      [app]
    );
    assert.ok(suite);
    assert.equal(needsAttention(suite), needs);
  }
);

test.each([
  ["at an address this server doesn't allow", { site_blocked: true }, false],
  ["of a service that takes no new sign-ins", {}, true],
] as const)(
  "the tab counts a working account without its app's secret as the list does: one %s",
  (_what, more, needs) => {
    const entry = { ...signedIn, declared };
    const later = { ...entry, connecting: { not_yet: "Exa is not ready." } };
    const account: Account = {
      ...ACCEPTED,
      ...more,
      proof: "proved",
      trouble: "app_secret_missing",
    };
    const suites = [...suitesOf([needs ? later : entry], [account], [app])];
    const [suite] = suites;
    assert.ok(suite);
    const listed = endsLines(
      listedEnds(
        [{ apps: [], mcp: [], name: "Exa", steps: [], suites, unserved: [] }],
        { accounts: [account], phases: {}, waiting: [] }
      ).map(({ shown: ends }) => ends)
    );
    assert.equal(listed.length === 1, needs);
    assert.equal(needsAttention(suite), needs);
  }
);

const OFF = {
  apis_off: { services: ["exa"], url: "https://example.com/apis" },
};
const NOT_READY = { connecting: { not_yet: "Exa is not ready." } };

test.each<{
  readonly kind: string;
  readonly entry?: Partial<ServiceEntry>;
  /** What the list says of it; nothing where its row says something else first. */
  readonly line: RegExp | undefined;
  readonly more?: readonly ServiceEntry[];
  readonly over?: Partial<Account>;
  /** The tab counts it for what its row says first, which the list does not name. */
  readonly tabAlone?: true;
}>([
  { kind: "a working one", line: /API is switched off/u },
  {
    kind: "one whose app lost its secret as well",
    line: /client secret/u,
    over: { trouble: "app_secret_missing" },
  },
  {
    kind: "one to be paid for as well",
    line: /payment/u,
    over: { proof: "unpaid" },
  },
  {
    kind: "one its service refuses as well",
    line: undefined,
    over: { proof: "refused" },
    tabAlone: true,
  },
  {
    kind: "one to be paid for while what it has on takes no new sign-in",
    line: undefined,
    more: [{ ...signedIn, ...NOT_READY, id: "exa-later", name: "Exa later" }],
    over: { proof: "unpaid", services: ["exa-later"] },
    tabAlone: true,
  },
  {
    entry: NOT_READY,
    kind: "one to be paid for of a service that takes no new sign-ins",
    line: undefined,
    over: { proof: "unpaid" },
  },
  {
    entry: {
      inputs: [
        {
          kind: "text",
          label: "Password",
          name: "password",
          purpose: "Only for one thing.",
        },
      ],
    },
    kind: "one that waits for something the person gives",
    line: undefined,
    over: { inputs_asked: [{ input: "exa:password" }] },
    tabAlone: true,
  },
  {
    entry: { declared: { ...declared, review_accounts: [{ account: "exa" }] } },
    kind: "one nothing may use until the person allows it",
    line: undefined,
    tabAlone: true,
  },
  {
    kind: "one that has to sign in first",
    line: /sign in again/u,
    over: { status: "needs_sign_in" },
  },
  {
    kind: "one at an address this server doesn't allow",
    line: undefined,
    over: { site_blocked: true },
  },
  {
    entry: NOT_READY,
    kind: "a working one of a service that takes no new sign-ins",
    line: /API is switched off/u,
  },
  {
    entry: NOT_READY,
    kind: "one of such a service that no check has shown to work",
    line: undefined,
    over: { proof: "none" },
  },
  {
    entry: { declared },
    kind: "one of a declared service",
    line: /API is switched off/u,
  },
  {
    entry: { declared: { ...declared, owner: "not_running" } },
    kind: "one of a declared service whose worker is stopped",
    line: undefined,
  },
])(
  "the list names an account for its APIs where its row says that first: $kind",
  ({ entry = {}, line, more = [], over = {}, tabAlone = false }) => {
    const account: Account = {
      ...ACCEPTED,
      ...OFF,
      proof: "proved",
      ...over,
    };
    const suites = [
      ...suitesOf([{ ...signedIn, ...entry }, ...more], [account], [app]),
    ];
    const [suite] = suites;
    assert.ok(suite);
    const [listed] = accountsFrom(suite);
    const lines = endsLines(
      listedEnds(
        [{ apps: [], mcp: [], name: "Exa", steps: [], suites, unserved: [] }],
        { accounts: [account], phases: {}, waiting: [] }
      ).map(({ shown: ends }) => ends)
    );
    assert.equal(needsAttention(suite), tabAlone || line !== undefined);
    // Nor does one that lacks an API make its service count as connected.
    assert.equal(done(suite) && listed?.status.apis === true, false);
    assert.equal(lines.length, line === undefined ? 0 : 1);
    assert.equal(
      lines[0]?.text.includes("API is switched off") === true,
      listed?.status.apis === true
    );
    assert.match(lines[0]?.text ?? "", line ?? /^$/u);
  }
);

/** The apps an account may have been signed in through, as connect lists them. */
const { client_id: _appId, client_ref: _appRef, ...noApp } = app;
const other = { ...app, client_ref: "other", default: false, name: "Other" };
const bound = { accounts_bound: ["exa"] };
const APPS = {
  "its app": [{ ...app, ...bound }],
  "no app any more": [{ ...noApp, state: "needed" }],
  "no app to speak of": [],
  "one of two, not known which": [app, other],
  "two of one name": [
    { ...app, ...bound },
    { ...other, ...bound },
  ],
} satisfies Readonly<Record<string, readonly ClientEntry[]>>;
/** What else can be so of an account whose app lost its secret. */
const BESIDE: readonly Partial<Account>[] = [
  {},
  { inputs_asked: [{ input: "exa:password" }] },
  { delivery_pending: true },
  { services: [] },
  { site_blocked: true },
  { not_confirmed: true, status: "needs_sign_in" },
];
const REVIEWED = { ...declared, review_accounts: [{ account: "exa" }] };
const KINDS_OF_ROWS = {
  ...KINDS,
  "a declared sign-in": { entry: { ...signedIn, declared } },
  "a declared sign-in not allowed yet": {
    entry: { ...signedIn, declared: REVIEWED },
  },
  "a declared sign-in whose key can't be read": {
    entry: { ...signedIn, declared: { ...declared, kept_unreadable: true } },
  },
} satisfies Readonly<Record<string, Kind>>;

test.each(
  Object.entries(KINDS_OF_ROWS).flatMap(([kind, { entry }]) =>
    Object.entries<readonly ClientEntry[]>(APPS).map(
      ([apps, clients]) => [kind, apps, entry, clients] as const
    )
  )
)(
  "every line that asks for %s's secret, with %s, has the button for it or says where",
  (_kind, _apps, entry, clients) => {
    const wrong = new Set<string>();
    const withInput = {
      ...entry,
      inputs: [
        {
          kind: "text" as const,
          label: "Password",
          name: "password",
          purpose: "Only for one thing.",
        },
      ],
    };
    for (const state of [...STATES, { status: "needs_sign_in" as const }]) {
      for (const beside of BESIDE) {
        const account: Account = {
          ...ACCEPTED,
          ...state,
          ...beside,
          trouble: "app_secret_missing",
        };
        const suites = [...suitesOf([withInput], [account], clients)];
        const [suite] = suites;
        const [row] = suite?.accounts ?? [];
        assert.ok(suite && row);
        const all = listedEnds(
          [{ apps: [], mcp: [], name: "Exa", steps: [], suites, unserved: [] }],
          { accounts: [account], phases: {}, waiting: [] }
        );
        const [line] = endsLines(all.map(({ shown: ends }) => ends));
        const [listed] = accountsFrom(suite);
        assert.ok(listed);
        const { state: said } = listed.status;
        if (line?.text.includes("client secret") !== true) {
          continue;
        }
        const leads =
          (line.button === "Give the secret" &&
            appOf(suite, row) !== undefined) ||
          (line.button === "Sign in again" && suite.needsApp !== undefined) ||
          (line.button === undefined &&
            suite.clients !== undefined &&
            line.text.endsWith(" Give it for Exa, under OAuth apps."));
        if (!needsAttention(suite)) {
          wrong.add(`${line.text} (not under Needs attention)`);
        }
        if (!leads) {
          wrong.add(`${line.text} [${line.button ?? "no button"}]`);
        }
        if (line.text.includes("works for now") && said !== "connected") {
          wrong.add(`${line.text} (its row: ${said ?? "no state"})`);
        }
      }
    }
    assert.deepEqual([...wrong], []);
  }
);

test("an account keeps its words while the sign-in of another is being checked", () => {
  const [suite] = suitesOf(
    [signedIn],
    [{ ...ACCEPTED, reason: "Sign in again.", status: "needs_sign_in" }]
  );
  const [row] = suite?.accounts ?? [];
  assert.ok(suite && row);
  const waits = { ...row, again: undefined };
  assert.equal(noteOf(suite, { ...waits, settling: true }), noteOf(suite, row));
  assert.equal(noteOf(suite, waits), "This sign-in no longer works.");
});

test("the day an account was connected is never said to be when it was last checked", () => {
  // From before connect kept when a check went through: all it knows then is when it was connected.
  const { connected_at: connected } = ACCEPTED;
  const linesOf = (more: Partial<Account>) =>
    shown(KINDS["a sign-in"], { proved_at: connected, ...more });
  const missed = linesOf({ proof: "unreachable" });
  assert.equal(missed.badge, "Connected");
  assert.deepEqual(missed.lines, ["Couldn't check just now. We'll try again."]);
  for (const proof of ["refused", "unpaid"] as const) {
    assert.doesNotMatch(linesOf({ proof }).lines.join(" "), /Last/u, proof);
  }
  assert.doesNotMatch(
    linesOf({ proof: "unreachable", trouble: "saved_unreadable" }).lines.join(
      " "
    ),
    /Last/u
  );
  assert.doesNotMatch(
    linesOf({ proof: "proved", trouble: "app_secret_missing" }).lines.join(" "),
    /Checked/u
  );
  // Checked since, it says so again, and one just connected was asked then.
  assert.deepEqual(
    linesOf({ proof: "unreachable", proved_at: EARLIER }).lines,
    ["Couldn't check just now. Last checked 3 hours ago."]
  );
  assert.match(linesOf({ proof: "proved" }).lines.join(" "), /^Checked /u);
});

test("an address the server doesn't allow is said before an older trouble", () => {
  const blocked = "Exa's address isn't allowed on this server any more.";
  const { lines } = shown(KINDS["a key"], {
    reason: blocked,
    site_blocked: true,
    status: "needs_sign_in",
    trouble: "key_refused",
  });
  assert.deepEqual(lines, [blocked]);
});

test("a check that got no answer never says in one line that it was checked just now", () => {
  const { lines } = shown(KINDS["a sign-in"], {
    proof: "unreachable",
    proved_at: new Date(NOW - 20_000).toISOString(),
  });
  assert.deepEqual(lines, ["Couldn't check just now. We'll try again."]);
  const stopped = shown(KINDS["a sign-in"], {
    proof: "unreachable",
    proved_at: new Date(NOW - 20_000).toISOString(),
    trouble: "saved_unreadable",
  });
  assert.doesNotMatch(stopped.lines.join(" "), /just now/u);
});

test("one kept apart from the row that has its app's setup names that row", () => {
  const google = {
    ...service("google", "Google", "sign_in"),
    suite: "google",
    suite_name: "Google",
  };
  const cloud: ServiceEntry = {
    ...service("google-cloud", "Projects", "sign_in"),
    apart: { because: "Google Cloud is asked for alone.", with: "google" },
    suite: "google-cloud",
    suite_name: "Google Cloud",
  };
  const account: Account = {
    ...ACCEPTED,
    proof: "refused",
    service: "google-cloud",
    services: ["google-cloud"],
    trouble: "app_secret_missing",
  };
  const noteWith = (clients: readonly ClientEntry[]) => {
    const suite = suitesOf([google, cloud], [account], clients).find(
      ({ id }) => id === "google-cloud"
    );
    const [row] = suite?.accounts ?? [];
    assert.ok(suite && row);
    // Signing in again fails for the same reason: where the form is known, only that is said.
    const [listed] = accountsFrom(suite);
    assert.notEqual(listed?.status.fix?.does, "app");
    if (suite.appSetupOn !== undefined) {
      assert.notEqual(listed?.status.fix?.does, "sign-in");
    }
    return noteOf(suite, row);
  };
  const gone = "iii no longer has the client secret of Google Cloud's app.";
  assert.equal(
    noteWith([{ ...app, services: ["google"], suite: "google" }]),
    `${gone} Give it again for Google, under OAuth apps.`
  );
  assert.equal(noteWith([]), gone);
  // That row has no such form while its app was never given.
  const { client_id: _id, client_ref: _ref, ...none } = app;
  assert.equal(
    noteWith([
      { ...none, services: ["google"], state: "needed", suite: "google" },
    ]),
    gone
  );
});
