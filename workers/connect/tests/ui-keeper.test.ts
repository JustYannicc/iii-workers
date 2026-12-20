// The page's first row (ui/src/keeper.ts) over an in-memory console client: the page reads
// connect::keeper::status with nothing asked, Check now asks it with fresh, and the row then shows
// what the check answered. Every state's words are pinned here, and each passes the page's
// sentence rule: no machinery, no worker, no secret's name.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import {
  ACCESS_FROM,
  CHECK_FAILED,
  CHECK_NOW,
  checkKeeper,
  ELSEWHERE,
  KEEPER_TITLE,
  keeperRead,
  keeperRow,
  keeperShown,
  NEEDS_ATTENTION_WORDS,
  NOT_ANSWERING,
  NOT_IN_USE,
  NOT_KNOWN,
  NOT_READ,
  olderLine,
  ON_SERVER,
  ONEPASSWORD_TITLE,
  RATE_LIMITED,
  READY,
  SERVICE_ACCOUNTS_URL,
  UNREACHABLE,
  UNTIL_FIXED,
  WORKING,
} from "../ui/src/keeper.ts";
import type { KeeperAnswer } from "../ui/src/keeper.ts";
import { pageSourceTexts } from "./page-source-sentences.ts";
import { brokenRule } from "./sentence-rule.ts";

/** Waits until an atom's call has answered or failed. */
const settled = async (
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>
) =>
  await Effect.runPromise(
    Effect.exit(
      AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true })
    )
  );

/** Every reason 1Password needs the person for; a reason the words lack fails the type check. */
const ATTENTION_REASONS = [
  "auth_failed",
  "permission_denied",
  "token_file_exposed",
  "token_missing",
  "vault_ambiguous",
  "vault_not_found",
  "vault_not_set",
] as const satisfies readonly (keyof typeof NEEDS_ATTENTION_WORDS)[];

const SERVER: KeeperAnswer = {
  keeper: "server",
  kept_on_server: 3,
  state: "working",
};
const ONEPASSWORD_WORKING: KeeperAnswer = {
  keeper: "onepassword",
  kept_on_server: 2,
  kept_there: 1,
  state: "working",
};

test("the page reads where keys are kept asking nothing new, and Check now asks again with fresh", async () => {
  let answer = SERVER;
  const console = fakeConsole(() => answer);
  const registry = console.registry();
  const unmount = registry.mount(keeperShown);
  await settled(registry, keeperRead);
  assert.deepEqual(console.calls, [
    { functionId: "connect::keeper::status", payload: {} },
  ]);
  answer = ONEPASSWORD_WORKING;
  registry.set(checkKeeper, CHECK_NOW);
  await settled(registry, checkKeeper);
  assert.deepEqual(console.calls.at(-1), {
    functionId: "connect::keeper::status",
    payload: { fresh: true },
  });
  const shown = registry.get(keeperShown);
  assert.equal(shown._tag, "Success");
  assert.deepEqual(
    shown._tag === "Success" ? shown.value : null,
    ONEPASSWORD_WORKING,
    "the row shows what the check answered"
  );
  answer = { keeper: "server", state: "cant_check" };
  await console.fire("connect::tokens::on-store-changed", {});
  await settled(registry, keeperRead);
  const current = registry.get(keeperShown);
  assert.deepEqual(current._tag === "Success" ? current.value : null, answer);
  assert.equal(keeperRow(answer).tag.text, "Can't check");
  assert.match(keeperRow(answer).line, /try again/iu);
  answer = SERVER;
  await console.fire("connect::keeper::on-settings-changed", {});
  await settled(registry, keeperRead);
  const changed = registry.get(keeperShown);
  assert.deepEqual(changed._tag === "Success" ? changed.value : null, SERVER);
  assert.deepEqual(console.calls.at(-1)?.payload, {});
  unmount();
});

test("a Check now that fails clears an earlier Working answer", async () => {
  let fail = false;
  const console = fakeConsole(() => {
    if (fail) {
      throw new Error("the bus dropped it");
    }
    return SERVER;
  });
  const registry = console.registry();
  const unmount = registry.mount(keeperShown);
  await settled(registry, keeperRead);
  fail = true;
  registry.set(checkKeeper, CHECK_NOW);
  await settled(registry, checkKeeper);
  const shown = registry.get(keeperShown);
  assert.equal(shown._tag, "Failure");
  unmount();
});

