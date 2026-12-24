// What the page says of an MCP account for every answer connect can give of it. Read the table: a
// state of its client, what the last real check showed, and the row. Connected is said only where
// the server has listed its tools for the sign-in, and never while it refuses the account.
import assert from "node:assert/strict";

import { test } from "vitest";

import { McpAccountState } from "../src/contracts.ts";
import type { ManualAccount, McpAccountRow } from "../ui/src/mcp-accounts.ts";
import { mcpUnder } from "../ui/src/mcp-accounts.ts";
import {
  manualAccountFrom,
  manualStanding,
  mcpAccountsFrom,
} from "../ui/src/one-flow/from-mcp.ts";
import { missedNow } from "../ui/src/one-flow/mcp-proof.ts";
import type { Account } from "../ui/src/one-flow/service.ts";
import { workedWords } from "../ui/src/one-flow/status.ts";

const MINUTE = 60_000;
const NOW = Date.UTC(2026, 0, 1, 12);
/** Five minutes ago. */
const AT = new Date(NOW - 5 * MINUTE).toISOString();
const REFUSED = "Notes knows this account but doesn't allow what is needed.";
const UNPAID = "Notes wants this account paid for before it can be used.";
const UNREACHED = "It can't be reached right now. Try again in a moment.";
const UNCONFIRMED = "hasn't confirmed this account yet. iii keeps trying.";
const UNCHECKED = "This account hasn't been checked yet.";

type State = McpAccountRow["state"];
type Proof = Pick<McpAccountRow, "last_error" | "proof" | "proved_at">;

const proofs = {
  proved: { proof: "proved", proved_at: AT },
  checking: { proof: "checking", proved_at: AT },
  "checking, never worked": { proof: "checking" },
  unreachable: { proof: "unreachable", proved_at: AT },
  "unreachable, never worked": { proof: "unreachable" },
  refused: { last_error: REFUSED, proof: "refused", proved_at: AT },
  unpaid: { last_error: UNPAID, proof: "unpaid" },
  nothing: {},
} as const satisfies Readonly<Record<string, Proof>>;

/** The state's word, when it worked, what is said, what to press, whether Check now is offered. */
type Shown = readonly [
  state: string,
  worked: string | undefined,
  said: string | undefined,
  press: string | undefined,
  checks: boolean,
];

const TABLE: readonly (readonly [State, keyof typeof proofs, Shown])[] = [
  [
    "connected",
    "proved",
    ["connected", "Checked 5 minutes ago", undefined, undefined, true],
  ],
  [
    "connected",
    "unreachable",
    [
      "connected",
      "Couldn't check just now. Last checked 5 minutes ago.",
      undefined,
      undefined,
      true,
    ],
  ],
  [
    "connected",
    "unreachable, never worked",
    ["checking", undefined, UNCONFIRMED, undefined, true],
  ],
  [
    "connected",
    "refused",
    ["error", "Last worked 5 minutes ago.", REFUSED, "sign-in", true],
  ],
  ["connected", "unpaid", ["error", undefined, UNPAID, "check", true]],
  ["connected", "nothing", ["none", undefined, UNCHECKED, undefined, true]],
  [
    "connecting",
    "checking",
    ["checking", undefined, undefined, undefined, false],
  ],
  [
    "connecting",
    "checking, never worked",
    ["checking", undefined, undefined, undefined, false],
  ],
  [
    "connecting",
    "refused",
    ["error", "Last worked 5 minutes ago.", REFUSED, "sign-in", false],
  ],
  ["connecting", "unpaid", ["error", undefined, UNPAID, undefined, false]],
  [
    "unavailable",
    "unreachable",
    ["error", "Last worked 5 minutes ago.", UNREACHED, "retry", false],
  ],
  [
    "unavailable",
    "unreachable, never worked",
    ["error", undefined, UNREACHED, "retry", false],
  ],
  [
    "unavailable",
    "refused",
    ["error", "Last worked 5 minutes ago.", REFUSED, "sign-in", false],
  ],
  ["unavailable", "unpaid", ["error", undefined, UNPAID, undefined, false]],
];

