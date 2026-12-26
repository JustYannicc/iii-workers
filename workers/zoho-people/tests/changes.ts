// Every function that asks the person first, one row each: what the person reads, every request in
// order, and a change of each field it takes. asks.test.ts and fields.test.ts go through it.
import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { toldOtherwise, unmarkedAddresses } from "person-approval/testing";

import * as contracts from "../src/contracts.ts";
import {
  allowed,
  denied,
  lineOf,
  linesOf,
  linesOfAny,
  unasked,
} from "./gate.ts";
import type { Describe, Has } from "./gate.ts";
import { formOf, zoho } from "./stand-in.ts";
import {
  FORM,
  ID,
  JOB,
  LOG,
  OTHER_LOG,
  OWN_LOG,
  PROJECT,
  TYPE,
  world,
} from "./there.ts";
import type { World } from "./there.ts";

type Ran = Awaited<ReturnType<typeof denied>>;
const asJson = Schema.decodeUnknownSync(Schema.Json);

export interface Change {
  /** Addresses of its calls whose line does not say it when they have another letter. */
  readonly unmarked: () => Promise<readonly string[]>;
  /** Where what is said of a call is not what its function does with it. */
  readonly toldOtherwise: () => Promise<readonly string[]>;
  readonly id: string;
  readonly approved: () => Promise<Ran>;
  readonly denied: () => Promise<Ran>;
  readonly unasked: () => Promise<Ran>;
  /** Approved, while Zoho has something else than the person read: why nothing was changed. */
  readonly elsewhere: readonly (() => Promise<Ran>)[];
  readonly expected: {
    readonly answer: unknown;
    readonly line: string;
    /** The requests after the reads that say who the person is, each as wentTo writes it. */
    readonly paths: readonly string[];
    /** What the change itself sent, in its query or its form. */
    readonly sent: Readonly<Record<string, string>>;
  };
  /** What the one change sent. */
  readonly sentBy: (ran: Ran) => Readonly<Record<string, string>>;
  readonly line: () => Promise<string>;
  /** The line of the plain call, then of each sample; `text` in place of every free text. */
  readonly samples: (
    text?: string
  ) => Promise<readonly (readonly [sample: string, line: string])[]>;
  /** The fields some sample gives. */
  readonly sampled: readonly string[];
  /** The lines of other inputs than these calls, made of each; one its contract refuses has none. */
  readonly linesWith: (
    others: (
      input: typeof Schema.Json.Type
    ) => readonly (typeof Schema.Json.Type)[]
  ) => Promise<readonly string[]>;
}

const SUCCESS = zoho({
  data: { compensatory_id: ID, id: ID, success_count: 1 },
  response: { result: [{ timeLogId: LOG }], status: 0 },
  status: "success",
});
/** The texts a line may cut. */
const FREE = [
  "check_in_note",
  "check_out_note",
  "comment",
  "description",
  "note",
  "reason",
  "work_item",
];

const change = <I extends object, O, E>(row: {
  readonly contract: FunctionSpec<I, O, E>;
  readonly describe: Describe<I>;
  readonly input: NoInfer<I>;
  readonly expected: Change["expected"];
  /** Each a way Zoho may have it otherwise. */
  readonly otherwise?: readonly Partial<World>[];
  readonly answers?: ReturnType<typeof zoho>;
  /** The call the samples change, where `input` gives too much to add to. */
  readonly plain?: NoInfer<I>;
  readonly fields: {
    readonly [K in keyof I]-?: readonly Partial<I>[];
  };
}): Change => {
  const { answers = SUCCESS, contract, describe, expected, input } = row;
  const has =
    (there: Has): Has =>
    (sent) =>
      sent.method === "GET" ? there(sent) : answers;
  const start = row.plain ?? input;
  const samples = Object.values<readonly Partial<I>[]>(row.fields).flat();
  return {
    approved: async () => await allowed(contract, input, has(world())),
    denied: async () => await denied(contract, input, has(world())),
    elsewhere: (row.otherwise ?? []).map(
      (one) => async () => await allowed(contract, input, has(world(one)))
    ),
    expected,
    id: contract.id,
    unmarked: async () =>
      await unmarkedAddresses({
        calls: [input, ...samples.map((sample) => ({ ...start, ...sample }))],
        contract,
        lineOf: async (call) => await lineOf(describe, call),
      }),
    toldOtherwise: async () =>
      await toldOtherwise({ calls: [input], contract, describe }),
    line: async () => await lineOf(describe, input),
    linesWith: async (others) =>
      await linesOfAny(
        describe,
        [input, ...samples.map((sample) => ({ ...start, ...sample }))].flatMap(
          (one) => others(asJson(one))
        )
      ),
    sampled: Object.keys(row.fields),
    samples: async (text) => {
      const inputs = [{}, ...samples].map((sample) => {
        const call = { ...start, ...sample };
        return text === undefined
          ? call
          : {
              ...call,
              ...Object.fromEntries(
                FREE.flatMap((name) =>
                  Object.hasOwn(call, name) ? [[name, text]] : []
                )
              ),
            };
      });
      const lines = await linesOf(describe, inputs);
      return lines.map(
        (line, at) =>
          [
            at === 0 ? "the plain call" : JSON.stringify(samples[at - 1]),
            line,
          ] as const
      );
    },
    sentBy: ({ changes: [one] }) => ({ ...one?.query, ...formOf(one) }),
    unasked: async () => await unasked(contract, input, has(world())),
  };
};