test("1Password working says keys go into the vault only once a key is known to be there", () => {
  const row = keeperRow(ONEPASSWORD_WORKING);
  assert.deepEqual(row, {
    access: { href: SERVICE_ACCOUNTS_URL, text: ACCESS_FROM },
    line: "Keys added from now on are kept in your 1Password vault.",
    logo: "onepassword",
    older:
      "2 keys are still kept on this server itself. You can move them into 1Password from the server.",
    tag: { text: "Working", tone: "good" },
    title: ONEPASSWORD_TITLE,
  });
  assert.equal(row.line, WORKING);
  const noneThere: KeeperAnswer = {
    keeper: "onepassword",
    kept_there: 0,
    state: "working",
  };
  const notCounted: KeeperAnswer = { keeper: "onepassword", state: "working" };
  for (const answer of [noneThere, notCounted]) {
    const ready = keeperRow(answer);
    assert.equal(ready.line, READY);
    assert.doesNotMatch(ready.line, /kept in your 1Password vault/u);
    assert.equal(ready.older, null, "no count, no line");
  }
});

test("each reason 1Password needs attention for has one plain sentence, and says what that stops", () => {
  assert.equal(
    keeperRow({
      keeper: "onepassword",
      reason: "auth_failed",
      state: "needs_attention",
    }).line,
    "1Password turned down its access. Until then, keys can't be added or read there."
  );
  assert.equal(
    keeperRow({
      keeper: "onepassword",
      reason: "token_missing",
      state: "needs_attention",
    }).line,
    "Its access isn't set up yet. Until then, keys can't be added or read there."
  );
  for (const reason of ATTENTION_REASONS) {
    const row = keeperRow({
      keeper: "onepassword",
      reason,
      state: "needs_attention",
    });
    assert.equal(row.line, `${NEEDS_ATTENTION_WORDS[reason]} ${UNTIL_FIXED}`);
    assert.deepEqual(row.tag, { text: "Needs attention", tone: "warning" });
  }
});

/** 1Password named as the keeper and not to be checked now, for a reason or none. */
const cantCheck = (reason?: "rate_limited" | "unreachable") =>
  keeperRow(
    reason === undefined
      ? { keeper: "onepassword", state: "cant_check" }
      : { keeper: "onepassword", reason, state: "cant_check" }
  );

test("1Password that can't be checked says why: rate-limited, unreachable or not answering", () => {
  assert.equal(cantCheck("rate_limited").line, RATE_LIMITED);
  assert.equal(cantCheck("unreachable").line, UNREACHABLE);
  assert.equal(cantCheck().line, NOT_ANSWERING);
  assert.deepEqual(cantCheck().tag, { text: "Can't check", tone: "neutral" });
});

test("keys kept on the server name where they are, and 1Password set up but unused says so", () => {
  assert.deepEqual(keeperRow(SERVER), {
    access: null,
    line: ON_SERVER,
    logo: null,
    older: null,
    tag: { text: "Working", tone: "good" },
    title: KEEPER_TITLE,
  });
  const unused = keeperRow({ ...SERVER, state: "not_in_use" });
  assert.equal(
    unused.line,
    "1Password answers, but new keys aren't kept there yet. Keeping them there is turned on from the server, not here."
  );
  assert.equal(unused.line, NOT_IN_USE);
  assert.deepEqual(unused.tag, { text: "Not in use", tone: "neutral" });
  assert.equal(
    keeperRow({ keeper: "other", kept_there: 4, state: "cant_check" }).line,
    ELSEWHERE
  );
  assert.equal(
    keeperRow({ keeper: "unknown", state: "cant_check" }).line,
    NOT_KNOWN
  );
});

test("the count of older keys reads right for one and for many, and is left out for none", () => {
  assert.equal(
    olderLine(1),
    "1 key is still kept on this server itself. You can move it into 1Password from the server."
  );
  assert.equal(olderLine(0), null);
  assert.equal(olderLine(undefined), null);
});

test("every sentence the row can say keeps the page's sentence rule, and the page's source reading finds them", () => {
  const answers: KeeperAnswer[] = [
    SERVER,
    { ...SERVER, state: "not_in_use" },
    ONEPASSWORD_WORKING,
    { keeper: "onepassword", state: "working" },
    { keeper: "onepassword", state: "cant_check" },
    { keeper: "onepassword", reason: "rate_limited", state: "cant_check" },
    { keeper: "onepassword", reason: "unreachable", state: "cant_check" },
    ...ATTENTION_REASONS.map((reason): KeeperAnswer => ({
      keeper: "onepassword",
      kept_on_server: 1,
      reason,
      state: "needs_attention",
    })),
    { keeper: "other", state: "cant_check" },
    { keeper: "unknown", state: "cant_check" },
  ];
  const sentences = [
    ...answers.flatMap((answer) => {
      const row = keeperRow(answer);
      return [row.title, row.tag.text, row.line, row.older, row.access?.text];
    }),
    NOT_READ,
    CHECK_FAILED,
  ].filter((text): text is string => text !== null && text !== undefined);
  assert.deepEqual(
    sentences.filter((text) => brokenRule(text) !== undefined),
    []
  );
  const texts = new Set(pageSourceTexts().map(({ text }) => text));
  for (const known of [WORKING, READY, NOT_IN_USE, ACCESS_FROM, "Check now"]) {
    assert.ok(texts.has(known), known);
  }
});