const shownOf = ({ checks, status }: Account): Shown => [
  status.state ?? "none",
  workedWords(status, NOW),
  status.said?.replace(/^\S+ (?=hasn't confirmed)/u, ""),
  status.fix?.does,
  checks === true,
];

const added = (state: State, proof: Proof = {}): McpAccountRow => ({
  by: "connect",
  label: "main",
  server: "notes-main",
  state,
  ...proof,
});
const serverOf = (...accounts: McpAccountRow[]) => ({
  id: "notes",
  name: "Notes",
  row: {
    accounts,
    guard: "ready",
    guard_glob: "mcp::notes-*::*",
    mcp_client: "ready",
    service: "notes",
  } as const,
});
const byHand = (state: State, proof: Proof = {}): ManualAccount => ({
  actions: ["sign_in", "sign_out"],
  approved: true,
  auth: "oauth",
  pending: false,
  revision: "a".repeat(64),
  server: "notes",
  state,
  ...proof,
});
const only = (accounts: readonly Account[]): Account => {
  const [account, another] = accounts;
  assert.ok(account !== undefined && another === undefined);
  return account;
};

test.each(TABLE)("%s and %s", (state, proof, expected) => {
  assert.deepEqual(
    shownOf(only(mcpAccountsFrom(serverOf(added(state, proofs[proof]))))),
    expected,
    "added here"
  );
  assert.deepEqual(
    shownOf(manualAccountFrom(byHand(state, proofs[proof]))),
    expected,
    "set up by hand"
  );
});

test("a state that needs its person first says nothing of a check", () => {
  for (const state of McpAccountState.literals) {
    if (["connected", "connecting", "unavailable"].includes(state)) {
      continue;
    }
    for (const account of [
      only(mcpAccountsFrom(serverOf(added(state)))),
      manualAccountFrom(byHand(state)),
    ]) {
      assert.notEqual(account.status.state, "connected", state);
      assert.equal(workedWords(account.status, NOW), undefined, state);
      assert.equal(account.checks, undefined, state);
    }
  }
});

test("a conflict and a removal that stopped halfway come before any proof", () => {
  for (const wrong of [
    { by: "conflict" },
    { removal_incomplete: "remove" },
  ] as const) {
    const account = only(
      mcpAccountsFrom(
        serverOf({ ...added("connected", proofs.proved), ...wrong })
      )
    );
    assert.equal(account.status.state, "error");
    assert.equal(account.checks, undefined);
  }
});

/** What a refused account set up by hand offers where nobody can sign it in. */
const pressed = (state: State) =>
  manualAccountFrom({ ...byHand(state, proofs.refused), actions: [] }).status
    .fix?.does;

test("where no sign-in can start, a refused account offers the check, and nothing while connect asks none", () => {
  assert.equal(pressed("connected"), "check");
  assert.equal(pressed("connecting"), undefined);
  assert.equal(pressed("unavailable"), undefined);
});

/** The tabs an account's row is under, beside All. */
const under = (row: McpAccountRow) =>
  (["attention", "connected"] as const).filter(
    (tab) => mcpUnder([serverOf(row)], tab).length > 0
  );

test("an account counts as connected only once its server answered, and needs attention while it refuses", () => {
  assert.deepEqual(under(added("connected", proofs.proved)), ["connected"]);
  assert.deepEqual(under(added("connected", proofs.unreachable)), [
    "connected",
  ]);
  assert.deepEqual(
    under(added("connected", proofs["unreachable, never worked"])),
    []
  );
  assert.deepEqual(under(added("connected")), []);
  for (const state of ["connected", "connecting", "unavailable"] as const) {
    for (const proof of ["refused", "unpaid"] as const) {
      assert.deepEqual(
        under(added(state, proofs[proof])),
        ["attention"],
        `${state} ${proof}`
      );
    }
  }
});

test("a check that was not made says so for a minute, or until the account has worked since", () => {
  const shown = (proof: Proof, missedAt: number) =>
    shownOf(
      only(
        mcpAccountsFrom(serverOf(added("connected", proof)), {
          missed: { "notes-main": missedAt },
          now: NOW,
        })
      )
    );
  assert.deepEqual(shown(proofs.proved, NOW), [
    "connected",
    "Couldn't check just now. Last checked 5 minutes ago.",
    undefined,
    undefined,
    true,
  ]);
  // Refused, it has been checked since it last worked.
  assert.equal(
    shown(proofs.refused, NOW)[1],
    "Couldn't check just now. Last worked 5 minutes ago."
  );
  assert.deepEqual(shown(proofs.nothing, NOW), [
    "none",
    "Couldn't check just now. We'll try again.",
    undefined,
    undefined,
    true,
  ]);
  assert.equal(shown(proofs.proved, NOW - MINUTE)[1], "Checked 5 minutes ago");
  assert.equal(
    missedNow(NOW - 1000, NOW, { proved_at: new Date(NOW).toISOString() }),
    false
  );
});

/** An account's state while its new sign-in is open. */
const waiting = (proof: Proof) =>
  only(
    mcpAccountsFrom(serverOf(added("connected", proof)), {
      waiting: "notes-main",
    })
  ).status.state;

test("an account whose new sign-in is open goes on as it is while its server takes it", () => {
  assert.equal(waiting(proofs.proved), "connected");
  assert.equal(waiting(proofs.refused), "needs_sign_in");
});

/** How a sign-in to a server set up by hand ends, with this proof on its row. */
const ended = (proof: Proof) =>
  manualStanding({
    account: { ...byHand("connected", proof), revision: "b".repeat(64) },
    over: false,
    pending: false,
    problem: undefined,
    revision: "a".repeat(64),
    seen: true,
  }).type;

test("a check that was not made is said of an account that never worked, too", () => {
  const [account] = mcpAccountsFrom(
    serverOf(added("connected", proofs["unreachable, never worked"])),
    { missed: { "notes-main": NOW }, now: NOW }
  );
  assert.ok(account);
  assert.deepEqual(shownOf(account), [
    "checking",
    "Couldn't check just now. We'll try again.",
    UNCONFIRMED,
    undefined,
    true,
  ]);
});

test("a sign-in at a server set up by hand ends connected only with its proof", () => {
  assert.equal(ended(proofs.proved), "connected");
  assert.equal(ended(proofs.nothing), "kept");
  assert.equal(ended(proofs.refused), "stopped");
});
