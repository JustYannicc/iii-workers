// A declared service's row on the Connections page, as plain data (ui/src/declared.ts, look.ts) and
// through the page's atoms: Can't check while the worker it belongs to is not running, Kept for a
// copy nothing in iii reads, Given for a key given once, a key kept elsewhere said in the person's
// words and replaced only after they say so, and no word anywhere that names a worker or where a
// key is kept.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { SignInFailed } from "../src/contracts.ts";
import { sample } from "../ui/fixtures/sample.ts";
import {
  declaredAccountLine,
  heldDeclared,
  declaredLines,
  KEPT_UNKNOWN,
  pasteKey,
  pasteWords,
  REPLACE_IT,
  startReplacing,
} from "../ui/src/declared.ts";
import { wordsFor } from "../ui/src/failure-words.ts";
import {
  accountLook,
  needsAttention,
  reconnectPlace,
  suiteLook,
  suitesUnder,
} from "../ui/src/look.ts";
import { nextStep, rowOffers } from "../ui/src/next-step.ts";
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

/** Everything the row says, in every state: its status, its account's, its lines, its sheet. */
const wordsOf = (suite: SuiteRow): readonly string[] => [
  suiteLook(suite).label ?? "",
  ...suite.accounts.map((account) => accountLook(suite, account)?.label ?? ""),
  ...declaredLines(suite),
  pasteWords(suite).button,
  pasteWords(suite).title,
];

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
    REPLACE_IT,
    wordsFor(failedWith("declared.kept-elsewhere")),
    wordsFor(failedWith("declared.not-kept")),
    wordsFor(failedWith("declared.paste-it"), "Network join"),
  ];
  for (const words of said) {
    assert.doesNotMatch(words, INTERNAL, words);
  }
});

