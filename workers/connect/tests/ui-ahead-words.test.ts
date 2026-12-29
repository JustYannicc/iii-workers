// What the Connections page says of an input a worker asked for ahead: for whom it is, in every line
// that can stand alone, and how long it is kept.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  aheadLine,
  askedAloud,
  howLong,
  inputAloud,
  savedAhead,
  savedUntil,
  whomShown,
} from "../ui/src/ahead-words.ts";
import type { AheadRow } from "../ui/src/ahead-words.ts";
import { askedAhead, suitesOf, wantedNow } from "../ui/src/suites.ts";
import type { Account, InputRow, ServiceEntry } from "../ui/src/suites.ts";
import { keyAccount, service } from "./service-answers.ts";

const UNTIL = "2026-12-26T14:40:00.000Z";
const BO = { id: "1002", name: "Bo Lee (bo@example.com)" };
const forBo: AheadRow = { for: BO, until: UNTIL };
const password: InputRow = {
  called: { last: "password", needed: "a new password" },
  given: false,
  kind: "text",
  label: "New password",
  name: "next-password",
  once: true,
  service: "google-admin",
  serviceName: "Google Admin",
};
const { called: _called, ...uncalled } = password;

test.each([
  ["on a console of one's own", false, "Bo Lee (bo@example.com)"],
  // Brackets would stand around the cover.
  ["on a shared screen", true, "Bo Lee bo@example.com"],
])("the line says what iii needs and for whom, %s", (_where, live, bo) => {
  const refused = { ...forBo, refused: true as const };
  assert.deepEqual(
    [
      aheadLine(password, forBo, live),
      aheadLine(password, refused, live),
      aheadLine(password, { until: UNTIL }, live),
      aheadLine(password, { refused: true, until: UNTIL }, live),
      aheadLine(uncalled, forBo, live),
      aheadLine(uncalled, refused, live),
      // What else stands in brackets stays there.
      aheadLine(
        password,
        { for: { id: "7", name: "Bo Lee (Sales)" }, until: UNTIL },
        live
      ),
    ],
    [
      `iii needs a new password for ${bo}.`,
      `Google Admin refused the last password. iii needs another for ${bo}.`,
      "iii needs a new password.",
      "Google Admin refused the last password. iii needs another.",
      `iii needs “New password” for ${bo}.`,
      `Google Admin refused what you gave last. iii needs another for ${bo}.`,
      "iii needs a new password for Bo Lee (Sales).",
    ]
  );
});

test("a button names the person's email, except on a shared screen", () => {
  assert.equal(
    askedAloud(password, forBo, false),
    "a new password for Bo Lee (bo@example.com)"
  );
  assert.equal(askedAloud(password, forBo, true), "a new password for Bo Lee");
  const only = { ...forBo, for: { id: "8", name: "bo@example.com" } };
  assert.equal(
    inputAloud("Password", { ahead: only }, false),
    "Password for bo@example.com"
  );
  assert.equal(inputAloud("Password", { ahead: only }, true), "Password");
});

test("a long name is cut before the address, and the address never is", () => {
  const address = "maximiliane.hohenstein.montgomery@example.com";
  const long = whomShown(`${"Maximiliane ".repeat(12)}(${address})`);
  assert.match(long, /^Maximiliane .*…/u);
  assert.ok(long.endsWith(`… (${address})`), long);
  assert.ok(long.length <= 80, `${long.length}`);
  const whole = `Bo (${"a".repeat(90)}@example.com)`;
  assert.ok(whomShown(whole).endsWith(`(${"a".repeat(90)}@example.com)`));
  assert.equal(whomShown(BO.name), BO.name);
  // Half an address looks like none any more, and would stand on the page uncovered.
  const bare = `${"b".repeat(90)}@example.com`;
  assert.equal(whomShown(bare), bare);
  assert.equal(whomShown(`${bare} (Sales)`), `${bare} (Sales)`);
  assert.equal(whomShown("a".repeat(300)), `${"a".repeat(79)}…`);
});

test("beside the field stands how long it is kept, as it is for this one", () => {
  assert.equal(
    howLong({ ...password, ahead: forBo }),
    "It's used once, then forgotten. If nothing uses it within an hour, it's forgotten too."
  );
  assert.equal(
    howLong({ ...password, ahead: { until: UNTIL } }),
    "It's used once, then forgotten."
  );
  assert.equal(howLong({ ...password, once: false }), undefined);
});

test("what is given is said with whom it is for, and below that until when", () => {
  const { label } = password;
  assert.equal(
    savedAhead(label, forBo, false),
    "New password for Bo Lee (bo@example.com)"
  );
  assert.equal(
    savedAhead(label, forBo, true),
    "New password for Bo Lee bo@example.com"
  );
  assert.match(savedUntil(forBo), /^Saved until \d\d:40\.$/u);
});

test("an account asked ahead works: it is asked, and nothing of it is a fault", () => {
  const entry = {
    ...service("google-admin", "Google Admin", "key"),
    inputs: [
      {
        called: { last: "password", needed: "a new password" },
        for_whom: true,
        kind: "text",
        label: "New password",
        name: "next-password",
        once: true,
      },
    ],
  } satisfies ServiceEntry;
  const key = `${entry.id}:next-password`;
  const rowOf = (given?: true) => {
    const account: Account = {
      ...keyAccount(entry.id),
      inputs_ahead: [
        { for: BO, input: key, until: UNTIL, ...(given && { given }) },
      ],
    };
    const [suite] = suitesOf([entry], [account]);
    const input = suite?.accounts[0]?.inputs[0];
    assert.ok(input !== undefined);
    return input;
  };
  const asked = rowOf();
  assert.deepEqual(asked.ahead, forBo);
  assert.ok(askedAhead(asked));
  assert.ok(!wantedNow(asked));
  assert.equal(asked.given, false);
  const kept = rowOf(true);
  assert.ok(!askedAhead(kept));
  assert.equal(kept.given, true);
});
