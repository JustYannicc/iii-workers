// What an account goes by on a console of one's own, for each thing a service can say of whose it is:
// an email, a phone number, a login, a person's name, a workspace, or nothing at all.
import assert from "node:assert/strict";

import { test } from "vitest";

import { readAs } from "../ui/src/both-ways.ts";
import {
  aloud,
  atService,
  calledAmong,
  inQuestion,
  ofService,
} from "../ui/src/called.ts";
import { calledIn, whoAloud } from "../ui/src/look.ts";
import { mcpCalled } from "../ui/src/mcp-accounts.ts";
import { stepCalled } from "../ui/src/steps.ts";
import type { StepRow } from "../ui/src/steps.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { Account } from "../ui/src/suites.ts";
import { chat, keyAccount, service } from "./service-answers.ts";

const ADA = "ada@example.com";
const BO = "bo@example.com";

const { identity_unknown: _unknown, ...KNOWN } = keyAccount("notes");
/** An account whose service says who it is. */
const who = (
  account: string,
  day: number,
  identity: { readonly email?: string; readonly name: string },
  more: Partial<Account> = {}
): Account => ({
  ...KNOWN,
  account,
  connected_at: `2026-03-0${day}T09:00:00Z`,
  // As connect says it: the name somebody chose, else the email, else what the service calls it.
  display_name: more.title ?? identity.email ?? identity.name,
  identity: { id: `u-${account}`, ...identity },
  ...more,
});
/** One whose service cannot say it. */
const nobody = (account: string, day: number, more: Partial<Account> = {}) => ({
  ...keyAccount("notes", account),
  connected_at: `2026-03-0${day}T09:00:00Z`,
  display_name: day === 1 ? "Notes" : `Notes ${day}`,
  ...more,
});

const suiteWith = (accounts: readonly Account[], live = false) => {
  const [suite] = suitesOf(
    [service("notes", "Notes", "key")],
    accounts,
    [],
    undefined,
    live
  );
  assert.ok(suite);
  return suite;
};

/** What each goes by, in the order they are given here, and what stands beside it. */
const calledOf = (accounts: readonly Account[], live = false) => {
  const suite = suiteWith(accounts, live);
  return accounts.map(({ account }) => {
    const { details, tag } = calledIn(suite, { account });
    return [tag, ...details];
  });
};

test.each([
  ["an email", { name: ADA }, [ADA]],
  ["a login and an email", { email: ADA, name: "ada-dev" }, [ADA, "ada-dev"]],
  ["a person's name and email", { email: ADA, name: "Ada" }, [ADA, "Ada"]],
  ["a login", { name: "ada-dev" }, ["ada-dev"]],
  ["a handle", { name: "@ada" }, ["@ada"]],
  ["a person's name", { name: "Ada Example" }, ["Ada Example"]],
  ["a calendar or a home", { name: "Garden House" }, ["Garden House"]],
])("where its service says %s", (_what, identity, called) => {
  assert.deepEqual(calledOf([who("main", 1, identity)]), [called]);
});

test("a name of the person's comes first, with the email or who it is beside it", () => {
  const named = { title: "work" };
  assert.deepEqual(
    calledOf([
      who("main", 1, { email: ADA, name: "ada-dev" }, named),
      who("main-2", 2, { name: "bo-dev" }, { title: "home" }),
      nobody("main-3", 3, { title: "spare" }),
    ]),
    [["work", ADA, "ada-dev"], ["home", "bo-dev"], ["spare"]]
  );
});

test("an email given beside a key comes before the login its service says, unless the person named it", () => {
  // connect says it in what it displays alone, where it has no other word for it.
  const beside = who("main", 1, { name: "ada-dev" }, { display_name: ADA });
  assert.deepEqual(calledOf([beside]), [[ADA, "ada-dev"]]);
  assert.deepEqual(calledOf([beside], true), [["Account", ADA]]);
  const named = who("main", 1, { name: "ada-dev" }, { title: BO });
  assert.deepEqual(calledOf([named]), [[BO, "ada-dev"]]);
});

