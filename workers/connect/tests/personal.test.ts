// What the Connections page keeps covered on a stream or a shared screen, and what each account goes
// by there while its name is. What it goes by everywhere else is in called-openly.test.ts.
import assert from "node:assert/strict";

import { test } from "vitest";

import { aloud, calledAmong, inQuestion, openly } from "../ui/src/called.ts";
import {
  isPersonal,
  personalParts,
  renamedTo,
  withoutPersonal,
  holdsMadeFrom,
} from "../ui/src/personal.ts";

const hidden = (text: string, made?: readonly string[]) =>
  personalParts(text, made).filter(({ what }) => what !== undefined);

test.each([
  ["ada@example.com", "email"],
  ["@ada@example.com", "name"],
  ["@ada:matrix.example.org", "name"],
  ["@ada", "name"],
  ["ada.lovelace+news@example.com", "email"],
  ["jürgen@example.com", "email"],
  ["+41 79 000 00 01", "phone number"],
  ["+41790000001", "phone number"],
  ["+1 (555) 010-0199", "phone number"],
  ["+49 (0)30 1234567", "phone number"],
  ["0041 79 000 00 01", "phone number"],
  ["079 000 00 01", "phone number"],
  ["030 1234567", "phone number"],
  ["0151 23456789", "phone number"],
  ["07700 900123", "phone number"],
  ["06 12 34 56 78", "phone number"],
  ["06 12345678", "phone number"],
  ["06-12345678", "phone number"],
  ["02 9876 5432", "phone number"],
  ["04131 12345", "phone number"],
  ["030 / 1234567", "phone number"],
  ["030/1234567", "phone number"],
  ["030 - 1234567", "phone number"],
  ["030\u20131234567", "phone number"],
  ["030\u20111234567", "phone number"],
  ["079\u202F000\u202F00\u202F01", "phone number"],
  ["(0)30 1234567", "phone number"],
  ["030 / 123 45 67", "phone number"],
  ["(0)30 123 45 67", "phone number"],
  ["06 / 12345678", "phone number"],
  ["04131 / 12345", "phone number"],
  ["+41\u202F79\u202F000\u202F00\u202F01", "phone number"],
  ["+49 (0)30 / 1234567", "phone number"],
  ["+49 30 \u2013 1234567", "phone number"],
  ["(555) 010-0199", "phone number"],
  ["41790000001@example.com", "phone number"],
  ["41790000001:12@example.com", "phone number"],
])("%s is covered as one %s", (text, what) => {
  assert.deepEqual(personalParts(text), [{ text, what }]);
});

test.each([
  "Ada",
  "ada-dev",
  "Home 2",
  "Account 12",
  "Acme, Inc.",
  "1.2.3",
  "v2026.12.26",
  "2026-12-26",
  "26.12.2026",
  "01/12/2026 10:30",
  "2026-12-26T10:00:00+01:00",
  "123456789012",
  "0123456789",
  "01-12-2026",
  "0.12.345678",
  "030 12345",
  "08:00 \u2013 12:00",
  "08.2025 \u2013 09.2026",
  "2025 / 2026",
  "(0) 12",
  "1234-5678-9012",
  "123-456-7890",
  "ada-example-com",
  "https://example.com/a?b=1",
])("%s stays readable", (text) => {
  assert.equal(isPersonal(text), false);
});

test("in a sentence only the detail is covered, wherever it is", () => {
  assert.deepEqual(personalParts("Sign in as ada@example.com. Then wait."), [
    { text: "Sign in as " },
    { text: "ada@example.com", what: "email" },
    { text: ". Then wait." },
  ]);
  assert.equal(hidden("ada@example.com or +41 79 000 00 01").length, 2);
});

test("a name made from an email is covered where a sentence says it", () => {
  assert.deepEqual(
    personalParts("Approvals may call it ada-example-com.", [
      "ada-example-com",
    ]),
    [
      { text: "Approvals may call it " },
      { text: "ada-example-com", what: "name" },
      { text: "." },
    ]
  );
});

test("what is said out loud holds no detail", () => {
  assert.equal(
    withoutPersonal("No sign-in of ada@example.com was waiting."),
    "No sign-in of a hidden email was waiting."
  );
  assert.equal(
    renamedTo("The Music account", "bo@example.com"),
    "The Music account has its new name."
  );
  assert.equal(
    renamedTo("The Music account", "Work"),
    "The Music account is now called Work."
  );
});

const ADA = { id: "ada-example-com", name: "ada@example.com" };
const tagsOf = (listed: Parameters<typeof calledAmong>[0]) =>
  [...calledAmong(listed, true).values()].map(({ tag }) => tag);

