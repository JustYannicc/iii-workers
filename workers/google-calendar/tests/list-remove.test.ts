// Taking a calendar off the account's list: Google may not give it back, so it waits for the person,
// is held to the name they read, and never tries the account's own.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import {
  addListEntry,
  describeRemoveListEntry,
  NeedsPersonApproval,
  NotWhatWasApproved,
  OnOwnersList,
  removeListEntry,
} from "../src/contracts.ts";
import { allowed, denied, lineOf, runs } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { TEAM_ID } from "./there.ts";

type Json = typeof Schema.Json.Type;

const LISTED = {
  accessRole: "writer",
  backgroundColor: "#9fe1e7",
  dataOwner: "bo@example.com",
  defaultReminders: [{ method: "popup", minutes: 10 }],
  foregroundColor: "#000000",
  id: TEAM_ID,
  notificationSettings: {
    notifications: [{ method: "email", type: "eventCreation" }],
  },
  selected: true,
  summary: "Team holidays",
};
const RENAMED = { ...LISTED, hidden: true, summaryOverride: "Time off" };
const input = {
  account: "work",
  calendar_id: TEAM_ID,
  name_now: "Team holidays",
};
const LIST = `/calendar/v3/users/me/calendarList`;

/** Google with this entry in the list of ada@example.com. */
const listing =
  (entry: Readonly<Record<string, Json>>): Route =>
  ({ method, path }) => {
    if (method === "DELETE") {
      return "";
    }
    return path.endsWith("/calendars/primary")
      ? { id: "Ada@example.com", summary: "Ada" }
      : entry;
  };

test("the person reads which calendar goes from which account, that it may be for good, and what can be undone", async () => {
  assert.equal(
    await lineOf(describeRemoveListEntry, input),
    'Take the calendar "Team holidays" (id c_team1) off the account\'s list, maybe FOR GOOD: the account may not find it again unless its owner shares it anew. Hiding it can be undone. As account "work"'
  );
  const long = {
    account: "a".repeat(32),
    calendar_id: "firstname.lastname-hohenstein@example.com",
    name_now: "Family, neighbours and the garden club of the old mill",
  };
  assert.equal(
    await lineOf(describeRemoveListEntry, long),
    `Take the calendar "${long.name_now}" of "${long.calendar_id}" off the list, maybe FOR GOOD: its owner may have to share it anew. As account "${long.account}"`
  );
});

test("a name is never cut: one with no room refuses the call", async () => {
  const crowded = { ...input, name_now: "Road trip ".repeat(25) };
  assert.match(
    await lineOf(describeRemoveListEntry, crowded),
    /^This will be refused: it is too much to show you whole$/u
  );
  const { changes, failure } = await runs(
    removeListEntry,
    crowded,
    listing(LISTED)
  );
  assert.match(String(failure), /could not read all of what it does/u);
  assert.deepEqual(changes, []);
});

test("nothing is taken off without the person's yes", async () => {
  const refused = await denied(removeListEntry, input, listing(LISTED));
  assert.ok(refused.failure instanceof NeedsPersonApproval);
  assert.deepEqual(refused.sent, []);
});

test("once approved it goes, and before is what adds it again as it was", async () => {
  const { changes, result } = await allowed(
    removeListEntry,
    { ...input, name_now: "Time off" },
    listing(RENAMED)
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    changes.map(({ method, path }) => [method, path]),
    [["DELETE", `${LIST}/${encodeURIComponent(TEAM_ID)}`]]
  );
  const { before, calendar_id } = result.success;
  assert.deepEqual(before, {
    color: "#9fe1e7",
    default_reminders: [{ method: "popup", minutes: 10 }],
    email_notifications: ["eventCreation"],
    hidden: true,
    selected: true,
    summary_override: "Time off",
    text_color: "#000000",
  });
  const again = await runs(
    addListEntry,
    { account: "work", calendar_id, ...before },
    () => RENAMED
  );
  assert.deepEqual(
    again.changes.map(({ body }) => body),
    [
      {
        backgroundColor: "#9fe1e7",
        defaultReminders: [{ method: "popup", minutes: 10 }],
        foregroundColor: "#000000",
        hidden: true,
        id: TEAM_ID,
        notificationSettings: {
          notifications: [{ method: "email", type: "eventCreation" }],
        },
        selected: true,
        summaryOverride: "Time off",
      },
    ]
  );
});

test("a calendar the list calls otherwise stays, and the failure repeats neither name", async () => {
  for (const [entry, name_now] of [
    [LISTED, "Team"],
    // The account's own name for it is the one the person knows.
    [RENAMED, "Team holidays"],
    [LISTED, "team holidays"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other: they share the stand-in gate.
    const { changes, failure } = await allowed(
      removeListEntry,
      { ...input, name_now },
      listing(entry)
    );
    assert.ok(failure instanceof NotWhatWasApproved, String(failure));
    assert.equal(failure.reason, "other_name");
    assert.doesNotMatch(
      `${failure.message} ${JSON.stringify(failure)}`,
      /team|time off/iu
    );
    assert.deepEqual(changes, []);
  }
});

test("the account's own calendars stay, and any Google does not say the owner of", async () => {
  const { dataOwner: _owner, ...unsaid } = { ...LISTED, accessRole: "owner" };
  for (const entry of [
    { ...unsaid, id: "ada@example.com", primary: true },
    { ...unsaid, dataOwner: "ada@example.com" },
    unsaid,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const { changes, failure } = await allowed(
      removeListEntry,
      input,
      listing(entry)
    );
    assert.ok(failure instanceof OnOwnersList, String(failure));
    assert.equal(failure.function_id, "google-calendar::calendar-list::update");
    assert.deepEqual(changes, []);
  }
});

test("a calendar of somebody else's goes, also one the account may manage", async () => {
  const { dataOwner: _owner, ...unsaid } = LISTED;
  for (const entry of [
    { ...LISTED, accessRole: "owner" },
    // Somebody's primary calendar has no owner beside its address.
    { ...unsaid, accessRole: "owner", id: "bo@example.com" },
    { ...unsaid, accessRole: "reader" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const { changes, failure } = await allowed(
      removeListEntry,
      input,
      listing(entry)
    );
    assert.equal(failure, undefined);
    assert.equal(changes.length, 1);
  }
});
