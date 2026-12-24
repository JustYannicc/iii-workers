import assert from "node:assert/strict";

import { test } from "vitest";

import { endingOf, withoutDetails } from "../ui/src/account-words.ts";

const account = (account_id: string, account_name: string) => ({
  account_id,
  account_name,
  production: false,
  roles: ["Reader"],
});

test("accounts with one name are told apart by as many digits as it takes", () => {
  const one = account("111111119012", "Sandbox");
  const same = account("222222229012", "Sandbox ");
  const other = account("333333335678", "Sandbox");
  const alone = account("444444444444", "Live");
  const all = [one, same, other, alone];
  assert.equal(endingOf(one, all), "ending in 19012");
  assert.equal(endingOf(same, all), "ending in 29012");
  assert.equal(endingOf(other, all), "ending in 5678");
  assert.equal(endingOf(alone, all), undefined);
});

const cut = (end: string) =>
  withoutDetails(
    `an explicit deny in a service control policy: arn:aws:organizations::${end}`
  );

test("an account's number cut off at the end is left out too", () => {
  for (const end of ["2", "210987654", "21098765432"]) {
    assert.ok(cut(end).endsWith("arn:aws:organizations::…"), end);
  }
  assert.ok(cut("210987654321").endsWith("::…4321"));
  assert.equal(withoutDetails("Try again in 300"), "Try again in 300");
  for (const end of ["ana@", "ana@exam", "ana@example.c"]) {
    assert.equal(
      withoutDetails(`No access for ${end}`),
      "No access for an email"
    );
  }
});

test("a refusal says neither the account's number nor who asked", () => {
  assert.equal(
    withoutDetails(
      "User: arn:aws:sts::123456789012:assumed-role/ReadOnly/ana@example.com is not authorized to perform: ec2:DescribeVpcs"
    ),
    "User: arn:aws:sts::…9012:assumed-role/ReadOnly/… is not authorized to perform: ec2:DescribeVpcs"
  );
  assert.equal(
    withoutDetails(
      "No AWS account 123456789012 is assigned to ana@example.com. Request 0a1b2c3d-0000-4000-8000-444455556666."
    ),
    "No AWS account …9012 is assigned to an email. Request 0a1b2c3d-0000-4000-8000-444455556666."
  );
});
