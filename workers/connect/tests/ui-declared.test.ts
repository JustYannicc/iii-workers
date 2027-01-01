// A declared service's row on the Connections page, as plain data (ui/src/declared.ts and the one
// flow's from-rows.ts) and through the page's atoms: what it says while the worker it belongs to is
// not running and for a key given once, a key kept elsewhere said in the person's words and named as
// the one a paste would replace, and no word anywhere that names a worker or where a key is kept.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test, vi } from "vitest";

import { SignInFailed } from "../src/contracts.ts";
import { sample } from "../ui/fixtures/sample.ts";
import {
  declaredAccountLine,
  declaredLines,
  KEPT_UNKNOWN,
  UNCHECKED,
} from "../ui/src/declared.ts";
import { wordsFor } from "../ui/src/failure-words.ts";
import { needsAttention, suitesUnder } from "../ui/src/look.ts";
import { statusFrom } from "../ui/src/one-flow/account-status.ts";
import { accountsFrom, serviceFrom } from "../ui/src/one-flow/from-rows.ts";
import type { Given } from "../ui/src/one-flow/service.ts";
import {
  keyFrom,
  replacedBy,
  signInFrom,
} from "../ui/src/one-flow/to-connect.ts";
import { signInHereOf } from "../ui/src/sign-in-tab.ts";
import { announcement, linkKeyHere, pastedOnce } from "../ui/src/state.ts";
import type { KeyGiven } from "../ui/src/state.ts";
import type {
  AccountRow,
  Action,
  DeclaredRow,
  SuiteRow,
} from "../ui/src/suites.ts";

/** A worker's or a secret's name, or how the copy is made: none may reach the person. */
const INTERNAL =
  /tailscale|notes-worker|TS_AUTH|_KEY\b|egress|store_as|secret:\/\/|readers/iu;

const ACCOUNT: AccountRow = {
  account: "example-com",
  again: { input: { service: "notes" }, kind: "sign-in" },
  details: [],
  inputs: [],
  connectedAt: "2026-01-01T00:00:00Z",
  isDefault: true,
  labels: [],
  named: false,
  needsPerson: false,
  proof: "proved",
  on: ["Notes"],
  turnOn: [],
  who: "example.com",
};

const row = (
  declared: DeclaredRow,
  accounts: readonly AccountRow[] = []
): SuiteRow => ({
  accounts,
  connect: { input: { service: "notes" }, kind: "sign-in" },
  declared,
  id: "notes",
  keyHere: { service: "notes" },
  name: "Notes",
  services: [{ id: "notes", name: "Notes" }],
  takes: "key",
});

const KEY: DeclaredRow = {
  keptElsewhere: false,
  kind: "key",
  owner: "running",
  readers: "owner",
};
const GIVEN_AT = "2026-12-19T12:00:00.000Z";

/** What connect answers a paste that connected an account. */
const ACCOUNT_ANSWER = sample.accounts.find(
  ({ status }) => status === "connected"
);

/** Every state a declared row can be in, with and without an account. */
const STATES: readonly (readonly [string, SuiteRow])[] = [
  ["key, running, no account", row(KEY)],
  ["key, running, connected", row(KEY, [ACCOUNT])],
  ["key, not running", row({ ...KEY, owner: "not_running" }, [ACCOUNT])],
  ["key, unknown", row({ ...KEY, owner: "unknown" })],
  ["kept", row({ ...KEY, readers: "none" }, [ACCOUNT])],
  [
    "kept, failed check",
    row({ ...KEY, readers: "none" }, [{ ...ACCOUNT, needsPerson: true }]),
  ],
  ["kept elsewhere", row({ ...KEY, keptElsewhere: true })],
  [
    "one_time, not given",
    { ...row({ ...KEY, kind: "one_time" }), name: "Network join" },
  ],
  [
    "one_time, given",
    {
      ...row({ ...KEY, givenAt: GIVEN_AT, kind: "one_time" }),
      name: "Network join",
    },
  ],
];