test("a row whose worker is not running says Can't check, neutral, and why, on the row and on its account", () => {
  const [, stopped] = STATES[2] ?? [];
  assert.ok(stopped);
  assert.deepEqual(suiteLook(stopped), {
    label: "Can't check",
    status: "disconnected",
  });
  assert.deepEqual(accountLook(stopped, ACCOUNT), {
    label: "Can't check",
    status: "disconnected",
  });
  // The badge says Can't check; the sentence says why, once.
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

test("a copy nothing in iii reads is never Connected: Kept with what it sees, or Needs sign-in when its check failed", () => {
  const kept = row({ ...KEY, readers: "none" }, [ACCOUNT]);
  assert.deepEqual(suiteLook(kept), {
    label: "Kept · can see example.com",
    status: "disconnected",
  });
  assert.deepEqual(accountLook(kept, ACCOUNT), {
    label: "Kept",
    status: "disconnected",
  });
  // Kept is done: it counts as connected, though its badge never says so.
  assert.deepEqual(suitesUnder([kept], "connected"), [kept]);
  const failed = row({ ...KEY, readers: "none" }, [
    { ...ACCOUNT, needsPerson: true },
  ]);
  assert.deepEqual(suiteLook(failed), {
    label: "Needs sign-in",
    status: "error",
  });
  // One its service refuses says so, not that all is well.
  for (const proof of ["refused", "unpaid"] as const) {
    const account = { ...ACCOUNT, proof };
    const refused = row({ ...KEY, readers: "none" }, [account]);
    assert.deepEqual(accountLook(refused, account), {
      label: "Error",
      status: "error",
    });
    assert.deepEqual(suiteLook(refused), { label: "Error", status: "error" });
  }
  for (const [name, suite] of STATES.filter(
    ([, each]) => each.declared?.readers === "none"
  )) {
    assert.notEqual(suiteLook(suite).status, "connected", name);
  }
});

test("a key given once says Given to whom and on which day, and its sheet gives rather than connects", () => {
  const given = {
    ...row({ ...KEY, givenAt: GIVEN_AT, kind: "one_time" }),
    name: "Network join",
  };
  assert.deepEqual(suiteLook(given), {
    label: "Not checked",
    status: "disconnected",
  });
  assert.deepEqual(declaredLines(given), [
    "Given to Network join on 19 December.",
    "iii can't check it. Whether it works shows when it's used.",
  ]);
  assert.deepEqual(pasteWords(given), {
    button: "Give a new key",
    title: "Give Network join its key",
  });
  const notYet = { ...given, declared: { ...KEY, kind: "one_time" as const } };
  assert.deepEqual(declaredLines(notYet), [
    "Paste the key to give it to Network join.",
  ]);
  assert.equal(pasteWords(notYet).button, "Give the key");
});

/** A pasted key as the page hands it on: the key, and replace once the person said it. */
interface Sent {
  readonly key: string;
  readonly replace?: string;
}

/** What connect gives for a consent: one id, and the accounts it was asked for. */
const CONSENT = "consent-for-one-copy-name-0001";
const consents =
  (asked: (string | undefined)[]) =>
  async (account: string | undefined): Promise<string | undefined> => {
    asked.push(account);
    return await Promise.resolve(CONSENT);
  };

/** The person's answer to the question, every time. */
const answers =
  (yes: boolean, asked: string[]) =>
  async (question: string): Promise<boolean> => {
    asked.push(question);
    return await Promise.resolve(yes);
  };

test("a key given once that someone stored outside this page is given: no day, no paste asked for, and a new one still asks before replacing", async () => {
  const stored = row({ ...KEY, keptElsewhere: true, kind: "one_time" });
  assert.deepEqual(suiteLook(stored), {
    label: "Not checked",
    status: "disconnected",
  });
  assert.deepEqual(declaredLines(stored), [
    "A key for this is already kept on this server.",
    "iii can't check it. Whether it works shows when it's used.",
  ]);
  assert.equal(pasteWords(stored).button, "Give a new key");
  assert.equal(rowOffers(stored), "first");
  // Neither connected, which nobody has seen, nor there to connect.
  assert.deepEqual(suitesUnder([stored], "connected"), []);
  assert.deepEqual(suitesUnder([stored], "available"), []);
  assert.deepEqual(suitesUnder([stored], "all"), [stored]);
  assert.equal(needsAttention(stored), false);
  const asked: string[] = [];
  const sent: Sent[] = [];
  const paste = async (yes: boolean) => {
    await pasteKey(
      stored,
      { key: yes ? "accepted" : "declined" },
      answers(yes, asked),
      consents([]),
      async (key) => {
        sent.push(key);
        await Promise.resolve();
      }
    );
  };
  await paste(false);
  assert.deepEqual(sent, [], "a no sends nothing");
  await paste(true);
  assert.deepEqual(sent, [{ key: "accepted", replace: CONSENT }]);
  assert.deepEqual(asked, [REPLACE_IT, REPLACE_IT], "each paste asks once");
});

test("a key given once that this page may not read, or could not look for, is not said to be given", () => {
  const unreadable = row({ ...KEY, keptUnreadable: true, kind: "one_time" });
  assert.deepEqual(suiteLook(unreadable), {
    label: "Already kept",
    status: "error",
  });
  assert.equal(needsAttention(unreadable), true);
  const unknown = row({ ...KEY, keptUnknown: true, kind: "one_time" });
  assert.deepEqual(suiteLook(unknown), {
    label: "Can't check",
    status: "disconnected",
  });
  assert.deepEqual(declaredLines(unknown), [KEPT_UNKNOWN]);
  assert.equal(pasteWords(unknown).button, "Give the key");
});

test("a stored key that cannot be this one needs a new paste, which still asks before it replaces it", async () => {
  const unlike = row({
    ...KEY,
    keptElsewhere: true,
    keptUnlike: true,
    kind: "one_time",
  });
  assert.deepEqual(suiteLook(unlike), {
    label: "Needs attention",
    status: "error",
  });
  assert.equal(needsAttention(unlike), true);
  assert.deepEqual(suitesUnder([unlike], "connected"), []);
  assert.deepEqual(declaredLines(unlike), [
    "The key kept here doesn't look like a key for Notes. Paste it again.",
  ]);
  assert.equal(pasteWords(unlike).button, "Give the key");
  const asked: string[] = [];
  await pasteKey(
    unlike,
    { key: "declined" },
    answers(false, asked),
    consents([]),
    async () => {
      await Promise.reject(new Error("a no sends nothing"));
    }
  );
  assert.deepEqual(asked, [REPLACE_IT]);
});

test("a key kept elsewhere is said, and a paste over it is sent only once the person says replace", async () => {
  const elsewhere = row({ ...KEY, keptElsewhere: true });
  assert.deepEqual(declaredLines(elsewhere), [
    "A key for this is already kept on this server.",
  ]);
  const sent: Sent[] = [];
  const asked: string[] = [];
  const forAccounts: (string | undefined)[] = [];
  const send = async (key: Sent) => {
    sent.push(key);
    await Promise.resolve();
  };
  await pasteKey(
    elsewhere,
    { key: "k-1" },
    answers(false, asked),
    consents(forAccounts),
    send
  );
  assert.deepEqual(sent, [], "a no sends nothing");
  await pasteKey(
    elsewhere,
    { key: "k-2" },
    answers(true, asked),
    consents(forAccounts),
    send
  );
  assert.deepEqual(sent, [{ key: "k-2", replace: CONSENT }]);
  // A consent was asked for only after the yes.
  assert.deepEqual(forAccounts, [undefined]);
  assert.deepEqual(asked, [
    "A key for this is already kept on this server. Replace it?",
    "A key for this is already kept on this server. Replace it?",
  ]);
  // Nothing kept elsewhere: no question, and nothing replaced.
  const notAsked: string[] = [];
  await pasteKey(
    row(KEY),
    { key: "k-3" },
    answers(true, notAsked),
    consents(forAccounts),
    send
  );
  assert.deepEqual(notAsked, []);
  assert.deepEqual(sent, [{ key: "k-2", replace: CONSENT }, { key: "k-3" }]);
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

test("a sign-in over a key kept elsewhere asks first, carries the yes with it, and starts nothing on a no", async () => {
  const elsewhere = signsIn({ ...KEY, keptElsewhere: true });
  const started: Action[] = [];
  const asked: string[] = [];
  const start = (action: Action) => {
    started.push(action);
  };
  await startReplacing(
    elsewhere,
    SIGN_IN,
    true,
    answers(false, asked),
    consents([]),
    start
  );
  assert.deepEqual(started, [], "a no starts nothing");
  await startReplacing(
    elsewhere,
    SIGN_IN,
    true,
    answers(true, asked),
    consents([]),
    start
  );
  assert.deepEqual(started, [{ ...SIGN_IN, replace: CONSENT }]);
  assert.deepEqual(asked, [REPLACE_IT, REPLACE_IT]);
  // The yes reaches connect's page-only start, for this sign-in alone.
  assert.deepEqual(signInHereOf(started[0] ?? SIGN_IN, true, false), {
    account: "work",
    replace: CONSENT,
    service: "slack",
  });
  assert.deepEqual(signInHereOf(SIGN_IN, true, false), {
    account: "work",
    service: "slack",
  });
});

test("a sign-in that opens a tab of its own starts in the click, unasked: connect's own page asks there", async () => {
  const elsewhere = signsIn({ ...KEY, keptElsewhere: true });
  const started: Action[] = [];
  const notAsked: string[] = [];
  const pending = startReplacing(
    elsewhere,
    SIGN_IN,
    false,
    answers(true, notAsked),
    consents([]),
    (action) => {
      started.push(action);
    }
  );
  // Before anything is awaited, so the browser still lets the click open its tab.
  assert.deepEqual(started, [SIGN_IN]);
  await pending;
  assert.deepEqual(notAsked, []);
  // A row with nothing kept elsewhere is never asked either.
  const plain: Action[] = [];
  await startReplacing(
    row(KEY),
    SIGN_IN,
    true,
    answers(true, notAsked),
    consents([]),
    (action) => {
      plain.push(action);
    }
  );
  assert.deepEqual(plain, [SIGN_IN]);
  assert.deepEqual(notAsked, []);
});

/** Signing one account of a declared Slack in again, from its row. */
const again = (account: string): Action => ({
  input: { account, again: true, service: "slack" },
  kind: "sign-in",
});

test("an account waiting on a key kept elsewhere says Not in use yet, why, with Reconnect on its row that asks replace", async () => {
  const blocked: AccountRow = {
    ...ACCOUNT,
    account: "work",
    again: again("work"),
    keptAt: ["slack"],
    keptElsewhere: true,
  };
  const sibling: AccountRow = { ...ACCOUNT, account: "personal" };
  const slackRow = signsIn(KEY, [blocked, sibling]);
  assert.deepEqual(accountLook(slackRow, blocked), {
    label: "Not in use yet",
    status: "error",
  });
  assert.equal(
    declaredAccountLine(slackRow, blocked),
    "Another Slack key for this account is already on this server. Reconnect to replace it."
  );
  assert.deepEqual(reconnectPlace(slackRow, blocked), {
    byKey: false,
    inMenu: false,
    onRow: true,
    replaceKey: false,
  });
  // Its sibling is in use, and so is the row.
  assert.deepEqual(accountLook(slackRow, sibling), { status: "connected" });
  assert.equal(declaredAccountLine(slackRow, sibling), undefined);
  assert.deepEqual(reconnectPlace(slackRow, sibling), {
    byKey: false,
    inMenu: true,
    onRow: false,
    replaceKey: false,
  });
  assert.deepEqual(suiteLook(slackRow), { status: "connected" });
  // Alone, the row is not in use either.
  const alone = { ...slackRow, accounts: [blocked] };
  assert.deepEqual(suiteLook(alone), {
    label: "Not in use yet",
    status: "error",
  });
  assert.equal(needsAttention(alone), true);
  // Its Reconnect asks replace; the sibling's does not.
  const started: Action[] = [];
  const asked: string[] = [];
  const start = (action: Action) => {
    started.push(action);
  };
  await startReplacing(
    slackRow,
    again("work"),
    true,
    answers(true, asked),
    consents([]),
    start
  );
  await startReplacing(
    slackRow,
    again("personal"),
    true,
    answers(true, asked),
    consents([]),
    start
  );
  assert.deepEqual(asked, [REPLACE_IT]);
  assert.deepEqual(started, [
    { ...again("work"), replace: CONSENT },
    again("personal"),
  ]);
});

test("a held declared row offers nothing to do: no next step, no key to paste, no reconnect, and says there is nothing to do on this page", () => {
  for (const kind of ["key", "one_time"] as const) {
    const held = row({ ...KEY, held: true, kind }, [ACCOUNT]);
    const fresh = row({ ...KEY, held: true, kind });
    assert.equal(heldDeclared(held), true);
    assert.equal(nextStep(fresh), null, kind);
    assert.equal(rowOffers(fresh), "none", kind);
    assert.equal(rowOffers(held), "none", kind);
    // Not held, the same rows offer what they always did.
    assert.equal(rowOffers(row({ ...KEY, kind })), "first", kind);
    assert.deepEqual(reconnectPlace(held, { ...ACCOUNT, needsPerson: true }), {
      byKey: false,
      inMenu: false,
      onRow: false,
      replaceKey: false,
    });
    assert.deepEqual(declaredLines(fresh), [
      "Notes can't be kept current right now, and there's nothing to do for it on this page: how it is set up on the server needs a look.",
    ]);
  }
});

test("a declared key's next step names the declaration's key, never an API key; a key given once has none", () => {
  assert.equal(
    nextStep(row({ ...KEY, kind: "key" })),
    "No key linked yet. Give the Notes key."
  );
  assert.equal(nextStep(row({ ...KEY, kind: "one_time" })), null);
  // A row no declaration holds keeps its own words.
  const { declared: _declared, ...plain } = row({ ...KEY, kind: "key" });
  assert.equal(nextStep(plain), "No key linked yet. Give the Notes API key.");
});

test("a row whose worker is stopped says what is stopped and that it comes back by itself, never naming the row as stopped", () => {
  const lines = declaredLines(row({ ...KEY, owner: "not_running" }));
  assert.deepEqual(lines, [
    "The part of the server that uses this isn't running right now. This comes back by itself once it runs.",
  ]);
  assert.ok(lines.every((line) => !line.startsWith("Notes")));
});
