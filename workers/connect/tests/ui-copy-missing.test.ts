// What a row says while a copy of the account's own isn't there. Whatever else is wrong with the account
// is said in the same words, with the same button, as if the copy were: only one that would be
// plainly Connected says that it isn't handed on yet.
import assert from "node:assert/strict";

import { test } from "vitest";

import { AccountProof, AccountTrouble } from "../src/contracts.ts";
import { listedEnds } from "../ui/src/ends-accounts.ts";
import { endsLines } from "../ui/src/ends-words.ts";
import { done, needsAttention } from "../ui/src/look.ts";
import { accountsFrom } from "../ui/src/one-flow/from-rows.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { Account, ClientEntry, ServiceEntry } from "../ui/src/suites.ts";
import { service } from "./service-answers.ts";

const NOT_THERE =
  "iii couldn't hand this account on to Mail yet. It keeps trying.";

const UNCHECKED = "Nothing here can check this account yet.";

const working: Account = {
  account: "home",
  connected_at: "2026-01-01T00:00:00Z",
  default: true,
  identity: { id: "u1", name: "ada@example.com" },
  labels: [],
  named: true,
  proof: "proved",
  proved_at: "2026-01-02T00:00:00Z",
  scopes: [],
  service: "mail",
  services: ["mail"],
  sign_in_url: "https://engine.example.com/connect/start?service=mail",
  status: "connected",
};

type Declared = NonNullable<ServiceEntry["declared"]>;
const DECLARED: Declared = { kind: "key", owner: "running", readers: "owner" };

/** What an account can have wrong, as connect says it of the account. */
const OF_ACCOUNT = {
  nothing: {},
  ...Object.fromEntries(
    AccountProof.literals.map((proof) => [`proof ${proof}`, { proof }])
  ),
  ...Object.fromEntries(
    AccountTrouble.literals.flatMap((trouble) => [
      [trouble, { trouble }],
      [`${trouble}, refused`, { proof: "refused", trouble }],
    ])
  ),
  "APIs switched off": {
    apis_off: { services: ["mail"], url: "https://example.com/apis" },
  },
  "a sign-in it needs": { status: "needs_sign_in" },
  "a site that blocks it": { site_blocked: true, status: "needs_sign_in" },
  "an end soon": {
    ends: { at: "2099-12-25T12:00:00.000Z", latest: false, soon: true },
  },
  "nothing uses it": { not_used_by: "mail", not_used_service: "mail" },
} satisfies Readonly<Record<string, Partial<Account>>>;

/** The same, as connect says it of the account's copy or its service. */
const OF_SERVICE = {
  nothing: {},
  ...Object.fromEntries(
    Object.entries<Partial<Declared>>({
      "a key kept elsewhere": { kept_elsewhere_accounts: ["home"] },
      "a key it may not read": { kept_unreadable_accounts: ["home"] },
      "a row that is held": { held: true },
      "a sign-in from elsewhere": { sign_in_again_accounts: ["home"] },
      "an Allow it waits for": {
        review_accounts: [{ account: "home", url: "https://example.com/" }],
      },
      "an Allow nobody can check": { review_unknown_accounts: ["home"] },
      "what uses it is stopped": { owner: "not_running" },
    }).map(([what, over]) => [what, { declared: { ...DECLARED, ...over } }])
  ),
  "no sign-in yet": { connecting: { not_yet: "Not yet." } },
} satisfies Readonly<Record<string, Partial<ServiceEntry>>>;

const APP: ClientEntry[] = [
  {
    accounts_bound: ["home"],
    client_id: "app",
    client_ref: "app",
    default: true,
    name: "Mail",
    redirect_uri: "https://engine.example.com/connect/callback",
    secret_set: true,
    services: ["mail"],
    state: "set",
    suite: "mail",
  },
];

const shown = (
  takes: ServiceEntry["takes"],
  of: Partial<ServiceEntry>,
  over: Partial<Account>
) => {
  const mail = { ...service("mail", "Mail", takes), declared: DECLARED, ...of };
  const [suite] = suitesOf(
    [mail],
    [{ ...working, ...over }],
    takes === "key" ? [] : APP
  );
  assert.ok(suite);
  const [account] = accountsFrom(suite);
  assert.ok(account);
  const { checks, ends, off, status } = account;
  const row = { apps: [], mcp: [], steps: [], unserved: [] };
  const [line] = endsLines(
    listedEnds([{ ...row, name: "Mail", suites: [suite] }], {
      accounts: [{ ...working, ...over }],
      phases: {},
      waiting: [],
    }).map(({ shown: ends_ }) => ends_)
  );
  return {
    filed: { attention: needsAttention(suite), done: done(suite) },
    listed: line?.text,
    says: { checks, ends, fix: status.fix, off, said: status.said },
    state: status.state,
  };
};

const CASES = (["key", "sign_in"] as const).flatMap((takes) =>
  Object.entries(OF_SERVICE).flatMap(([service_, of]) =>
    Object.entries(OF_ACCOUNT).map(([account, over]) => ({
      name: `${takes}: ${service_}; ${account}`,
      of,
      over,
      takes,
    }))
  )
);

test.each(CASES)(
  "a missing copy hides nothing of an account with $name",
  ({ of, over, takes }) => {
    const plain = shown(takes, of, over);
    const missing = shown(takes, of, { ...over, delivery_pending: true });
    const tried = shown(takes, of, { ...over, use_checking: true });
    if (plain.says.said === UNCHECKED) {
      // Nothing can check it, but that its copy is missing is known.
      assert.deepEqual(missing, {
        ...plain,
        filed: { attention: true, done: false },
        says: { ...plain.says, said: NOT_THERE },
        state: "error",
      });
      assert.deepEqual(tried, plain);
      return;
    }
    if (plain.state !== "connected") {
      assert.deepEqual(missing, plain);
      assert.deepEqual([tried.says, tried.state], [plain.says, plain.state]);
      return;
    }
    assert.equal(missing.state, "error");
    assert.deepEqual(missing.filed, { attention: true, done: false });
    assert.equal(tried.state, "checking");
    assert.equal(tried.filed.done, false);
    const { fix, said } = plain.says;
    assert.deepEqual(missing.says, {
      ...plain.says,
      fix: fix ?? (said === undefined ? { does: "check" } : undefined),
      said: said ?? NOT_THERE,
    });
    // What it says and offers stays, but for a check beside the one that goes on.
    assert.deepEqual(tried.says, { ...plain.says, checks: undefined });
    for (const { listed } of [missing, tried]) {
      assert.doesNotMatch(listed ?? "", /works for now/u);
    }
  }
);

test("a key only its own part of iii reads is not offered a check that would be refused", () => {
  const { says } = shown(
    "key",
    { read_by_owner: "mail" },
    { delivery_pending: true }
  );
  assert.equal(says.said, NOT_THERE);
  assert.equal(says.fix, undefined);
});