/** Everything the row says, in every state: of itself, and of each account. */
const wordsOf = (suite: SuiteRow): readonly string[] => {
  const { blocked = "", note = "" } = serviceFrom(suite);
  return [
    blocked,
    note,
    ...declaredLines(suite),
    ...accountsFrom(suite).flatMap(({ about = [], status }) => [
      ...about,
      status.said ?? "",
    ]),
  ];
};

/** What the dialog hands on where nothing was asked. */
const NOTHING: Given = { asked: {}, leftOut: [] };

/** A paste connect refused with one of its declared phrases. */
const failedWith = (id: string) =>
  new SignInFailed({
    kind: "kept_elsewhere",
    reason: "-",
    said: { args: {}, id },
  });

test("no word a declared row says names a worker or where a key is kept, in any state, nor in its failures", () => {
  const said = [
    ...STATES.flatMap(([, suite]) => wordsOf(suite)),
    wordsFor(failedWith("declared.kept-elsewhere")),
    wordsFor(failedWith("declared.not-kept")),
    wordsFor(failedWith("declared.paste-it"), "Network join"),
  ];
  for (const words of said) {
    assert.doesNotMatch(words, INTERNAL, words);
  }
});

test("a row whose worker is not running, or not known to, says so, and still takes a key", () => {
  const [, stopped] = STATES[2] ?? [];
  assert.ok(stopped);
  assert.equal(serviceFrom(stopped).blocked, undefined);
  assert.equal(serviceFrom(stopped).note, declaredLines(stopped).join(" "));
  assert.deepEqual(declaredLines(stopped), [
    "The part of the server that uses this isn't running right now. This comes back by itself once it runs.",
  ]);
  assert.deepEqual(declaredLines(row({ ...KEY, owner: "unknown" })), [
    "The server didn't say whether the part that uses this is running. Look again in a moment.",
  ]);
  // Its key is in: that comes back by itself, so it counts as done and asks nothing of the person.
  assert.deepEqual(suitesUnder([stopped], "connected"), [stopped]);
  assert.equal(needsAttention(stopped), false);
});

test("a copy nothing in iii reads counts as done, and needs sign-in when its check failed", () => {
  const kept = row({ ...KEY, readers: "none" }, [ACCOUNT]);
  // Named for what the key can see.
  assert.equal(accountsFrom(kept)[0]?.name, "example.com");
  assert.deepEqual(suitesUnder([kept], "connected"), [kept]);
  const failed = row({ ...KEY, readers: "none" }, [
    { ...ACCOUNT, needsPerson: true },
  ]);
  assert.equal(accountsFrom(failed)[0]?.status.state, "needs_sign_in");
  // One its service refuses says so, not that all is well.
  for (const proof of ["refused", "unpaid"] as const) {
    const refused = row({ ...KEY, readers: "none" }, [{ ...ACCOUNT, proof }]);
    assert.equal(accountsFrom(refused)[0]?.status.state, "error");
  }
});

