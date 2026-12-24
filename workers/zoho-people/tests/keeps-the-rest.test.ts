// What a change leaves out goes back to Zoho as it was, where Zoho's pages do not say that it keeps it,
// and the person reads what stays and what may be lost.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  describeUpdateAttendance,
  updateAttendance,
  updateTimeLog,
} from "../src/contracts.ts";
import { gated, linesOf, once } from "./gate.ts";
import {
  BY_HAND,
  DETAILS,
  formOf,
  standIn,
  timeLogDetails,
  zoho,
} from "./stand-in.ts";

const MINE = "900000000000000018";
const DONE = zoho({
  response: { result: [{ timeLogId: MINE }], status: 0 },
});

/** What a change of the person's own time log sends, the log being as `more` says. */
const sentFor = async (
  more: Parameters<typeof timeLogDetails>[2],
  change: Partial<typeof updateTimeLog.input.Type>
) => {
  const { run, sent } = standIn((request) =>
    request.path === DETAILS
      ? timeLogDetails(request, "ada@example.com", more)
      : DONE
  );
  const result = await run(call(updateTimeLog, { ...change, id: MINE }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const {
    dateFormat: _format,
    timeLogId: _id,
    user: _user,
    ...query
  } = sent.at(-1)?.query ?? {};
  return query;
};

const WHOLE = {
  ...BY_HAND,
  billingStatus: "non-billable",
  description: "Audit",
  hours: "02:05",
  taskName: "Review",
};

test("a changed description keeps whether the time is billable, its length and its work item", async () => {
  assert.deepEqual(await sentFor(WHOLE, { description: "Audit, part 2" }), {
    billingStatus: "non-billable",
    description: "Audit, part 2",
    hours: "2:05",
    workItem: "Review",
  });
});

test("a changed length or billing keeps the words", async () => {
  assert.deepEqual(await sentFor(WHOLE, { hours: 3 }), {
    billingStatus: "non-billable",
    description: "Audit",
    hours: "3:00",
    workItem: "Review",
  });
  assert.deepEqual(await sentFor(WHOLE, { billable: true }), {
    billingStatus: "billable",
    description: "Audit",
    hours: "2:05",
    workItem: "Review",
  });
});

test("a range of the day stays a range, and hours take its place only where the call gives them", async () => {
  const range = { ...WHOLE, fromTime: 600, toTime: 1080, type: "1" };
  const rest = {
    billingStatus: "non-billable",
    description: "Audit",
    workItem: "Else",
  };
  assert.deepEqual(await sentFor(range, { work_item: "Else" }), {
    ...rest,
    fromTime: "10:00",
    toTime: "18:00",
  });
  assert.deepEqual(await sentFor(range, { hours: 1, work_item: "Else" }), {
    ...rest,
    hours: "1:00",
  });
});

test("the length of a time log a timer made is not sent, since it would replace the stretches", async () => {
  assert.deepEqual(
    await sentFor({ description: "Audit" }, { work_item: "Review" }),
    { billingStatus: "billable", description: "Audit", workItem: "Review" }
  );
});

test("a time log without words is changed without any", async () => {
  // Zoho's own sample leaves an empty description and work item out.
  assert.deepEqual(await sentFor(BY_HAND, { billable: false }), {
    billingStatus: "non-billable",
    hours: "1:30",
  });
});

const ENTRY = "900000000000000017";
const entry = {
  date: "2026-03-05",
  id: ENTRY,
  check_in_now: "2026-03-05T08:15",
  check_out_now: "2026-03-05T17:15",
};

const change = async (more: Partial<typeof updateAttendance.input.Type>) => {
  const { run, sent } = standIn(
    (request) =>
      request.method === "GET"
        ? zoho({
            data: {
              employee: { mail_id: "ada@example.com" },
              entry_id: ENTRY,
              origin_day: "05-Mar-2026",
              punch_in: { punch: "05-Mar-2026 08:15" },
              punch_out: { punch: "05-Mar-2026 17:15" },
            },
            status: "success",
          })
        : zoho({ status: "success" }),
    gated
  );
  const result = await run(once(updateAttendance, { ...entry, ...more }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return formOf(sent.at(-1));
};

test("an attendance entry keeps the time the call leaves out, both when only a note changes", async () => {
  assert.deepEqual(await change({ check_in: "2026-03-05T08:00" }), {
    date: "05-Mar-2026",
    punch_in: "05-Mar-2026 08:00:00",
    punch_out: "05-Mar-2026 17:15:00",
  });
  assert.deepEqual(await change({ check_out_note: "Forgot" }), {
    date: "05-Mar-2026",
    punch_in: "05-Mar-2026 08:15:00",
    punch_out: "05-Mar-2026 17:15:00",
    punch_out_note: "Forgot",
  });
});

test("the person reads which time stays, and that old notes may be lost", async () => {
  const [one, both, note, notes] = await linesOf(describeUpdateAttendance, [
    { ...entry, check_in: "2026-03-05T08:00" },
    {
      ...entry,
      check_in: "2026-03-05T08:00",
      check_out: "2026-03-05T17:00",
    },
    { ...entry, check_in_note: "Late" },
    { ...entry, check_in_note: "Late", check_out_note: "Early" },
  ]);
  assert.match(one ?? "", /T08:00; out stays\. Any old note may be lost\./u);
  assert.match(both ?? "", /T17:00\. Any old note may be lost\./u);
  assert.match(
    note ?? "",
    /in note "Late"; in and out stay\. Any old note may be lost\./u
  );
  assert.match(notes ?? "", /; in and out stay\. Old notes will go\./u);
});
