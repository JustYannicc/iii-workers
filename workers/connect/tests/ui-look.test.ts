// How the Connections page names and sorts what suitesOf hands it: the tabs a service is under, what
// an account is called, what its removal says, and a worker named by its service.
import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import {
  accountAt,
  accountTitle,
  needsAttention,
  removalWords,
  suitesUnder,
  workerName,
} from "../ui/src/look.ts";
import type { Tab } from "../ui/src/look.ts";
import { accountsFrom } from "../ui/src/one-flow/from-rows.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { AccountRow, SuiteRow } from "../ui/src/suites.ts";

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

test("an account needing the person says so and why; one that works is connected", () => {
  assert.deepEqual(
    accountsFrom(suite("google")).map(({ about, status }) => [
      status.state,
      about?.includes("Google asked for a new sign-in.") === true,
    ]),
    [
      ["connected", false],
      ["needs_sign_in", true],
    ]
  );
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

const said = (row: AccountRow) =>
  accountAt({ ...suite("notes"), accounts: [row], name: "Exa" }, row);

test("what is said of an account uses its current title even when the identity is an old name", () => {
  const row = { ...googleAccount("work"), named: true, who: "new-12345678" };
  assert.equal(said(row), "work at Exa");
  assert.equal(said({ ...row, account: "office" }), "office at Exa");
  const unnamed = { ...row, named: false, who: "Ada" };
  assert.equal(said({ ...unnamed, email: undefined }), "Ada at Exa");
  assert.equal(
    said({ ...unnamed, email: "ada@example.com" }),
    "ada@example.com at Exa"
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

test("a worker is named by its service, else by its own name", () => {
  assert.equal(workerName("google-drive"), "Google Drive");
  assert.equal(workerName("web-sessions"), "Web Sessions");
});