test("on a shared screen a login is covered where connect says the email but not what it displays", () => {
  const { display_name: _older, ...row } = who("main", 1, {
    email: ADA,
    name: "ada-dev",
  });
  assert.deepEqual(calledOf([row], true), [["Account", ADA]]);
});

test("a name made from the email is the email", () => {
  assert.deepEqual(
    calledOf([
      who("ada-example-com", 1, { name: ADA }, { named: true }),
      who("main-2", 2, { name: BO }, { title: "bo-example-com" }),
    ]),
    [[ADA], [BO]]
  );
});

test("those with nothing better go by the service, numbered from the second on", () => {
  assert.deepEqual(calledOf([nobody("notes", 1)]), [["Notes"]]);
  const { display_name: _named, ...older } = nobody("notes-3", 3);
  assert.deepEqual(
    calledOf([
      nobody("notes", 1),
      nobody("notes-2", 2),
      older,
      who("main", 4, { name: ADA }),
    ]),
    [["Notes"], ["Notes 2"], ["Notes 3"], [ADA]]
  );
});

test("a number somebody's name has already is passed over", () => {
  const all = calledAmong(
    [
      { id: "a", name: "Notes 2", isGiven: true },
      { id: "b", name: "Notes", service: "Notes" },
      { id: "c", name: "Notes 2", service: "Notes" },
    ],
    false
  );
  assert.deepEqual(
    [...all.values()].map(({ tag }) => tag),
    ["Notes 2", "Notes", "Notes 3"]
  );
});

test("two with the same login are told apart by their workspace's address, else by a number", () => {
  const same = { name: "ada" };
  assert.deepEqual(
    calledOf([
      who("one", 1, same, { site: "one.example.org" }),
      who("two", 2, same, { site: "two.example.org" }),
    ]),
    [["ada at one.example.org"], ["ada at two.example.org"]]
  );
  assert.deepEqual(calledOf([who("one", 1, same), who("two", 2, same)]), [
    ["ada"],
    ["ada 2"],
  ]);
  // One alone needs no address.
  assert.deepEqual(
    calledOf([who("one", 1, same, { site: "one.example.org" })]),
    [["ada"]]
  );
});

test("on a shared screen a login is covered even when no email is known", () => {
  const accounts = [
    who("main", 1, { email: ADA, name: "ada-dev" }),
    who("bo-example-com", 2, { email: BO, name: "Bo" }, { title: "work" }),
    who("main-3", 3, { name: "cleo@example.com" }),
    who("main-4", 4, { name: "dana-dev" }),
  ];
  assert.deepEqual(calledOf(accounts, true), [
    ["Account 1", ADA],
    ["work", BO],
    ["Account 2", "cleo@example.com"],
    ["Account 3", "dana-dev"],
  ]);
  // Its fixed name gives the email away.
  assert.deepEqual(
    calledIn(suiteWith(accounts, true), { account: "bo-example-com" }).made,
    ["bo-example-com", "Bo"]
  );
});

test("a login and its fixed label stay covered even when used as a title", () => {
  const madeOf = (account: Account) =>
    calledIn(
      suiteWith([account, who("main-2", 2, { name: BO })], true),
      account
    ).made;
  const known = { email: ADA, name: "ada-dev" };
  assert.deepEqual(madeOf(who("ada-dev", 1, known)), ["ada-dev"]);
  assert.deepEqual(madeOf(who("ada-dev-2", 1, known, { title: "work" })), [
    "ada-dev-2",
    "ada-dev",
  ]);
  assert.deepEqual(madeOf(who("ada-dev", 1, { name: "ada-dev" })), ["ada-dev"]);
  // Typed by the person as they made it, or given in Rename.
  assert.deepEqual(madeOf(who("ada-dev", 1, known, { named: true })), [
    "ada-dev",
  ]);
  assert.deepEqual(madeOf(who("main", 1, known, { title: "ada-dev" })), [
    "ada-dev",
  ]);
  // A login can also happen to match the default label.
  assert.deepEqual(madeOf(who("main", 1, { email: ADA, name: "main" })), [
    "main",
  ]);
});

