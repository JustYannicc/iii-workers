// What a change leaves out goes back to Zoho as it was, where Zoho's pages do not say that it keeps it,
// and the person reads what stays and what may be lost.
import assert from "node:assert/strict";

import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  createLeave,
  decideTimesheet,
  deleteTimeLogs,
  describeUpdateAttendance,
  describeUpdateFor,
  updateAttendance,
  updateTimeLog,
} from "../src/contracts.ts";
import { gated, linesOf, once, untyped } from "./gate.ts";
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
    /in note "Late"; times stay\. Old in note goes, out note may\./u
  );
  assert.match(notes ?? "", /; times stay\. Old notes go\. Payroll/u);
});

/** An address of so many characters. */
const addressOf = (long: number) => `${"g".repeat(long - 12)}@example.com`;
const ACCOUNT = "work-at-the-company";

test("a colleague's entry is changed with its old notes given again, however long their address", async () => {
  const people = [24, 28, 32, 36, 40].map(addressOf);
  const notes = { check_in_note: "Late", check_out_note: "Forgot to check in" };
  const changes = [
    {
      told: "in 08:00, in note .*; out stays\\. Old notes go",
      check_in: "2026-03-05T08:00",
      ...notes,
    },
    { told: "in note .*; times stay\\. Old notes go", ...notes },
    {
      told: "in 08:00, out note .*; out stays\\. Old out note goes, in note may",
      check_in: "2026-03-05T08:00",
      check_out_note: "Forgot to check in",
    },
    {
      told: 'in note ".+…" \\(of 25\\), out note ".+…" \\(of 25\\); out stays\\. Old notes go',
      check_in: "2026-03-05T08:00",
      check_in_note: "Train delay, arrived late",
      check_out_note: "Doctor's appointment at 4",
    },
    {
      told: "in 08:00, out 17:00\\. Old notes may go",
      check_in: "2026-03-05T08:00",
      check_out: "2026-03-05T17:00",
    },
  ];
  assert.equal(ACCOUNT.length, 19);
  for (const { told, ...given } of changes) {
    // oxlint-disable-next-line no-await-in-loop -- one line builder at a time.
    const lines = await linesOf(
      describeUpdateAttendance,
      people.map((employee) => ({
        ...entry,
        ...given,
        account: ACCOUNT,
        employee,
      }))
    );
    for (const [at, line] of lines.entries()) {
      assert.ok(line.length <= 256, `${line.length}: ${line}`);
      // Whose it is, what may be lost and whom it reaches, in the short form too.
      assert.ok(line.includes(`"${people[at] ?? ""}"'s`), line);
      assert.match(
        line,
        /note.* (?:goe?s?|lost|may|be)\. Payroll (?:may read it; managers may be told|and managers may see it)\. As account "work-at-the-company"$/u
      );
    }
    assert.match(lines.at(-1) ?? "", new RegExp(told, "u"));
  }
});

test("hours say that from and to go, and a long line of a time log leaves out no change", async () => {
  const log = {
    approval_now: "pending",
    date_now: "2026-03-05",
    employee: addressOf(28),
    id: MINE,
    job_name_now: "J".repeat(40),
  } as const;
  const [hours, range, moved] = await linesOf(describeUpdateFor, [
    { ...log, hours: 2 },
    { ...log, from: "08:00", to: "10:00" },
    { ...log, job_id: "900000000000000019", job_name: "K".repeat(40) },
  ]);
  assert.match(hours ?? "", /2:00 hours, no from and to/u);
  for (const line of [hours, range]) {
    assert.match(
      line ?? "",
      /\. Any location or comments on it may be lost\./u
    );
  }
  assert.match(range ?? "", /: 08:00 to 10:00\./u);
  assert.match(
    moved ?? "",
    /^Change "g+@example\.com"'s SUBMITTED .*job "K{40}" \(9\d+\)\. Location and comments may go\. As/u
  );
});

test("a note is cut only once the entry's number is gone, and too much of them says how to keep both", async () => {
  const one = {
    ...entry,
    account: "work",
    check_in: "2026-03-05T08:00",
    employee: addressOf(32),
  };
  const note = "N".repeat(40);
  const [whole, crowded] = await linesOf(describeUpdateAttendance, [
    { ...one, check_in_note: note },
    {
      ...one,
      check_in_note: note,
      check_out_note: note,
      employee: addressOf(90),
    },
  ]);
  assert.ok((whole ?? "").includes(`in note "${note}"`), whole);
  assert.doesNotMatch(whole ?? "", /9000000/u);
  assert.match(
    crowded ?? "",
    /^This will be refused: .*say both notes in fewer words, in the one call, since a note left out may be lost$/u
  );
});

test("a misspelt name inside a day of leave or a time log is refused by that name", async () => {
  const { run, sent } = standIn(() => zoho({}), gated);
  const told = async (made: Effect.Effect<unknown, unknown, IIIWorker>) => {
    const result = await run(made);
    assert.ok(result._tag === "Failure");
    return JSON.stringify(result.failure);
  };
  const leave = {
    from: "2026-03-05",
    to: "2026-03-05",
    type_id: "900000000000000021",
    type_name: "Vacation",
  };
  const log = { date: "2026-03-05", id: MINE, job_name: "Vacation" };
  for (const [made, name] of [
    [
      call(untyped(createLeave), {
        ...leave,
        days: [{ count: 0.5, date: "2026-03-05", hlf: "first" }],
      }),
      "hlf",
    ],
    [
      call(untyped(createLeave), {
        ...leave,
        days: [{ cuont: 0.5, date: "2026-03-05" }],
      }),
      "cuont",
    ],
    [
      call(untyped(deleteTimeLogs), {
        time_logs: [{ ...log, hours: 1, houres: 2 }],
      }),
      "houres",
    ],
    [
      call(untyped(decideTimesheet), {
        decision: "approved",
        employee: "grace@example.com",
        from: "2026-03-02",
        id: "900000000000000031",
        name: "Week 10",
        time_logs: [{ ...log, decision: "approved", decison: "rejected" }],
        to: "2026-03-08",
      }),
      "decison",
    ],
  ] as const) {
    assert.match(
      // oxlint-disable-next-line no-await-in-loop -- each beside its name.
      await told(made),
      new RegExp(`it takes no field ${name}, only`, "u")
    );
  }
  assert.equal(sent.length, 0);
});
