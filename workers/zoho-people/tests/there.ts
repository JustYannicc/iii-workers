// What Zoho People has, in the shapes its own pages document, with made-up ids: the records an
// approved call names, read before anything changes.
import type { Sent } from "connect/testing";

import type { Has } from "./gate.ts";
import { BY_HAND, timeLogDetails, zoho } from "./stand-in.ts";

export const ME = "900000000000000001";
const GRACE = "900000000000000099";
export const ID = "900000000000000017";
export const FORM = "900000000000000030";
export const TYPE = "900000000000000004";
export const JOB = "900000000000000002";
export const PROJECT = "900000000000000003";
export const LOG = "900000000000000007";
export const OWN_LOG = "900000000000000018";
export const OTHER_LOG = "900000000000000008";

/** Whose the records are, and what they are called: one thing of them may be otherwise. */
export interface World {
  readonly day: string;
  /** When the permission starts, in minutes of the day. */
  readonly minutes: number;
  readonly mine: boolean;
  readonly name: string;
}
const USUAL: World = {
  day: "05",
  mine: true,
  minutes: 540,
  name: "Vacation",
};

/** What Zoho says of each time log of a timesheet, beside its day and job. */
const ON_SHEET = {
  approvalStatus: "pending",
  billingStatus: "billable",
  employeeMailId: "grace@example.com",
  hours: "01:30",
  jobId: JOB,
  type: "0",
};

const employeeRecord = zoho(
  `{"response":{"result":[{"${ME}":[{"EmailID":"ada@example.com","Zoho_ID":${ME}}]}],"status":0}}`
);

const routes = ({ day, mine, minutes, name }: World) => {
  const owner = mine ? ME : GRACE;
  const called = mine ? "Ada Lovelace" : "Grace Hopper";
  const mail = mine ? "ada@example.com" : "grace@example.com";
  const employee = { id: "1", name: called, record_id: owner, zoho_id: owner };
  const date = `${day}-Mar-2026`;
  const type = { id: TYPE, name };
  const answers = {
    // https://www.zoho.com/people/api/attendance/get-wfh-request-details.html
    "/api/attendance/wfh/request": () =>
      zoho({
        code: 0,
        result: {
          requestDetails: {
            approvalStatus: 0,
            employeeName: called,
            erecno: owner,
            fromDate: date,
            recordId: ID,
            toDate: "06-Mar-2026",
          },
        },
        status: 0,
      }),
    // https://www.zoho.com/people/api/v3/attendance/entries/get-specific.html
    [`/api/v3/attendance/entries/${ID}`]: () =>
      zoho({
        data: {
          employee: { mail_id: mail, zoho_id: owner },
          entry_id: ID,
          is_break: false,
          origin_day: "05-Mar-2026",
          punch_in: { punch: `05-Mar-2026 ${day}:15`, source: "Web" },
        },
        status: "success",
      }),
    // https://www.zoho.com/people/api/v3/leave/compensatory/specific-compoff.html
    [`/api/v3/leave-tracker/compensatory/${ID}`]: () =>
      zoho({
        data: {
          compensatory_id: ID,
          employee,
          worked_day: { worked_date: date },
        },
        status: "success",
      }),
    // https://www.zoho.com/people/api/v3/leave-tracker/specificgrant.html
    [`/api/v3/leave-tracker/grant/${ID}`]: () =>
      zoho({
        data: {
          effective_from_date: date,
          employee,
          grant_count: 2,
          grant_id: ID,
          leave_type: type,
        },
        status: "success",
      }),
    // https://www.zoho.com/people/api/v3/leave-tracker/specificleave.html
    [`/api/v3/leave-tracker/leaves/${ID}`]: () =>
      zoho({
        data: {
          employee,
          from_date: date,
          leave_id: ID,
          leave_type: type,
          to_date: "06-Mar-2026",
        },
        status: "success",
      }),
    // https://www.zoho.com/people/api/v3/time-tracker/job-details.html
    [`/api/v3/time-tracker/jobs/${JOB}`]: () =>
      zoho({ data: { id: JOB, name }, status: "success" }),
    [`/api/v3/time-tracker/projects/${PROJECT}`]: () =>
      zoho({ data: { id: PROJECT, name }, status: "success" }),
    "/people/api/attendance/getAllODTypes": () =>
      zoho({ result: { odTypes: { [TYPE]: name } }, status: 0 }),
    "/people/api/attendance/getApplicablePermForUser": () =>
      zoho({ result: { allPermissionList: { [TYPE]: name } }, status: 0 }),
    // https://www.zoho.com/people/api/attendance/get-onduty-details.html
    "/people/api/attendance/getODDetails": () =>
      zoho({
        result: {
          details: {
            employeeName: called,
            endDate: "06-Mar-2026",
            erecno: owner,
            recordId: ID,
            startDate: date,
            type: name,
          },
        },
        status: 0,
      }),
    // https://www.zoho.com/people/api/attendance/get-permission-details.html
    "/people/api/attendance/getPermissionDetails": () =>
      zoho({
        result: {
          details: {
            date,
            employeeName: called,
            erecno: owner,
            fromTime: minutes,
            permissionName: name,
            recordId: ID,
            toTime: 660,
          },
        },
        status: 0,
      }),
    "/people/api/forms/employee/getRecords": () => employeeRecord,
    "/people/api/timetracker/gettimelogdetails": (sent: Sent) =>
      timeLogDetails(
        sent,
        sent.query?.timelogId === LOG ? "grace@example.com" : mail,
        { ...BY_HAND, jobName: name, workDate: `2026-03-${day}` }
      ),
    // https://www.zoho.com/people/api/timesheet/get-timesheets-details.html
    "/people/api/timetracker/gettimesheetdetails": () =>
      zoho({
        response: {
          result: {
            details: {
              employeeMailId: "grace@example.com",
              desc: "All of it",
              fromDate: `2026-03-${day}`,
              listName: "Week 10",
              recordId: ID,
              status: "pending",
              toDate: "2026-03-06",
              totalHours: 180,
            },
            tsArr: [
              {
                ...ON_SHEET,
                jobName: name,
                timelogId: LOG,
                workDate: "2026-03-05",
              },
              {
                ...ON_SHEET,
                jobName: name,
                timelogId: OTHER_LOG,
                workDate: "2026-03-06",
              },
            ],
          },
          status: 0,
        },
      }),
    "/people/api/v2/leavetracker/reports/user": () =>
      zoho({
        leavetypes: [
          { available: 5, leavetypeID: TYPE, leavetypeName: name, unit: "Day" },
        ],
      }),
  } satisfies Record<string, Has>;
  return new Map<string, Has>(Object.entries(answers));
};

/** Zoho's answers to every read, with something of them otherwise. */
export const world = (otherwise: Partial<World> = {}): Has => {
  const at = routes({ ...USUAL, ...otherwise });
  return (sent) =>
    at.get(sent.path)?.(sent) ?? zoho({ message: "Not found" }, 404);
};