test("a login is covered as a word even when the fixed name came from the email", () => {
  const wordsOf = (account: string, name: string) =>
    calledIn(suiteWith([who(account, 1, { email: ADA, name })], true), {
      account,
    }).words;
  assert.deepEqual(wordsOf("ada", "ada"), ["ada"]);
  assert.deepEqual(wordsOf("ada-example-com", "ada"), ["ada"]);
  assert.equal(wordsOf("ada-example-com", ADA), undefined);
});

test("a network's account goes by its phone number, one it says nothing of by the network", () => {
  const row: StepRow = {
    ...chat,
    accounts: [
      { account: "main", name: "+41 79 000 00 01", status: "connected" },
      {
        account: "main-2",
        name: "+41 79 000 00 02",
        status: "connected",
        title: "Work",
      },
      { account: "main-3", name: "", status: "connected" },
    ],
  };
  const called = row.accounts.map((each) => stepCalled(row, each, false));
  assert.deepEqual(
    called.map(({ details, given, tag }) => [tag, details, given]),
    [
      ["+41 79 000 00 01", [], undefined],
      ["Work", ["+41 79 000 00 02"], "phone number"],
      [row.name, [], undefined],
    ]
  );
});

test("an MCP server's accounts go by the service, numbered, and by a name of the person's", () => {
  const accounts = [
    { label: "main" },
    { label: "main-2" },
    { label: "main-3", title: "Work" },
  ];
  assert.deepEqual(
    accounts.map(({ label }) => {
      const { given, tag } = mcpCalled("Cloud", accounts, label, false);
      return [tag, given];
    }),
    [
      ["Cloud", undefined],
      ["Cloud 2", undefined],
      ["Work", "service"],
    ]
  );
});

test("what it would go by without its name is known only while it has one", () => {
  const named = { title: "work" };
  const suite = suiteWith([
    who("a", 1, { name: ADA }, named),
    who("b", 2, { name: "bo-dev" }, { title: "home" }),
    nobody("c", 3, { title: "spare" }),
    who("d", 4, { name: "cleo-dev" }),
    who("e", 5, { name: BO }, { title: "bo-example-com" }),
  ]);
  assert.deepEqual(
    ["a", "b", "c", "d", "e"].map(
      (account) => calledIn(suite, { account }).given
    ),
    ["email", "name", "service", undefined, undefined]
  );
});

test("a question and a message name it by what stands on its row", () => {
  const suite = suiteWith([
    who("a", 1, { name: ADA }, { title: "work" }),
    who("b", 2, { name: BO }),
    nobody("c", 3),
    nobody("d", 4),
  ]);
  const questions = suite.accounts.map((row) =>
    inQuestion(calledIn(suite, row), false)
  );
  assert.deepEqual(questions.toSorted(), [
    "Notes",
    "Notes 2",
    BO,
    `work (${ADA})`,
  ]);
  const said = suite.accounts.map((row) => whoAloud(suite, row));
  // The service alone, which the message says already, and a stand-in for a shared screen.
  assert.deepEqual(
    said.map((each) => readAs(each, false)),
    ["work", BO, "", "Notes 2"]
  );
  assert.equal(ofService("Notes", "Notes 2"), "Notes 2");
  assert.equal(ofService("Notes", BO), `Notes: ${BO}`);
  assert.equal(atService("Notes 2", "Notes"), "Notes 2");
  assert.equal(atService(BO, "Notes"), `${BO} at Notes`);
  assert.equal(
    aloud({ details: [], service: "alone", tag: "Notes" }, "it"),
    "it"
  );
});
