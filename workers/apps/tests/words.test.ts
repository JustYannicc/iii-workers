import assert from "node:assert/strict";

import { test } from "vitest";

import { parseCron, whenOf } from "../src/when.ts";
import {
  appTitle,
  eventTitle,
  firstSentence,
  functionTitle,
} from "../src/words.ts";

const said = (expression: string, zone?: string) => {
  const cron = parseCron(expression, zone);
  return cron === undefined ? undefined : whenOf(cron);
};

test("a schedule in words, and never a guess", () => {
  assert.equal(said("0,30 * * * * *"), "Every 30 seconds");
  assert.equal(said("0 * * * * *"), "Every minute");
  assert.equal(said("0 */10 * * * *"), "Every 10 minutes");
  assert.equal(said("0 0 * * * *"), "Every hour");
  assert.equal(said("0 5 * * * *"), "Every hour, at 5 past");
  assert.equal(said("0 0 */6 * * *"), "Every 6 hours");
  assert.equal(said("0 17 3 * * *"), "Every day at 03:17 (UTC)");
  assert.equal(said("0 0 8,20 * * *"), "Every day at 08:00 and 20:00 (UTC)");
  assert.equal(
    said("0 0 9 * * MON,THU", "Asia/Tokyo"),
    "Every Monday and Thursday at 09:00 (Tokyo time)"
  );
  assert.equal(said("0 0 9 1 * *"), "On day 1 of every month at 09:00 (UTC)");
  assert.equal(said("0 7,19,44 * * * *"), "At set times");
  assert.equal(said("0 0 9 1 6 *"), "At set times");
  assert.equal(said("not a cron"), undefined);
});

test("names a person knows, from ids", () => {
  assert.equal(appTitle("google-calendar"), "Google Calendar");
  assert.equal(appTitle("github-runner"), "GitHub Runner");
  assert.equal(appTitle("disk-warning"), "Disk Warning");
  assert.equal(
    functionTitle("connect::accounts::check-all"),
    "Accounts: check all"
  );
  assert.equal(functionTitle("reader::read"), "Read");
  assert.equal(eventTitle("connect::accounts::on-changed"), "Accounts changed");
  assert.equal(eventTitle("secrets::on-changed"), "Secrets changed");
  assert.equal(eventTitle("forms::expense"), "Expense");
});

test("the first sentence of a description", () => {
  assert.equal(firstSentence("Reads it. Then more."), "Reads it.");
  assert.equal(
    firstSentence("Reads v1.2 of it, no stop"),
    "Reads v1.2 of it, no stop"
  );
  assert.equal(firstSentence("One\nline.\n\nAnother."), "One line.");
});
