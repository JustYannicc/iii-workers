// What the dialog's answers ask connect for, and how it tells that a sign-in ended.
import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import { serviceFrom } from "../ui/src/one-flow/from-rows.ts";
import type { App } from "../ui/src/one-flow/service.ts";
import {
  accountsNow,
  appInputFrom,
  flowNow,
  keyFrom,
  signInFrom,
  standingOf,
} from "../ui/src/one-flow/to-connect.ts";
import type { Standing } from "../ui/src/one-flow/to-connect.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { AccountRow, SuiteRow } from "../ui/src/suites.ts";

const suites = suitesOf(sample.services, sample.accounts, sample.clients);
const suite = (id: string): SuiteRow => {
  const found = suites.find((each) => each.id === id);
  assert.ok(found, `the sample has ${id}`);
  return found;
};
const google = suite("google");
const [first] = google.accounts;
assert.ok(first);

test("a second account is started beside the first, never on it", () => {
  const { input } = signInFrom(google, undefined, { asked: {}, leftOut: [] });
  assert.notEqual(input.account, undefined);
  assert.equal(
    google.accounts.some(({ account }) => account === input.account),
    false
  );
});

test("signing in again keeps the account, and takes the app the person picked", () => {
  const { input } = signInFrom(google, first, {
    app: "work",
    asked: {},
    leftOut: [],
  });
  assert.equal(input.account, first.account);
  assert.equal(input.client_ref, "work");
});

test("an automatic app is connect's own choice", () => {
  const { input } = signInFrom(google, undefined, {
    app: "automatic",
    asked: {},
    leftOut: [],
  });
  assert.equal(input.client_ref, undefined);
});

test("a key goes to the account it replaces, with what was asked beside it", () => {
  const notes: SuiteRow = {
    ...suite("notes"),
    keyHere: {
      fields: [{ label: "Vault", name: "vault" }],
      service: "notes",
      site: "Address",
    },
  };
  assert.deepEqual(
    keyFrom(notes, first, {
      asked: { site: "Notes.Example.com", vault: "iii" },
      key: "k",
      leftOut: [],
    }),
    {
      account: first.account,
      fields: { vault: "iii" },
      key: "k",
      site: "notes.example.com",
    }
  );
});

test("a new app is named without asking, an edited one keeps its name and its secret", () => {
  const app = {
    accounts: [],
    clientId: "old",
    name: "Google app",
    redirect: "https://engine.example.com/connect/callback",
    ref: "one",
    service: "google",
  };
  const given = { clientId: "new", secret: "" };
  assert.deepEqual(appInputFrom(google, [app], given, undefined), {
    clientId: "new",
    name: "Google app 2",
  });
  assert.deepEqual(appInputFrom(google, [app], given, "one"), {
    clientId: "new",
    clientRef: "one",
    name: "Google app",
  });
});

test("a started sign-in ends with its own account's state", () => {
  const { told: _told, ...works } = { ...first, needsPerson: false };
  const added: AccountRow = {
    ...works,
    account: "added",
    named: true,
    proof: "proved",
  };
  const at = (more: Partial<Standing>) =>
    standingOf({
      before: accountsNow(google),
      opening: false,
      own: undefined,
      problem: null,
      suite: google,
      wait: undefined,
      ...more,
    });
  const wait = { name: "Google", suite: "google" };
  assert.equal(at({ opening: true }), undefined);
  assert.deepEqual(at({ wait }), { type: "started" });
  assert.deepEqual(at({ wait: { ...wait, checking: true } }), {
    type: "checking",
  });
  assert.deepEqual(at({ problem: "Declined." }), {
    said: "Declined.",
    type: "refused",
  });
  // The lists have not been read again yet.
  assert.deepEqual(at({}), { type: "checking" });
  assert.equal(
    at({ suite: { ...google, accounts: [...google.accounts, added] } })?.type,
    "connected"
  );
  // Signed in, and what is missing is not the sign-in's.
  const url = "https://example.com/apis";
  const lacking = { ...added, apisOff: { names: ["Gmail"], url } };
  const kept = at({
    suite: { ...google, accounts: [...google.accounts, lacking] },
  });
  assert.ok(kept?.type === "kept");
  assert.deepEqual(kept.page, { does: "switch-on", url });
  assert.match(kept.said ?? "", /^Gmail can't work yet/u);
  // Read again, it stands as it did before the sign-in, unless that was said since.
  const own = {
    own: "added",
    reading: true,
    suite: { ...google, accounts: [lacking] },
  };
  assert.deepEqual(at(own), { type: "checking" });
  assert.equal(at({ ...own, kept: true })?.type, "kept");
  assert.equal(
    at({
      own: "added",
      suite: { ...google, accounts: [{ ...added, needsPerson: true }] },
    })?.type,
    "stopped"
  );
});

const newApp = {
  accounts: [],
  clientId: "id",
  name: "Google app",
  redirect: "https://engine.example.com/connect/callback",
  ref: "new",
  service: "google",
};
const savingAt = (more: Partial<Parameters<typeof flowNow>[0]>) =>
  flowNow({
    apps: [],
    open: {
      flow: { leftOut: [], step: { at: "app" } },
      own: undefined,
      saving: { refs: [] },
    },
    problem: null,
    sending: false,
    suite: google,
    wait: undefined,
    ...more,
  });

test("a saved app is picked once the lists have it, and a refused one keeps its form", () => {
  assert.equal(savingAt({ sending: true }).savingApp, true);
  assert.equal(savingAt({}).savingApp, true);
  assert.equal(savingAt({ apps: [newApp] }).flow?.app, "new");
  assert.deepEqual(savingAt({ problem: "Not accepted." }).flow?.step, {
    at: "app",
    said: "Not accepted.",
  });
});

const formWith = (row: SuiteRow, apps: readonly App[]) =>
  flowNow({
    apps,
    open: {
      flow: { leftOut: [], step: { at: "app" } },
      noApp: true,
      own: undefined,
    },
    problem: null,
    sending: false,
    suite: row,
    wait: undefined,
  }).flow;

test("a form that opened for want of a free app stays until one is, however many are taken", () => {
  const taken: App = { ...newApp, inUse: true, isDefault: true, ref: "taken" };
  const own: SuiteRow = { ...google, appPerAccount: true };
  assert.equal(formWith(own, [taken])?.step.at, "app");
  assert.equal(formWith(own, [taken, newApp])?.app, "new");
  assert.equal(formWith(google, [taken])?.app, "taken");
});

/** A website with these addresses and accounts. */
const site = (options: NonNullable<SuiteRow["webOptions"]>): SuiteRow => ({
  ...google,
  accounts: [],
  takes: "web",
  webOptions: options,
});

test("a website asks for its address only where it has several, and the first one needs no naming", () => {
  const meant = "https://a.example.com";
  const other = "https://b.example.com";
  assert.equal(
    serviceFrom(site({ homes: [meant], ready: true })).asks,
    undefined
  );
  // The one meant when none is named has no entry of its own in the list.
  const several = site({ default_home: meant, homes: [other], ready: true });
  const [asked] = serviceFrom(several).asks ?? [];
  assert.equal(asked?.default, meant);
  assert.deepEqual(
    asked.options?.map(({ value }) => value),
    [meant, other]
  );
  const originFor = (origin: string) =>
    signInFrom(several, undefined, { asked: { origin }, leftOut: [] }).origin;
  assert.equal(originFor(meant), undefined);
  assert.equal(originFor(other), other);
});