test("the only account of a service goes by Account", () => {
  assert.deepEqual(calledAmong([ADA], true).get(ADA.id), {
    details: ["ada@example.com"],
    hidden: true,
    made: [ADA.id],
    tag: "Account",
  });
});

test("several are numbered in the order they were connected", () => {
  assert.deepEqual(tagsOf([ADA, { id: "main-2", name: "+41 79 000 00 01" }]), [
    "Account 1",
    "Account 2",
  ]);
});

test("no number is given twice, whoever has it", () => {
  const nameless = { id: "music", name: "Account" };
  const third = { id: "music-3", name: "Account 3" };
  const bo = { id: "bo", name: "bo@example.com" };
  assert.deepEqual(tagsOf([ADA, nameless, bo, third]), [
    "Account 2",
    "Account",
    "Account 4",
    "Account 3",
  ]);
});

test("a name the person gave stays, with who it is under a cover, unless it is an email itself", () => {
  const called = calledAmong(
    [
      { ...ADA, name: "Work", who: "ada@example.com" },
      { id: "bo", name: "bo.work@example.com", who: "bo@example.com" },
      { id: "cleo", name: "Studio", who: "cleo-dev" },
    ],
    true
  );
  assert.deepEqual(called.get(ADA.id), {
    details: ["ada@example.com"],
    made: [ADA.id],
    tag: "Work",
  });
  assert.deepEqual(called.get("bo"), {
    details: ["bo.work@example.com", "bo@example.com"],
    hidden: true,
    tag: "Account 1",
  });
  assert.equal(called.get("cleo")?.tag, "Studio");
  assert.deepEqual(called.get("cleo")?.details, ["cleo-dev"]);
});

test("a fixed name made from an email is no name to show", () => {
  const made = { id: "ada-example-com-2", name: "ada-example-com-2" };
  assert.deepEqual(tagsOf([{ ...made, who: "ada@example.com" }]), ["Account"]);
  assert.deepEqual(tagsOf([made]), ["ada-example-com-2"]);
});

test("an email typed as a name, which Rename turns into words, is covered like the email", () => {
  const long = "ada.with.a.long.family.name@example.com";
  const called = calledAmong(
    [
      { id: "main", name: "ada-example-com", who: "ada@example.com" },
      { id: "main-2", name: "ada-with-a-long-family-name-exam", who: long },
      { id: "main-3", name: "ada", who: "ada@example.com" },
    ],
    true
  );
  assert.deepEqual(
    [...called.values()].map(({ made, tag }) => [tag, made]),
    [
      ["Account 1", ["ada-example-com"]],
      ["Account 2", ["ada-with-a-long-family-name-exam"]],
      ["ada", undefined],
    ]
  );
});

test("a question on a shared screen names the account by its tag alone", () => {
  const all = calledAmong(
    [ADA, { id: "bo", name: "Work", who: "bo@example.com" }],
    true
  );
  const [ada = openly(""), bo = openly("")] = all.values();
  assert.equal(inQuestion(ada, true), "Account 1");
  assert.equal(inQuestion(bo, true), "Work");
  const only = calledAmong([ADA], true).get(ADA.id) ?? openly("");
  assert.equal(inQuestion(only, true), "Account");
  assert.equal(aloud(only, "Music"), "Music");
  assert.equal(aloud(ada, "Music"), "Account 1");
});

test.each([
  ["Ada Example.com", true],
  ["ada-example-com app", true],
  ["app of ada@example.com", true],
  ["ada-example-com-2", true],
  ["Canada example com", false],
  ["Ada", false],
  ["", false],
])("whether the name %s gives ada@example.com away: %s", (name, gives) => {
  assert.equal(holdsMadeFrom(name, "ada@example.com"), gives);
});

test("a name that holds a phone number's digits gives it away, however they are grouped by dashes or spaces", () => {
  assert.equal(holdsMadeFrom("41-79-000-00-01", "+41 79 000 00 01"), true);
  assert.equal(holdsMadeFrom("Work 41", "+41 79 000 00 01"), false);
  assert.equal(holdsMadeFrom("Work", ""), false);
});

/** The text with a box where a name in it is covered. */
const covered = (text: string, made: string, words: string[] = []) =>
  personalParts(text, [made], words).map(({ text: part, what }) =>
    what === undefined ? part : "[]"
  );

test("a name made from a login is covered as a word of its own, one made from an email anywhere", () => {
  assert.deepEqual(
    covered("Approvals in Canada may call it ada.", "ada", ["ada"]),
    ["Approvals in Canada may call it ", "[]", "."]
  );
  const made = "ada-example-com";
  assert.deepEqual(covered(`${made}-2, ${made}2 and X${made}`, made), [
    "[]",
    "-2, ",
    "[]",
    "2 and X",
    "[]",
  ]);
});
