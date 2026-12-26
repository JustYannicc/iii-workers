// Whom a call invites, shares with or hands something to, and where a file leads: each address says in
// the line what is odd about it, also among many.
import assert from "node:assert/strict";

import type { FunctionSpec } from "iii-effect/contract";
import { unmarkedAddresses } from "person-approval/testing";
import type { Addresses } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { AS_IT_IS, lineOf } from "./approvals.ts";
import { TEAM_ID, INVITING_NOW } from "./there.ts";

const BO = "bo@example.com";
const DI = "di@example.com";
const guests = (many: number, name = "guest") =>
  Array.from({ length: many }, (_, at) => `${name}${at}@example.com`);
const team = {
  account: "work",
  calendar_id: TEAM_ID,
  calendar_name: "Team",
};
/** Bo's own calendar, which a line names with their address. */
const ofBo = { ...team, calendar_id: BO };
const PLAIN = "an id has plain letters alone, or the contract refuses it";
const event = {
  ...ofBo,
  guests_now: 2,
  id: "e1",
  organizer_now: null,
  public_calendar: false,
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  summary_now: "Plants",
  version: AS_IT_IS,
};
const party = {
  account: "work",
  attendees: [BO],
  calendar_name: "Team",
  end: "2026-12-10T12:00",
  public_calendar: false,
  start: "2026-12-10T11:00",
  summary: "Party",
  time_zone: "America/Chicago",
};
const rule = { ...team, role_now: "reader", rule_id: `user:${BO}` } as const;

const marks = <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Parameters<typeof lineOf<I>>[0],
  calls: readonly NoInfer<I>[],
  more: Pick<Addresses<I, O, E>, "held" | "hosts"> = {}
) => ({
  id: contract.id,
  problems: async () =>
    await unmarkedAddresses<I, O, E>({
      calls,
      contract,
      lineOf: async (input) => await lineOf(describe, input),
      ...more,
    }),
});

test.each([
  marks(
    contracts.shareCalendar,
    contracts.describeShare,
    [
      { ...team, role: "reader", scope_type: "user", scope_value: BO },
      { ...team, role: "owner", scope_type: "group", scope_value: BO },
      {
        ...team,
        role: "writer",
        scope_type: "domain",
        scope_value: "example.com",
      },
    ],
    { held: { calendar_id: PLAIN }, hosts: ["scope_value"] }
  ),
  marks(
    contracts.updateRule,
    contracts.describeUpdateRule,
    [{ ...rule, role: "writer" }],
    { held: { calendar_id: PLAIN, rule_id: PLAIN } }
  ),
  marks(contracts.deleteRule, contracts.describeDeleteRule, [rule], {
    held: { calendar_id: PLAIN, rule_id: PLAIN },
  }),
  marks(
    contracts.transferCalendar,
    contracts.describeTransferCalendar,
    [{ ...team, new_owner: DI, owner_now: BO }],
    { held: { calendar_id: PLAIN } }
  ),
  marks(contracts.createAnyEvent, contracts.describeCreateAny, [
    {
      ...party,
      attachments: [{ file_url: "https://example.com/a", title: "Agenda" }],
      optional_attendees: [DI],
    },
    { ...party, attachments: [{ file_url: "https://example.com/a" }] },
    { ...party, attendees: guests(40) },
    {
      ...party,
      attendees: guests(20),
      optional_attendees: guests(20, "other"),
    },
  ]),
  marks(
    contracts.updateAnyEvent,
    contracts.describeUpdateAny,
    [
      {
        ...event,
        ...INVITING_NOW,
        add_guests: [BO],
        add_optional_guests: [DI],
      },
      { ...event, remove_guests: [BO] },
      { ...event, make_optional: [BO], make_required: [DI] },
      {
        ...event,
        ...INVITING_NOW,
        add_guests: guests(20),
        remove_guests: guests(20, "other"),
      },
    ],
    { held: { calendar_id: PLAIN } }
  ),
])("$id says it of every address", async ({ problems }) => {
  assert.deepEqual(await problems(), []);
});

const among = async (odd: string) =>
  await lineOf(contracts.describeCreateAny, {
    ...party,
    attendees: [...guests(39), odd],
  });

test("a guest with other letters is named among forty", async () => {
  assert.match(
    await among("bo@ex\u0430mple.com"),
    /^40 invited\. 39 at example\.com, 1 elsewhere\. .*ODD: "bo@ex\u0430mple\.com" \(CYRILLIC \u0430\)/u
  );
  assert.match(
    await among("bo@ex\u00E4mple.com"),
    /^40 invited\. .*Note: "bo@ex\u00E4mple\.com" \(with \u00E4\)/u
  );
});

test("a rule for an address in its xn-- form reads in its letters", async () => {
  assert.match(
    await lineOf(contracts.describeDeleteRule, {
      ...team,
      // check-public: allow-next-line example.com with an umlaut, nobody's address
      rule_id: "user:bo@xn--exmple-cua.com",
    }),
    / \(READS AS "ex\u00E4mple\.com", with \u00E4\)/u
  );
});

test("a file at a long address counts as odd where the line says only that there are files", async () => {
  assert.match(
    await lineOf(contracts.describeCreateAny, {
      ...party,
      attachments: [
        { file_url: `https://ex\u0430mple.com/${"a".repeat(240)}` },
      ],
    }),
    /, files \(1 ODD\)/u
  );
});

test("a guest with another letter is named before those taken off with a letter such as \u00FC", async () => {
  assert.match(
    await lineOf(contracts.describeUpdateAny, {
      ...event,
      ...INVITING_NOW,
      add_guests: [...guests(20), "zoe@ex\u0430mple.com"],
      guests_now: 6,
      remove_guests: Array.from(
        { length: 6 },
        (_, at) => `other${at}@ex\u00E4mple.com`
      ),
    }),
    /^6 TAKEN OFF, 21 invited\. .*ODD: "zoe@ex\u0430mple\.com" \(CYRILLIC \u0430\) and 6 more/u
  );
});

test("a calendar that is called by its address says what is odd about it", async () => {
  // check-public: allow-next-line example.com with an umlaut, nobody's address
  const own = "bo@xn--exmple-cua.com";
  assert.match(
    await lineOf(contracts.describeDeleteRule, {
      ...team,
      calendar_id: own,
      calendar_name: own,
      rule_id: `user:${DI}`,
    }),
    /"bo@xn--exmple-cua\.com" \(READS AS "ex\u00E4mple\.com", with \u00E4\)/u
  );
});