const account = [{ account: "home" }];
const reason = [{ reason: "Family" }];
const type = { type_id: TYPE, type_name: "Vacation" };
const types = {
  type_id: [{ type_id: "44" }],
  type_name: [{ type_name: "Sick" }],
};
const range = { from: "2026-03-05", to: "2026-03-06" };
const ranges = { from: [{ from: "2026-03-04" }], to: [{ to: "2026-03-07" }] };
const byId = { account: "work", id: ID };
const byIds = {
  account,
  employee_name: [{ employee_name: "Grace Hopper" }],
  id: [{ id: "55" }],
};
const OTHER_DAY = { day: "04" };
const OTHER_NAME = { name: "Sick" };
const OTHER_TIME = { minutes: 570 };
const THEIRS = { mine: false };
const OK = { ok: true };
const MY_RECORD =
  "GET /people/api/forms/employee/getRecords?searchColumn=EMPLOYEEMAILALIAS&searchValue=ada%40example.com";

const ownLog = {
  date: "2026-03-05",
  hours: 1.5,
  id: OWN_LOG,
  job_name: "Vacation",
};

/** A time log of the timesheet, as the worker hands it back. */
const LOGGED = {
  approval: "pending",
  billable: true,
  employee: "grace@example.com",
  hours: 1.5,
  job: { id: JOB, name: "Vacation" },
  running: false,
};

