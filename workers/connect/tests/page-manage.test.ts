// The Accounts page's account actions (ui/src/state.ts) over an in-memory console client: making
// an account the default, renaming it and removing it each call connect's own function with exactly
// what was asked, and a refusal stays with the suite.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { onTestFinished, test } from "vitest";

import { AccountNotFound } from "../src/contracts.ts";
import type { removeAccount } from "../src/contracts.ts";
import { sample } from "../ui/fixtures/sample.ts";
import { readAs } from "../ui/src/both-ways.ts";
import {
  announcement,
  keyLeft,
  makeDefault,
  problems,
  removeHere,
  renameHere,
  snapshot,
} from "../ui/src/state.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";

const [work, main] = sample.accounts;

const google = (): SuiteRow => {
  const found = suitesOf(sample.services, sample.accounts, sample.clients).find(
    (each) => each.id === "google"
  );
  assert.ok(found, "the sample has a google suite");
  return found;
};

const LISTS = new Map<string, object>([
  ["connect::accounts::list", { accounts: sample.accounts }],
  ["connect::clients::list", { clients: sample.clients }],
  ["connect::services::list", { services: sample.services }],
]);

/** Waits until a write the page set has landed or failed. */
const settled = async (
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>
) =>
  await Effect.runPromise(
    Effect.exit(
      AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true })
    )
  );

/**
 * Connect as the page writes to it: each answer or refusal by function. Its lists were read, as
 * they are wherever an account can be pressed.
 */
const connect = async (answer: (functionId: string) => object) => {
  const console = fakeConsole(
    (functionId) => LISTS.get(functionId) ?? answer(functionId)
  );
  const registry = console.registry();
  onTestFinished(registry.mount(snapshot));
  await settled(registry, snapshot);
  return { asked: console.calls, registry };
};

test("an account's actions call connect's own functions with exactly what was asked", async () => {
  assert.ok(work && main, "the sample has two google accounts");
  const { asked, registry } = await connect(() => ({
    account: "work",
    service: "google",
  }));
  const suite = google();
  // What is sent is connect's name for the account; what is said is who the row shows it is.
  const who = "Account 2";
  registry.set(makeDefault, { account: "work", suite, who });
  await settled(registry, makeDefault);
  assert.equal(
    registry.get(announcement)?.text,
    "Account 2 is Google's default now."
  );
  registry.set(renameHere, { account: "work", suite, to: "office", who });
  await settled(registry, renameHere);
  assert.equal(
    registry.get(announcement)?.text,
    "The Google account is now called office."
  );
  registry.set(removeHere, { account: "work", suite, who });
  await settled(registry, removeHere);
  assert.equal(
    registry.get(announcement)?.text,
    "Google (Account 2) is removed."
  );
  // The lists are read once more after a removal, and nothing else is called.
  const writes = asked.filter(
    ({ functionId }) => !functionId.endsWith("::list")
  );
  assert.deepEqual(writes, [
    {
      functionId: "connect::accounts::set-default",
      payload: { account: "work", service: "google" },
    },
    {
      functionId: "connect::accounts::rename",
      payload: { account: "work", service: "google", to: "office" },
    },
    {
      functionId: "connect::accounts::remove",
      payload: { account: "work", service: "google" },
    },
  ]);
  assert.deepEqual(registry.get(problems), {});
});

test("an account with no identity is named by its suite, never by connect's name for it", async () => {
  const { registry } = await connect(() => ({
    account: "main",
    service: "google",
  }));
  registry.set(makeDefault, { account: "main", suite: google(), who: " " });
  await settled(registry, makeDefault);
  const said = readAs(registry.get(announcement)?.text ?? "", false);
  assert.equal(said, "the Google account is Google's default now.");
  assert.ok(!said.includes("main"), "connect's own name is not said");
});

test("an action connect refuses keeps the page's sentence for it, never the failure's text", async () => {
  const refusal = new AccountNotFound({
    account: "gone",
    available: ["main", "work"],
    service: "google",
    sign_in_url: "https://engine.example.com:3111/connect/start?service=gmail",
  });
  const { registry } = await connect(() => {
    throw typedFailure("connect::accounts::remove", {
      _tag: "AccountNotFound",
      account: refusal.account,
      available: refusal.available,
      service: refusal.service,
      sign_in_url: refusal.sign_in_url,
    });
  });
  registry.set(removeHere, {
    account: "gone",
    suite: google(),
    who: "gone@example.com",
  });
  await settled(registry, removeHere);
  // AccountNotFound carries no phrase of connect's: the page says its own sentence for it.
  assert.deepEqual(registry.get(problems), {
    google:
      "That account is not connected any more. Reload the page to see the accounts there are.",
  });
  assert.equal(JSON.stringify(registry.get(problems)).includes("gone"), false);
});

/** What the page says after Remove, by what connect answers of the key. */
const saidOfKey = async (
  key: string,
  more: Partial<typeof removeAccount.output.Type> = {}
) => {
  const { registry } = await connect(() => ({
    account: "work",
    key,
    service: "google",
    ...more,
  }));
  registry.set(removeHere, { account: "work", suite: google(), who: "Ada" });
  await settled(registry, removeHere);
  return {
    failed: registry.get(problems).google,
    noted: registry.get(keyLeft)?.words,
    said: readAs(registry.get(announcement)?.text ?? "", false),
  };
};

test("Remove says when the account's key stays or goes later, on the page too, and never as a failure", async () => {
  assert.deepEqual(await saidOfKey("deleted"), {
    failed: undefined,
    noted: undefined,
    said: "Google (Ada) is removed.",
  });
  for (const [key, words] of [
    ["kept", /still be on this server/u],
    ["later", /tries again every ten minutes/u],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { failed, noted, said } = await saidOfKey(key);
    assert.match(said, words);
    assert.match(noted ?? "", words);
    assert.equal(failed, undefined);
  }
});

test("Remove says what was to be done first and was not, and that iii couldn't find out", async () => {
  const STAYS = "1 snoozed conversation stays archived in Gmail.";
  const known = await saidOfKey("deleted", {
    undone: { complete: true, says: [STAYS] },
  });
  assert.deepEqual(known, {
    failed: undefined,
    noted: STAYS,
    said: `Google (Ada) is removed. ${STAYS}`,
  });
  const unknown = await saidOfKey("later", {
    undone: { complete: false, says: [] },
  });
  assert.match(
    unknown.noted ?? "",
    /every ten minutes\. iii couldn't find out what became of something planned with it\.$/u
  );
  assert.equal(unknown.failed, undefined);
});
