// The Accounts page's account actions (ui/src/state.ts) over an in-memory console client: making
// an account the default, renaming it, labelling it and removing it each call connect's own
// function with exactly what was asked, a refusal stays with the suite, and bringing an account in
// runs its dry run and its import with the reference, never a token.
import assert from "node:assert/strict";

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import { AccountNotFound } from "../src/contracts.ts";
import { sample } from "../ui/fixtures/sample.ts";
import { GENERIC } from "../ui/src/failure-words.ts";
import {
  announcement,
  checkImportHere,
  importHere,
  keyLeft,
  labelHere,
  makeDefault,
  problems,
  removeHere,
  renameHere,
} from "../ui/src/state.ts";
import { labelsOf, suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";

const [work, main] = sample.accounts;

const google = (): SuiteRow => {
  const found = suitesOf(sample.services, sample.accounts, sample.clients).find(
    (each) => each.id === "google"
  );
  assert.ok(found, "the sample has a google suite");
  return found;
};

/** Connect as the page writes to it: each answer or refusal by function. */
const connect = (answer: (functionId: string) => object) => {
  const console = fakeConsole(answer);
  return { asked: console.calls, console };
};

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

test("an account's actions call connect's own functions with exactly what was asked", async () => {
  assert.ok(work && main, "the sample has two google accounts");
  const { asked, console } = connect((functionId) =>
    functionId === "connect::accounts::label"
      ? { ...work, labels: ["work", "team"] }
      : { account: "work", service: "google" }
  );
  const registry = console.registry();
  const suite = google();
  // What is sent is connect's name for the account; what is said is who the row shows it is.
  const who = "ada.work@example.com";
  registry.set(makeDefault, { account: "work", suite, who });
  await settled(registry, makeDefault);
  assert.equal(
    registry.get(announcement)?.text,
    "ada.work@example.com is Google's default now."
  );
  registry.set(renameHere, { account: "work", suite, to: "office", who });
  await settled(registry, renameHere);
  assert.equal(
    registry.get(announcement)?.text,
    "The Google account is now called office."
  );
  registry.set(labelHere, {
    account: "work",
    labels: ["work", "team"],
    suite,
    who,
  });
  await settled(registry, labelHere);
  assert.equal(
    registry.get(announcement)?.text,
    "ada.work@example.com is labelled work, team."
  );
  registry.set(removeHere, { account: "work", suite, who });
  await settled(registry, removeHere);
  assert.equal(
    registry.get(announcement)?.text,
    "Google (ada.work@example.com) is removed."
  );
  assert.deepEqual(asked, [
    {
      functionId: "connect::accounts::set-default",
      payload: { account: "work", service: "google" },
    },
    {
      functionId: "connect::accounts::rename",
      payload: { account: "work", service: "google", to: "office" },
    },
    {
      functionId: "connect::accounts::label",
      payload: { account: "work", labels: ["work", "team"], service: "google" },
    },
    {
      functionId: "connect::accounts::remove",
      payload: { account: "work", service: "google" },
    },
  ]);
  assert.deepEqual(registry.get(problems), {});
});

test("an account with no identity is named by its suite, never by connect's name for it", async () => {
  const { console } = connect(() => ({ account: "main", service: "google" }));
  const registry = console.registry();
  registry.set(makeDefault, { account: "main", suite: google(), who: " " });
  await settled(registry, makeDefault);
  const said = registry.get(announcement)?.text ?? "";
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
  const { console } = connect(() => {
    throw typedFailure("connect::accounts::remove", {
      _tag: "AccountNotFound",
      account: refusal.account,
      available: refusal.available,
      service: refusal.service,
      sign_in_url: refusal.sign_in_url,
    });
  });
  const registry = console.registry();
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

test("an import runs its dry run and then the import with the export's reference and the suite's app", async () => {
  assert.ok(main, "the sample has a google account");
  const suite = google();
  assert.deepEqual(suite.importHere, { clientId: "google-app" });
  const dryRun = {
    account: "home",
    checks: [{ check: "export", detail: "The export is ready.", ok: true }],
    ready: true,
    replaces: false,
    rotating: false,
    service: "google",
  };
  const { asked, console } = connect((functionId) =>
    functionId === "connect::accounts::import-check"
      ? dryRun
      : { ...main, account: "home", labels: ["home"] }
  );
  const registry = console.registry();
  const given = {
    account: "home",
    clientId: "google-app",
    labels: ["home"],
    refreshToken: "secret://IMPORT_GOOGLE_HOME",
    suite,
  };
  registry.set(checkImportHere, given);
  await settled(registry, checkImportHere);
  const checked = await Effect.runPromise(
    AtomRegistry.getResult(registry, checkImportHere, {
      suspendOnWaiting: true,
    })
  );
  assert.deepEqual(checked, dryRun);
  registry.set(importHere, given);
  await settled(registry, importHere);
  assert.equal(
    registry.get(announcement)?.text,
    "Google (home) is brought in."
  );
  const base = {
    account: "home",
    client_id: "google-app",
    refresh_token: "secret://IMPORT_GOOGLE_HOME",
    service: "google",
  };
  assert.deepEqual(asked, [
    { functionId: "connect::accounts::import-check", payload: base },
    {
      functionId: "connect::accounts::import",
      payload: { ...base, labels: ["home"] },
    },
  ]);
});

test("a refused import is the form's to show, and nothing is said out loud", async () => {
  const { console } = connect(() => {
    throw typedFailure("connect::accounts::import", {
      _tag: "SignInFailed",
      kind: "not_set_up",
      reason: "the export is not there",
    });
  });
  const registry = console.registry();
  registry.set(importHere, {
    clientId: "google-app",
    refreshToken: "secret://IMPORT_GOOGLE_HOME",
    suite: google(),
  });
  const exit = await Effect.runPromise(
    Effect.exit(
      AtomRegistry.getResult(registry, importHere, { suspendOnWaiting: true })
    )
  );
  assert.ok(Exit.isFailure(exit));
  // The form shows the failure's message: the page's words, never the reason connect did not phrase.
  const shownToForm = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
  assert.equal(
    shownToForm instanceof Error ? shownToForm.message : undefined,
    GENERIC
  );
  assert.equal(registry.get(announcement), null);
  assert.deepEqual(registry.get(problems), {});
});

test("labels typed with commas between become connect's names, each once", () => {
  assert.deepEqual(labelsOf(" Work, personal,,Side Project , work"), [
    "work",
    "personal",
    "side-project",
  ]);
  assert.deepEqual(labelsOf(""), []);
});

test("only a suite whose OAuth app the instance was given offers an import", () => {
  const suites = suitesOf(sample.services, sample.accounts, sample.clients);
  assert.deepEqual(
    suites
      .filter((each) => each.importHere !== undefined)
      .map((each) => each.id),
    ["google"]
  );
  const labels = suites
    .find((each) => each.id === "google")
    ?.accounts.map((row) => row.labels);
  assert.deepEqual(labels, [["personal"], ["work"]]);
});

/** What the page says after Remove, by what connect answers of the key. */
const saidOfKey = async (key: string) => {
  const { console } = connect(() => ({
    account: "work",
    key,
    service: "google",
  }));
  const registry = console.registry();
  registry.set(removeHere, { account: "work", suite: google(), who: "Ada" });
  await settled(registry, removeHere);
  return {
    failed: registry.get(problems).google,
    noted: registry.get(keyLeft)?.words,
    said: registry.get(announcement)?.text ?? "",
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