test("a key given once says to whom and on which day it was given, and waits for no account", () => {
  // The day stands without its year only when read in that same year.
  vi.useFakeTimers({ now: new Date(GIVEN_AT), toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const given = {
    ...row({ ...KEY, givenAt: GIVEN_AT, kind: "one_time" }),
    name: "Network join",
  };
  assert.deepEqual(declaredLines(given), [
    "Given to Network join on 19 December.",
    "iii can't check it. Whether it works shows when it's used.",
  ]);
  assert.equal(
    serviceFrom(given).note,
    `Given to Network join on 19 December. ${UNCHECKED}`
  );
  assert.deepEqual(accountsFrom(given), []);
  const notYet = { ...given, declared: { ...KEY, kind: "one_time" as const } };
  assert.deepEqual(declaredLines(notYet), [
    "Paste the key to give it to Network join.",
  ]);
});

/** What connect gives for a consent. */
const CONSENT = "consent-for-one-copy-name-0001";

test("a key given once that someone stored outside this page is given: no day, no paste asked for, and a new one is said to replace it", () => {
  const stored = row({ ...KEY, keptElsewhere: true, kind: "one_time" });
  assert.deepEqual(declaredLines(stored), [
    "A key for this is already kept on this server.",
    "iii can't check it. Whether it works shows when it's used.",
  ]);
  // Neither connected, which nobody has seen, nor there to connect.
  assert.deepEqual(suitesUnder([stored], "connected"), []);
  assert.deepEqual(suitesUnder([stored], "available"), []);
  assert.deepEqual(suitesUnder([stored], "all"), [stored]);
  assert.equal(needsAttention(stored), false);
  assert.equal(replacedBy(stored, undefined, NOTHING), "notes");
});

test("a key given once that this page may not read, or could not look for, is not said to be given", () => {
  const unreadable = row({ ...KEY, keptUnreadable: true, kind: "one_time" });
  assert.equal(
    serviceFrom(unreadable).blocked,
    declaredLines(unreadable).join(" ")
  );
  assert.equal(needsAttention(unreadable), true);
  const unknown = row({ ...KEY, keptUnknown: true, kind: "one_time" });
  assert.deepEqual(declaredLines(unknown), [KEPT_UNKNOWN]);
  assert.equal(serviceFrom(unknown).note, KEPT_UNKNOWN);
});

test("a stored key that cannot be this one needs a new paste, which is said to replace it", () => {
  const unlike = row({
    ...KEY,
    keptElsewhere: true,
    keptUnlike: true,
    kind: "one_time",
  });
  assert.equal(needsAttention(unlike), true);
  assert.deepEqual(suitesUnder([unlike], "connected"), []);
  assert.deepEqual(declaredLines(unlike), [
    "The key kept here doesn't look like a key for Notes. Paste it again.",
  ]);
  assert.equal(replacedBy(unlike, undefined, NOTHING), "notes");
});

test("a key kept elsewhere is said, and only a paste over it replaces one", () => {
  const elsewhere = row({ ...KEY, keptElsewhere: true });
  assert.deepEqual(declaredLines(elsewhere), [
    "A key for this is already kept on this server.",
  ]);
  assert.equal(replacedBy(elsewhere, undefined, NOTHING), "notes");
  // Nothing kept elsewhere: nothing is replaced.
  assert.equal(replacedBy(row(KEY), undefined, NOTHING), undefined);
});

/** What a paste of one key on this row sends and says, against a console that answers `answer`. */
const pasteOn = async (
  suite: SuiteRow,
  respond: Parameters<typeof fakeConsole>[0],
  replace: boolean
) => {
  const console = fakeConsole(respond);
  const registry = console.registry();
  const given: KeyGiven = {
    ...keyFrom(suite, undefined, NOTHING),
    key: pastedOnce("k-pasted"),
    service: suite.id,
    suite,
  };
  registry.set(linkKeyHere, replace ? { ...given, replace: CONSENT } : given);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
  );
  return { calls: console.calls, said: registry.get(announcement)?.text };
};

test("the page sends replace only when the person said it, and says what a paste did: given, kept, or connected", async () => {
  const exitNode = {
    ...row({ ...KEY, kind: "one_time" }),
    id: "network-join",
    name: "Network join",
  };
  const [given, kept, connected] = await Promise.all([
    pasteOn(
      exitNode,
      () => ({ given_at: GIVEN_AT, service: "network-join" }),
      true
    ),
    pasteOn(row({ ...KEY, readers: "none" }), () => ACCOUNT_ANSWER, false),
    pasteOn(row(KEY), () => ACCOUNT_ANSWER, false),
  ]);
  assert.deepEqual(given.calls, [
    {
      functionId: "connect::accounts::link-new-key",
      payload: { key: "k-pasted", replace: CONSENT, service: "network-join" },
    },
  ]);
  assert.equal(given.said, "Given to Network join.");
  assert.deepEqual(kept.calls, [
    {
      functionId: "connect::accounts::link-new-key",
      payload: { key: "k-pasted", service: "notes" },
    },
  ]);
  assert.equal(kept.said, "The Notes key is kept.");
  assert.equal(connected.said, "Notes is connected.");
});

/** A declared Slack's row: it signs in, and takes no key. */
const signsIn = (
  declared: DeclaredRow,
  accounts: readonly AccountRow[] = []
): SuiteRow => {
  const { keyHere: _key, ...drawn } = row(declared, accounts);
  return {
    ...drawn,
    connect: { input: { service: "slack" }, kind: "sign-in" },
    id: "slack",
    name: "Slack",
  };
};

/** A sign-in click on a declared OAuth row. */
const SIGN_IN: Action = {
  input: { account: "work", service: "slack" },
  kind: "sign-in",
};

test("a sign-in over a key kept elsewhere names it first, and carries the person's yes to connect", () => {
  const elsewhere = signsIn({ ...KEY, keptElsewhere: true });
  assert.equal(replacedBy(elsewhere, undefined, NOTHING), "slack");
  assert.equal(replacedBy(signsIn(KEY), undefined, NOTHING), undefined);
  // The yes reaches connect's page-only start, for this sign-in alone.
  const agreed = { ...SIGN_IN, replace: CONSENT };
  assert.deepEqual(signInHereOf(agreed, true, false), {
    account: "work",
    replace: CONSENT,
    service: "slack",
  });
  assert.deepEqual(signInHereOf(SIGN_IN, true, false), {
    account: "work",
    service: "slack",
  });
});

/** Signing one account of a declared Slack in again, from its row. */
const again = (account: string): Action => ({
  input: { account, again: true, service: "slack" },
  kind: "sign-in",
});

test("an account waiting on a key kept elsewhere needs a sign-in, says why, and replaces that key alone", () => {
  const blocked: AccountRow = {
    ...ACCOUNT,
    account: "work",
    again: again("work"),
    keptAt: ["slack"],
    keptElsewhere: true,
  };
  const sibling: AccountRow = { ...ACCOUNT, account: "personal" };
  const slackRow = signsIn(KEY, [blocked, sibling]);
  assert.deepEqual(statusFrom(slackRow, blocked), {
    fix: { does: "sign-in" },
    state: "needs_sign_in",
  });
  const why =
    "Another Slack key for this account is already on this server. Sign in again to replace it.";
  assert.equal(declaredAccountLine(slackRow, blocked), why);
  assert.deepEqual(accountsFrom(slackRow)[0]?.about, [
    "Approvals may call it work.",
    why,
  ]);
  // Its sibling is in use.
  assert.equal(statusFrom(slackRow, sibling).state, "connected");
  assert.equal(declaredAccountLine(slackRow, sibling), undefined);
  const alone = { ...slackRow, accounts: [blocked] };
  assert.equal(needsAttention(alone), true);
  // Its sign-in replaces the key; the sibling's does not.
  assert.equal(replacedBy(slackRow, blocked, NOTHING), "slack");
  assert.equal(
    replacedBy(slackRow, { ...sibling, again: again("personal") }, NOTHING),
    undefined
  );
  assert.deepEqual(signInFrom(slackRow, blocked, NOTHING).input, {
    account: "work",
    again: true,
    service: "slack",
  });
});

test("a held declared row offers nothing to do: no key to paste, no sign-in, and says there is nothing to do on this page", () => {
  for (const kind of ["key", "one_time"] as const) {
    const held = row({ ...KEY, held: true, kind }, [ACCOUNT]);
    const fresh = row({ ...KEY, held: true, kind });
    assert.equal(serviceFrom(fresh).blocked, declaredLines(fresh).join(" "));
    assert.equal(serviceFrom(fresh).note, undefined, kind);
    assert.deepEqual(accountsFrom(held)[0]?.cannot, ["again", "app"], kind);
    // Not held, the same row takes a key.
    assert.equal(serviceFrom(row({ ...KEY, kind })).blocked, undefined, kind);
    assert.deepEqual(statusFrom(held, { ...ACCOUNT, needsPerson: true }), {
      state: "needs_sign_in",
    });
    assert.deepEqual(declaredLines(fresh), [
      "Notes can't be kept current right now, and there's nothing to do for it on this page: how it is set up on the server needs a look.",
    ]);
  }
});

test("a row whose worker is stopped says what is stopped and that it comes back by itself, never naming the row as stopped", () => {
  const lines = declaredLines(row({ ...KEY, owner: "not_running" }));
  assert.deepEqual(lines, [
    "The part of the server that uses this isn't running right now. This comes back by itself once it runs.",
  ]);
  assert.ok(lines.every((line) => !line.startsWith("Notes")));
});