export const changes: readonly Change[] = [
  change({
    contract: contracts.checkIn,
    describe: contracts.describeCheckIn,
    expected: {
      answer: OK,
      line: `Check you in now in Zoho People, on your employer's attendance record, with the note "Late train". If only its web page lets you, the note is left out and a location may be recorded. If it is late or early, managers may be told. As account "work"`,
      paths: ["POST /api/v3/attendance/entries/in"],
      sent: { description: "Late train" },
    },
    fields: { account, note: [{ note: "Early" }] },
    input: { account: "work", note: "Late train" },
  }),
  change({
    contract: contracts.checkOut,
    describe: contracts.describeCheckOut,
    expected: {
      answer: OK,
      line: "Check you out now in Zoho People, on your employer's attendance record. If only its web page lets you, a location may be recorded. If it is late or early, managers may be told. As default account",
      paths: ["POST /api/v3/attendance/entries/out"],
      sent: {},
    },
    fields: { account, note: [{ note: "Early" }] },
    input: {},
  }),
  change({
    contract: contracts.addAttendance,
    describe: contracts.describeAddAttendance,
    expected: {
      answer: { added: 1, skipped: [] },
      line: 'Add attendance for "grace@example.com" in Zoho People: in 2026-03-05T08:15, out 2026-03-05T12:00, time zone "Europe/Paris". Payroll may read it; managers may be told. As account "work"',
      paths: ["POST /api/v3/attendance/entries"],
      sent: {
        datetime_format: "yyyy-MM-dd HH:mm:ss",
        entries_timezone: "Europe/Paris",
        punch_details:
          '[{"employee_mail_id":"grace@example.com","punch_in":"2026-03-05 08:15:00","punch_out":"2026-03-05 12:00:00"}]',
      },
    },
    fields: {
      account,
      check_in: [{ check_in: "2026-03-05T08:16" }],
      check_out: [{ check_out: "2026-03-05T13:00" }],
      employee: [{ employee: "grace@example.com", time_zone: "Europe/Paris" }],
      time_zone: [{ time_zone: "Europe/Rome" }],
    },
    input: {
      account: "work",
      check_in: "2026-03-05T08:15",
      check_out: "2026-03-05T12:00",
      employee: "grace@example.com",
      time_zone: "Europe/Paris",
    },
    plain: { check_in: "2026-03-05T08:15" },
  }),
  change({
    contract: contracts.updateAttendance,
    describe: contracts.describeUpdateAttendance,
    expected: {
      answer: { before: { check_in: "2026-03-05T05:15" }, ok: true },
      line: `Change your Zoho attendance of 2026-03-05 (${ID}), now 05:15 to none: out 17:00, out note "Forgot"; in stays. Old out note goes, in note may. Payroll and managers may see it. As account "work"`,
      paths: [
        `GET /api/v3/attendance/entries/${ID}?date=05-Mar-2026`,
        `PUT /api/v3/attendance/entries/${ID}`,
      ],
      sent: {
        date: "05-Mar-2026",
        punch_in: "05-Mar-2026 05:15:00",
        punch_out: "05-Mar-2026 17:00:00",
        punch_out_note: "Forgot",
      },
    },
    fields: {
      account,
      check_in: [{ check_in: "2026-03-05T06:00" }],
      check_in_note: [{ check_in_note: "Else" }],
      check_in_now: [{ check_in_now: "2026-03-05T05:16" }],
      check_out: [{ check_out: "2026-03-05T18:00" }],
      check_out_note: [{ check_out_note: "Else" }],
      check_out_now: [{ check_out_now: "2026-03-05T16:00" }],
      date: [{ date: "2026-03-04" }],
      employee: [{ employee: "grace@example.com" }],
      id: byIds.id,
    },
    input: {
      ...byId,
      check_in_now: "2026-03-05T05:15",
      check_out: "2026-03-05T17:00",
      check_out_note: "Forgot",
      date: "2026-03-05",
    },
    otherwise: [OTHER_DAY, THEIRS],
  }),
  change({
    contract: contracts.deleteAttendance,
    describe: contracts.describeDeleteAttendance,
    expected: {
      answer: { before: { check_in: "2026-03-05T05:15" }, ok: true },
      line: `Delete FOR GOOD your attendance entry of 2026-03-05 in Zoho People (${ID}): in 2026-03-05T05:15, out none, and its notes. Payroll may read it; managers may be told. As account "work"`,
      paths: [
        `GET /api/v3/attendance/entries/${ID}?date=05-Mar-2026`,
        `DELETE /api/v3/attendance/entries/${ID}?date=05-Mar-2026`,
      ],
      sent: { date: "05-Mar-2026" },
    },
    fields: {
      account,
      check_in_now: [{ check_in_now: "2026-03-05T05:16" }],
      check_out_now: [{ check_out_now: "2026-03-05T16:00" }],
      date: [{ date: "2026-03-04" }],
      employee: [{ employee: "grace@example.com" }],
      id: byIds.id,
    },
    input: {
      ...byId,
      check_in_now: "2026-03-05T05:15",
      date: "2026-03-05",
    },
    otherwise: [OTHER_DAY, THEIRS],
  }),
  change({
    contract: contracts.deleteTimeLogs,
    describe: contracts.describeDeleteTimeLogs,
    expected: {
      answer: {
        before: [OWN_LOG, OTHER_LOG].map((id) => ({
          approval: "notsubmitted",
          billable: true,
          date: "2026-03-05",
          employee: "ada@example.com",
          hours: 1.5,
          id,
          job: { id: JOB, name: "Vacation" },
          running: false,
        })),
        deleted: 2,
      },
      line: `Delete FOR GOOD from your time in Zoho People, with all it says: 2026-03-05 1:30 hours "Vacation" (${OWN_LOG}), 2026-03-05 1:30 hours "Vacation" (${OTHER_LOG}). As account "work"`,
      paths: [
        `GET /people/api/timetracker/gettimelogdetails?timelogId=${OWN_LOG}`,
        `GET /people/api/timetracker/gettimelogdetails?timelogId=${OTHER_LOG}`,
        `POST /people/api/timetracker/deletetimelog?timeLogId=${OWN_LOG}%2C${OTHER_LOG}`,
      ],
      sent: { timeLogId: `${OWN_LOG},${OTHER_LOG}` },
    },
    fields: {
      account,
      time_logs: [
        { time_logs: [ownLog] },
        { time_logs: [{ ...ownLog, date: "2026-03-04" }] },
        { time_logs: [{ ...ownLog, hours: 2 }] },
        { time_logs: [{ ...ownLog, id: "55" }] },
        { time_logs: [{ ...ownLog, job_name: "Else" }] },
      ],
    },
    input: {
      account: "work",
      time_logs: [ownLog, { ...ownLog, id: OTHER_LOG }],
    },
    otherwise: [OTHER_DAY, OTHER_NAME],
  }),
  change({
    contract: contracts.regularize,
    describe: contracts.describeRegularize,
    expected: {
      answer: OK,
      line: `Ask in Zoho People to correct your attendance of 2026-03-04 to 08:15-17:30, reason "Forgot to Check-Out", saying "Left at half past five". It goes to the approver, if any. It adds to or replaces that day's entries. As account "work"`,
      paths: [
        "POST /people/api/attendance/addRegularization?data=%7B%2204-Mar-2026%22%3A%7B%22ftime%22%3A495%2C%22ttime%22%3A1050%2C%22reasonanddesc%22%3A%7B%22desc%22%3A%22Left+at+half+past+five%22%2C%22reason%22%3A%22Forgot+to+Check-Out%22%7D%7D%7D&endDate=04-Mar-2026&startDate=04-Mar-2026&type=addData",
      ],
      sent: {
        data: '{"04-Mar-2026":{"ftime":495,"ttime":1050,"reasonanddesc":{"desc":"Left at half past five","reason":"Forgot to Check-Out"}}}',
        endDate: "04-Mar-2026",
        startDate: "04-Mar-2026",
        type: "addData",
      },
    },
    fields: {
      account,
      check_in: [{ check_in: "08:00" }],
      check_out: [{ check_out: "18:00" }],
      date: [{ date: "2026-03-05" }],
      description: [{ description: "Else" }],
      reason,
    },
    input: {
      account: "work",
      check_in: "08:15",
      check_out: "17:30",
      date: "2026-03-04",
      description: "Left at half past five",
      reason: "Forgot to Check-Out",
    },
  }),
  change({
    contract: contracts.createLeave,
    describe: contracts.describeCreateLeave,
    expected: {
      answer: { id: ID },
      line: `Apply in Zoho People for leave for you: "Vacation" (${TYPE}), 2026-03-05 to 2026-03-06, 2026-03-06 first half, reason "Family". It goes to the approver, if any, may go unpaid, and colleagues can see the leave. As account "work"`,
      paths: [
        MY_RECORD,
        `GET /people/api/v2/leavetracker/reports/user?employee=900000000000000001`,
        "POST /api/v3/leave-tracker/leaves",
      ],
      sent: {
        days: '{"06-Mar-2026":{"leave_count":0.5,"session":1}}',
        employee_email_id: "ada@example.com",
        from_date: "05-Mar-2026",
        leave_type_id: TYPE,
        reason: "Family",
        to_date: "06-Mar-2026",
        unit: "Days",
      },
    },
    fields: {
      account,
      days: [
        { days: [{ date: "2026-03-05", half: "first" }] },
        { days: [{ date: "2026-03-05", half: "second" }] },
        { days: [{ count: 0.25, date: "2026-03-05" }] },
        { days: [{ date: "2026-03-05", start: "09:00" }] },
        { days: [{ date: "2026-03-05", end: "11:00" }] },
        { days: [{ date: "2026-03-06", half: "first" }] },
      ],
      employee: [{ employee: "grace@example.com" }],
      ...ranges,
      reason: [{ reason: "Moving" }],
      ...types,
      unit: [{ unit: "hours" }],
    },
    input: {
      account: "work",
      days: [{ date: "2026-03-06", half: "first" }],
      ...range,
      reason: "Family",
      ...type,
    },
    otherwise: [OTHER_NAME],
    plain: { ...range, ...type },
  }),
  change({
    contract: contracts.cancelLeave,
    describe: contracts.describeCancelLeave,
    expected: {
      answer: { id: ID },
      line: `Cancel your leave in Zoho People: "Vacation" (${ID}), 2026-03-05 to 2026-03-06, reason "Plans changed". If it was approved, the approver may have to agree first. As account "work"`,
      paths: [
        `GET /api/v3/leave-tracker/leaves/${ID}`,
        MY_RECORD,
        `PATCH /api/v3/leave-tracker/leaves/${ID}`,
      ],
      sent: { reason: "Plans changed" },
    },
    fields: { ...byIds, ...ranges, reason, type_name: types.type_name },
    input: {
      ...byId,
      ...range,
      reason: "Plans changed",
      type_name: "Vacation",
    },
    otherwise: [OTHER_DAY, OTHER_NAME, THEIRS],
  }),
  change({
    contract: contracts.createRemoteWork,
    describe: contracts.describeCreateRemoteWork,
    expected: {
      answer: OK,
      line: 'Ask in Zoho People to work from home, 2026-03-05 to 2026-03-06, reason "Personal", saying "A delivery comes". The approver gets it, or it may count at once where none is set. As account "work"',
      paths: ["POST /api/attendance/wfh/request"],
      sent: {
        description: "A delivery comes",
        eDate: "06-Mar-2026",
        sDate: "05-Mar-2026",
        wfhReason: "Personal",
      },
    },
    fields: {
      account,
      description: [{ description: "Else" }],
      ...ranges,
      reason,
    },
    input: {
      account: "work",
      description: "A delivery comes",
      ...range,
      reason: "Personal",
    },
  }),
  change({
    contract: contracts.cancelRemoteWork,
    describe: contracts.describeCancelRemoteWork,
    expected: {
      answer: OK,
      line: `Cancel your work-from-home request in Zoho People, 2026-03-05 to 2026-03-06 (${ID}), reason "In the office". If it was approved, the approver may have to agree first. As account "work"`,
      paths: [
        `GET /api/attendance/wfh/request?recordId=${ID}`,
        MY_RECORD,
        "PATCH /api/attendance/wfh/request",
      ],
      sent: { reason: "In the office", recordId: ID },
    },
    fields: { ...byIds, ...ranges, reason },
    input: { ...byId, ...range, reason: "In the office" },
    otherwise: [OTHER_DAY, THEIRS],
  }),
  change({
    contract: contracts.createOnDuty,
    describe: contracts.describeCreateOnDuty,
    expected: {
      answer: OK,
      line: `Ask in Zoho People to be on duty away from the office: "Vacation" (${TYPE}), 2026-03-05 to 2026-03-06, second half days. The approver gets it, or it may count at once where none is set. As account "work"`,
      paths: [
        "GET /people/api/attendance/getAllODTypes",
        `POST /people/api/attendance/addOnDuty?dataObj=%7B%2205-Mar-2026%22%3A%7B%22dayTaken%22%3A1%2C%22session%22%3A2%7D%2C%2206-Mar-2026%22%3A%7B%22dayTaken%22%3A1%2C%22session%22%3A2%7D%7D&endDate=06-Mar-2026&odType=${TYPE}&startDate=05-Mar-2026&type=addData&unit=0`,
      ],
      sent: {
        dataObj:
          '{"05-Mar-2026":{"dayTaken":1,"session":2},"06-Mar-2026":{"dayTaken":1,"session":2}}',
        endDate: "06-Mar-2026",
        odType: TYPE,
        startDate: "05-Mar-2026",
        type: "addData",
        unit: "0",
      },
    },
    fields: {
      account,
      end: [{ end: "11:00", start: "09:00" }],
      ...ranges,
      half: [{ half: "first", part: "half" }],
      part: [{ part: "half" }, { part: "quarter" }],
      start: [{ end: "11:00", start: "10:00" }],
      ...types,
    },
    input: { account: "work", ...range, half: "second", part: "half", ...type },
    otherwise: [OTHER_NAME],
    plain: { ...range, ...type },
  }),
  change({
    contract: contracts.cancelOnDuty,
    describe: contracts.describeCancelOnDuty,
    expected: {
      answer: OK,
      line: `Cancel your on-duty request in Zoho People: "Vacation", 2026-03-05 to 2026-03-06 (${ID}, form ${FORM}). If it was approved, the approver may have to agree first. As account "work"`,
      paths: [
        `GET /people/api/attendance/getODDetails?formId=${FORM}&recordId=${ID}`,
        MY_RECORD,
        `POST /people/api/attendance/cancelOD?ODId=${ID}&formId=${FORM}`,
      ],
      sent: { ODId: ID, formId: FORM },
    },
    fields: {
      ...byIds,
      form_id: [{ form_id: "66" }],
      ...ranges,
      type_name: types.type_name,
    },
    input: { ...byId, form_id: FORM, ...range, type_name: "Vacation" },
    otherwise: [OTHER_DAY, OTHER_NAME, THEIRS],
  }),
  change({
    contract: contracts.createPermission,
    describe: contracts.describeCreatePermission,
    expected: {
      answer: OK,
      line: `Ask in Zoho People for an hourly permission: "Vacation" (${TYPE}), 2026-03-05 09:00-11:00, reason "Dentist". The approver gets it, or it may count at once where none is set. As account "work"`,
      paths: [
        "GET /people/api/attendance/getApplicablePermForUser",
        MY_RECORD,
        `POST /people/api/attendance/applyPermission?input=%7B%22date%22%3A%2205-Mar-2026%22%2C%22erecno%22%3A%22900000000000000001%22%2C%22fromTime%22%3A540%2C%22permissionId%22%3A%22${TYPE}%22%2C%22reason%22%3A%22Dentist%22%2C%22toTime%22%3A660%7D`,
      ],
      sent: {
        input: `{"date":"05-Mar-2026","erecno":"900000000000000001","fromTime":540,"permissionId":"${TYPE}","reason":"Dentist","toTime":660}`,
      },
    },
    fields: {
      account,
      date: [{ date: "2026-03-04" }],
      from: [{ from: "09:30" }],
      reason,
      to: [{ to: "11:30" }],
      ...types,
    },
    input: {
      account: "work",
      date: "2026-03-05",
      from: "09:00",
      reason: "Dentist",
      to: "11:00",
      ...type,
    },
    otherwise: [OTHER_NAME],
  }),
  change({
    contract: contracts.cancelPermission,
    describe: contracts.describeCancelPermission,
    expected: {
      answer: OK,
      line: `Cancel your hourly permission in Zoho People: "Vacation", 2026-03-05 09:00-11:00 (${ID}, form ${FORM}). If it was approved, the approver may have to agree first. As account "work"`,
      paths: [
        `GET /people/api/attendance/getPermissionDetails?formId=${FORM}&recordId=${ID}`,
        MY_RECORD,
        `POST /people/api/attendance/cancelPermission?formId=${FORM}&recordId=${ID}`,
      ],
      sent: { formId: FORM, recordId: ID },
    },
    fields: {
      ...byIds,
      date: [{ date: "2026-03-04" }],
      form_id: [{ form_id: "66" }],
      from: [{ from: "09:30" }],
      to: [{ to: "11:30" }],
      type_name: types.type_name,
    },
    input: {
      ...byId,
      date: "2026-03-05",
      form_id: FORM,
      from: "09:00",
      to: "11:00",
      type_name: "Vacation",
    },
    otherwise: [OTHER_DAY, OTHER_NAME, OTHER_TIME, THEIRS],
  }),
  change({
    contract: contracts.createCompOff,
    describe: contracts.describeCreateCompOff,
    expected: {
      answer: { id: ID },
      line: 'Ask in Zoho People for compensatory off: 4:00 hours worked on 2026-03-01 from 09:00 until 13:00, to expire 2026-06-30, reason "Release". The approver gets it, or it may count at once where none is set. As account "work"',
      paths: [MY_RECORD, "POST /api/v3/leave-tracker/compensatory"],
      sent: {
        duration: "04:00",
        employee_zoho_id: "900000000000000001",
        expiry_date: "30-Jun-2026",
        reason: "Release",
        unit: "Hours",
        worked_date: "01-Mar-2026",
        worked_time_from: "09:00",
        worked_time_to: "13:00",
      },
    },
    fields: {
      account,
      expires: [{ expires: "2026-06-30" }],
      hours: [{ hours: 4 }],
      part: [{ part: "half" }, { part: "quarter" }],
      reason,
      worked: [{ worked: "2026-03-02" }],
      worked_from: [{ worked_from: "09:00" }],
      worked_to: [{ worked_to: "13:00" }],
    },
    input: {
      account: "work",
      expires: "2026-06-30",
      hours: 4,
      reason: "Release",
      worked: "2026-03-01",
      worked_from: "09:00",
      worked_to: "13:00",
    },
    plain: { worked: "2026-03-01" },
  }),
  change({
    contract: contracts.cancelCompOff,
    describe: contracts.describeCancelCompOff,
    expected: {
      answer: OK,
      line: `Cancel your compensatory-off request in Zoho People for 2026-03-05 worked (${ID}). If it was approved, the approver may have to agree first. As account "work"`,
      paths: [
        `GET /api/v3/leave-tracker/compensatory/${ID}`,
        MY_RECORD,
        `PATCH /api/v3/leave-tracker/compensatory/${ID}`,
      ],
      sent: {},
    },
    fields: { ...byIds, worked: [{ worked: "2026-03-04" }] },
    input: { ...byId, worked: "2026-03-05" },
    otherwise: [OTHER_DAY, THEIRS],
  }),
  change({
    contract: contracts.createGrant,
    describe: contracts.describeCreateGrant,
    expected: {
      answer: { id: ID },
      line: `Ask in Zoho People for extra leave: 2 (days or hours, as its type counts) of "Vacation" (${TYPE}) from 2026-03-05, reason "Moving". The approver gets it, or it may count at once where none is set. As account "work"`,
      paths: [
        MY_RECORD,
        "GET /people/api/v2/leavetracker/reports/user?employee=900000000000000001",
        "POST /api/v3/leave-tracker/grant",
      ],
      sent: {
        effective_from_date: "05-Mar-2026",
        employee_zoho_id: "900000000000000001",
        grant_count: "2",
        leave_type_id: TYPE,
        reason: "Moving",
      },
    },
    fields: {
      account,
      count: [{ count: 3 }],
      effective: [{ effective: "2026-03-04" }],
      reason,
      ...types,
    },
    input: {
      account: "work",
      count: 2,
      effective: "2026-03-05",
      reason: "Moving",
      ...type,
    },
    otherwise: [OTHER_NAME],
  }),
  change({
    contract: contracts.cancelGrant,
    describe: contracts.describeCancelGrant,
    expected: {
      answer: OK,
      line: `Cancel your request for extra leave in Zoho People: 2 of "Vacation" (${ID}) from 2026-03-05. If it was approved, the approver may have to agree first. As account "work"`,
      paths: [
        `GET /api/v3/leave-tracker/grant/${ID}`,
        MY_RECORD,
        `PATCH /api/v3/leave-tracker/grant/${ID}`,
      ],
      sent: {},
    },
    fields: {
      ...byIds,
      count: [{ count: 3 }],
      effective: [{ effective: "2026-03-04" }],
      type_name: types.type_name,
    },
    input: {
      ...byId,
      count: 2,
      effective: "2026-03-05",
      type_name: "Vacation",
    },
    otherwise: [OTHER_DAY, OTHER_NAME, THEIRS],
  }),
  change({
    contract: contracts.createTimeLogFor,
    describe: contracts.describeCreateFor,
    expected: {
      answer: { id: LOG },
      line: `Log 2:30 hours on 2026-03-05 for "grace@example.com" in Zoho People, job "Vacation" (${JOB}), not billable, item "Review", described "Release". As account "work"`,
      paths: [
        `GET /api/v3/time-tracker/jobs/${JOB}`,
        `POST /people/api/timetracker/addtimelog?billingStatus=non-billable&dateFormat=yyyy-MM-dd&description=Release&hours=2%3A30&jobId=${JOB}&user=grace%40example.com&workDate=2026-03-05&workItem=Review`,
      ],
      sent: {
        billingStatus: "non-billable",
        dateFormat: "yyyy-MM-dd",
        description: "Release",
        hours: "2:30",
        jobId: JOB,
        user: "grace@example.com",
        workDate: "2026-03-05",
        workItem: "Review",
      },
    },
    fields: {
      account,
      billable: [{ billable: true }, { billable: false }],
      date: [{ date: "2026-03-04" }],
      description: [{ description: "Else" }],
      employee: [{ employee: "linus@example.com" }],
      from: [{ from: "08:30" }],
      hours: [],
      job_id: [{ job_id: "22" }],
      job_name: [{ job_name: "Else" }],
      to: [{ to: "10:30" }],
      work_item: [{ work_item: "Else" }],
    },
    input: {
      account: "work",
      billable: false,
      date: "2026-03-05",
      description: "Release",
      employee: "grace@example.com",
      hours: 2.5,
      job_id: JOB,
      job_name: "Vacation",
      work_item: "Review",
    },
    otherwise: [OTHER_NAME],
    plain: {
      date: "2026-03-05",
      employee: "grace@example.com",
      from: "08:00",
      job_id: JOB,
      job_name: "Vacation",
      to: "10:00",
    },
  }),
  change({
    contract: contracts.updateTimeLogFor,
    describe: contracts.describeUpdateFor,
    expected: {
      answer: {
        before: {
          approval: "notsubmitted",
          billable: true,
          date: "2026-03-05",
          employee: "grace@example.com",
          hours: 1.5,
          id: LOG,
          job: { id: JOB, name: "Vacation" },
          running: false,
        },
        id: LOG,
      },
      line: `Change "grace@example.com"'s time log of 2026-03-05 on "Vacation" in Zoho People (${LOG}): 2:00 hours, no from and to, not billable, described "Audit". Any location or comments on it may be lost. As account "work"`,
      paths: [
        `GET /people/api/timetracker/gettimelogdetails?timelogId=${LOG}`,
        `POST /people/api/timetracker/edittimelog?billingStatus=non-billable&dateFormat=yyyy-MM-dd&description=Audit&hours=2%3A00&timeLogId=${LOG}&user=grace%40example.com`,
      ],
      sent: {
        billingStatus: "non-billable",
        dateFormat: "yyyy-MM-dd",
        description: "Audit",
        hours: "2:00",
        timeLogId: LOG,
        user: "grace@example.com",
      },
    },
    fields: {
      account,
      approval_now: [{ approval_now: "approved" }, { approval_now: "pending" }],
      billable: [{ billable: true }],
      date: [{ date: "2026-03-04" }],
      date_now: [{ date_now: "2026-03-04" }],
      description: [{ description: "Else" }],
      employee: [{ employee: "linus@example.com" }],
      from: [{ from: "08:00", to: "10:00" }],
      hours: [{ hours: 3 }],
      id: [{ id: "55" }],
      job_id: [{ job_id: JOB, job_name: "Vacation" }],
      job_name: [{ job_id: JOB, job_name: "Else" }],
      job_name_now: [{ job_name_now: "Else" }],
      to: [{ from: "08:00", to: "10:30" }],
      work_item: [{ work_item: "Else" }],
    },
    input: {
      account: "work",
      approval_now: "notsubmitted",
      billable: false,
      date_now: "2026-03-05",
      description: "Audit",
      employee: "grace@example.com",
      hours: 2,
      id: LOG,
      job_name_now: "Vacation",
    },
    otherwise: [OTHER_DAY, OTHER_NAME],
    plain: {
      approval_now: "notsubmitted",
      billable: false,
      date_now: "2026-03-05",
      employee: "grace@example.com",
      id: LOG,
      job_name_now: "Vacation",
    },
  }),
  change({
    answers: zoho({
      response: { result: { timesheetId: [ID] }, status: 0 },
    }),
    contract: contracts.createTimesheet,
    describe: contracts.describeCreateTimesheet,
    expected: {
      answer: { ids: [ID] },
      line: `Make your timesheet "Week 10" in Zoho People, 2026-03-05 to 2026-03-06, only job "Vacation" (${JOB}), of the time not submitted yet, and SEND it for approval. As account "work"`,
      paths: [
        `GET /api/v3/time-tracker/jobs/${JOB}`,
        `POST /people/api/timetracker/createtimesheet?dateFormat=yyyy-MM-dd&fromDate=2026-03-05&jobId=${JOB}&sendforApproval=true&timesheetName=Week+10&toDate=2026-03-06&user=ada%40example.com`,
      ],
      sent: {
        dateFormat: "yyyy-MM-dd",
        fromDate: "2026-03-05",
        jobId: JOB,
        sendforApproval: "true",
        timesheetName: "Week 10",
        toDate: "2026-03-06",
        user: "ada@example.com",
      },
    },
    fields: {
      account,
      description: [{ description: "Else" }],
      employee: [{ employee: "grace@example.com" }],
      ...ranges,
      job_id: [{ job_id: JOB, job_name: "Vacation" }],
      job_name: [{ job_id: JOB, job_name: "Else" }],
      name: [{ name: "Week 11" }],
      project_id: [{ project_id: PROJECT, project_name: "Vacation" }],
      project_name: [{ project_id: PROJECT, project_name: "Else" }],
      submit: [{ submit: true }],
    },
    input: {
      account: "work",
      ...range,
      job_id: JOB,
      job_name: "Vacation",
      name: "Week 10",
      submit: true,
    },
    otherwise: [OTHER_NAME],
    plain: { ...range, name: "Week 10" },
  }),
  change({
    answers: zoho({
      response: { result: { timesheetId: [ID] }, status: 0 },
    }),
    contract: contracts.deleteTimesheet,
    describe: contracts.describeDeleteTimesheet,
    expected: {
      answer: {
        before: {
          time_logs: [
            { ...LOGGED, date: "2026-03-05", id: LOG },
            { ...LOGGED, date: "2026-03-06", id: OTHER_LOG },
          ],
          timesheet: {
            description: "All of it",
            ...range,
            hours: 3,
            id: ID,
            name: "Week 10",
            status: "pending",
          },
        },
        id: ID,
      },
      line: `Delete FOR GOOD the SUBMITTED Zoho People timesheet "Week 10" (${ID}) of "grace@example.com", 2026-03-05 to 2026-03-06, with 3:00 hours that may go too. As account "work"`,
      paths: [
        `GET /people/api/timetracker/gettimesheetdetails?dateFormat=yyyy-MM-dd&timesheetId=${ID}`,
        `POST /people/api/timetracker/deletetimesheet?timesheetId=${ID}`,
      ],
      sent: { timesheetId: ID },
    },
    fields: {
      account,
      employee: [{ employee: "linus@example.com" }],
      ...ranges,
      hours_now: [{ hours_now: 3.5 }],
      id: byIds.id,
      name: [{ name: "Week 11" }],
      status_now: [
        { status_now: "approved" },
        { status_now: "draft" },
        { status_now: "rejected" },
      ],
    },
    input: {
      ...byId,
      employee: "grace@example.com",
      ...range,
      hours_now: 3,
      name: "Week 10",
      status_now: "pending",
    },
    otherwise: [OTHER_DAY],
  }),
  change({
    contract: contracts.decideTimesheet,
    describe: contracts.describeDecideTimesheet,
    expected: {
      answer: { id: ID },
      line: `APPROVE the timesheet "Week 10" (${ID}) of "grace@example.com", 2026-03-05 to 2026-03-06, but rejected, to be sent again: 2026-03-05 "Vacation" (${LOG}), comment "One is off". Later approvers may still decide. As account "work"`,
      paths: [
        `GET /people/api/timetracker/gettimesheetdetails?dateFormat=yyyy-MM-dd&timesheetId=${ID}`,
        `POST /people/api/timetracker/approvetimesheet?approvalStatus=approved&comments=One+is+off&timeLogs=%7B%22${LOG}%22%3A%22rejected%22%2C%22${OTHER_LOG}%22%3A%22approved%22%7D&timesheetId=${ID}`,
      ],
      sent: {
        approvalStatus: "approved",
        comments: "One is off",
        timeLogs: `{"${LOG}":"rejected","${OTHER_LOG}":"approved"}`,
        timesheetId: ID,
      },
    },
    fields: {
      account,
      comment: [{ comment: "Else" }],
      decision: [{ decision: "rejected" }],
      employee: [{ employee: "linus@example.com" }],
      ...ranges,
      id: byIds.id,
      name: [{ name: "Week 11" }],
      time_logs: [
        {
          time_logs: [
            {
              date: "2026-03-05",
              decision: "rejected",
              id: LOG,
              job_name: "Vacation",
            },
          ],
        },
        {
          time_logs: [
            {
              date: "2026-03-05",
              decision: "approved",
              id: LOG,
              job_name: "Vacation",
            },
          ],
        },
      ],
    },
    input: {
      ...byId,
      comment: "One is off",
      decision: "approved",
      employee: "grace@example.com",
      ...range,
      name: "Week 10",
      time_logs: [
        {
          date: "2026-03-05",
          decision: "rejected",
          id: LOG,
          job_name: "Vacation",
        },
      ],
    },
    otherwise: [OTHER_DAY, OTHER_NAME],
    plain: {
      decision: "approved",
      employee: "grace@example.com",
      ...range,
      id: ID,
      name: "Week 10",
    },
  }),
];
