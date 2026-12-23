// How the Connections page draws a row, from what suitesOf hands it: a suite is Connected while
// any account works, else what it waits for; the tabs it is under and where it sorts; and a
// worker named by its service.
import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import {
  accountAt,
  accountLook,
  accountTags,
  accountTitle,
  needsAttention,
  removalWords,
  renameStart,
  suiteLook,
  suitesUnder,
  workerName,
} from "../ui/src/look.ts";
import type { Tab } from "../ui/src/look.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";

const suites = suitesOf(sample.services, sample.accounts, sample.clients);
const suite = (id: string): SuiteRow => {
  const found = suites.find((each) => each.id === id);
  assert.ok(found, `the sample has ${id}`);
  return found;
};

const googleAccount = (name: string) => {
  const found = suite("google").accounts.find((row) => row.account === name);
  assert.ok(found, `google has ${name}`);
  return found;
};

const idsUnder = (list: readonly SuiteRow[], tab: Tab) =>
  suitesUnder(list, tab).map((each) => each.id);

test("a suite with a working account is connected, whatever else it waits for", () => {
  // google has one account that works and one that needs sign-in.
  assert.deepEqual(suiteLook(suite("google")), { status: "connected" });
  assert.deepEqual(
    suiteLook({
      ...suite("google"),
      needsApp: { redirect: "https://engine.example.com/connect/callback" },
    }),
    { status: "connected" }
  );
  assert.deepEqual(suiteLook(suite("todoist")), { status: "connected" });
});

test("a suite with no working account shows what it waits for", () => {
  // Its app is the first step of connecting it, not something wrong.
  assert.deepEqual(suiteLook(suite("zendesk")), { status: "disconnected" });
  assert.deepEqual(suiteLook(suite("notes")), { status: "disconnected" });
  assert.deepEqual(
    suiteLook({ ...suite("zendesk"), notYet: "It waits for its API." }),
    { label: "Not connectable yet", status: "disconnected" }
  );
  const signedOut: SuiteRow = {
    ...suite("google"),
    accounts: [googleAccount("work")],
  };
  assert.deepEqual(suiteLook(signedOut), {
    label: "Needs sign-in",
    status: "error",
  });
});

test("an account needing the person says so; one that works is connected", () => {
  assert.deepEqual(accountLook(suite("google"), googleAccount("main")), {
    status: "connected",
  });
  assert.deepEqual(accountLook(suite("google"), googleAccount("work")), {
    label: "Needs sign-in",
    status: "error",
  });
});

test("tabs hold what needs the person, what is connected and what can be connected now", () => {
  assert.deepEqual(idsUnder(suites, "attention"), ["google"]);
  assert.deepEqual(idsUnder(suites, "connected"), ["google", "todoist"]);
  assert.deepEqual(idsUnder(suites, "available"), ["notes", "zendesk"]);
  const waiting: SuiteRow = { ...suite("notes"), notYet: "Not yet." };
  assert.deepEqual(idsUnder([waiting], "available"), []);
  const lost: SuiteRow = {
    ...suite("todoist"),
    needsApp: { redirect: "https://engine.example.com/connect/callback" },
  };
  assert.equal(needsAttention(lost), true);
  assert.equal(needsAttention(waiting), false);
  assert.equal(needsAttention(suite("todoist")), false);
});

test("All preserves list order regardless of status", () => {
  const waiting: SuiteRow = {
    ...suite("notes"),
    id: "later",
    notYet: "Not yet.",
  };
  assert.deepEqual(idsUnder([waiting, ...suites], "all"), [
    "later",
    "google",
    "notes",
    "todoist",
    "zendesk",
  ]);
});

test("an account is titled by the name the person gave it, who it is under it; until then by who it is", () => {
  const work = googleAccount("work");
  assert.deepEqual(accountTitle({ ...work, named: false }), {
    title: work.who,
  });
  assert.deepEqual(accountTitle({ ...work, named: true }), {
    title: "work",
    who: work.who,
  });
  // A name the same as who it is is said once.
  assert.deepEqual(accountTitle({ ...work, account: work.who, named: true }), {
    title: work.who,
  });
});

test("Rename, More, Labels and Remove use the current title even when the identity is an old name", () => {
  const exa = { ...suite("notes"), name: "Exa" };
  const row = { ...googleAccount("work"), named: true, who: "new-12345678" };
  assert.equal(accountAt(exa, row), "work at Exa");
  assert.equal(accountAt(exa, { ...row, account: "office" }), "office at Exa");
  assert.equal(
    accountAt(exa, { ...row, named: false, who: "Ada" }),
    "Ada at Exa"
  );
});

test("Remove distinguishes keys, websites and sign-ins that may have granted access", () => {
  const notes = suite("notes");
  const declared = {
    kind: "key",
    owner: "running",
    readers: "owner",
    keptElsewhere: false,
  } as const;
  for (const row of [notes, { ...notes, declared }]) {
    assert.match(removalWords(row), /key.*here.*valid.*revoke/iu);
    assert.doesNotMatch(removalWords(row), /app|sign-in/iu);
  }
  // One that ends with the account never says that it stays valid.
  const [account] = suite("google").accounts;
  assert.ok(account);
  const github = { ...notes, name: "GitHub", removalEnds: true } as const;
  const other = removalWords({ ...github, accounts: [account, account] });
  assert.match(
    other,
    /ends this account's sign-in.*other GitHub accounts stay/u
  );
  assert.doesNotMatch(other, /everything|coding agents/iu);
  const ends = removalWords({ ...github, accounts: [account] });
  assert.match(ends, /ends the sign-in at GitHub.*coding agents/u);
  assert.doesNotMatch(ends, /stays valid|may still list/u);
  for (const name of ["ASVZ", "Network"]) {
    const web = removalWords({ ...notes, name, takes: "web" });
    assert.equal(
      web,
      `This removes the account and its saved session here. It doesn't sign you out at ${name}.`
    );
  }
  for (const takes of ["sign_in", "mcp"] as const) {
    assert.match(
      removalWords({ ...suite("google"), takes }),
      /may still list the app/u
    );
  }
});

test("Rename starts empty, the identity as its hint, until the person chose a name", () => {
  const main = googleAccount("main");
  assert.deepEqual(renameStart({ ...main, named: false }), {
    initial: "",
    placeholder: main.who,
  });
  assert.deepEqual(renameStart({ ...main, named: true }), {
    initial: "main",
    placeholder: "work",
  });
});

test("Default shows only beside another account", () => {
  const main = googleAccount("main");
  assert.equal(main.isDefault, true);
  assert.equal(accountTags(suite("google"), main).isDefault, true);
  assert.equal(
    accountTags({ ...suite("google"), accounts: [main] }, main).isDefault,
    false
  );
});

test("a worker is named by its service, else by its own name", () => {
  assert.equal(workerName("google-drive"), "Google Drive");
  assert.equal(workerName("web-sessions"), "Web Sessions");
});
