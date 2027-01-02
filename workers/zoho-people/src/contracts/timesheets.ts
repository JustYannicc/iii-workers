// Timesheets, another employee's time and deleting time: what goes to an approver, answers someone,
// changes a colleague's record or takes something out of the employer's for good runs only on the
// person's approval of exactly that call.
import { Schema } from "effect";

import {
  Day,
  Email,
  Hours,
  Id,
  account,
  employee,
  nameNow,
  optional,
  text,
  NotTheirTime,
} from "../shapes.ts";
import {
  fitted,
  fittedIn,
  fittedOrBrief,
  listing,
  whole,
  personSaid,
} from "../words.ts";
import { AskFailure, asking, changesNothing, closed } from "./asking.ts";
import {
  called,
  days,
  forWhom,
  howLongIs,
  howLongNow,
  said,
  saying,
  whose,
} from "./said.ts";
import {
  AlreadySubmitted,
  CREATE_FOR,
  DELETE_SHEET,
  UPDATE_FOR,
} from "./submitted.ts";
import { TimeLog, Timesheet, logged, oneWay, relogged } from "./time.ts";

const theirs = Email.annotate({
  description:
    "The other employee's work email, or the person's own for time already submitted. Changing somebody else's records needs the rights to in Zoho People.",
});
const jobName = Schema.NonEmptyString.annotate({
  description:
    "What the job is called, from zoho-people::jobs::list. The person reads it when approving, and nothing is sent when Zoho calls it otherwise.",
});

/** Zoho's word for how far its approval is, and what the person reads of it: only that it was sent. */
const SENT = {
  approved: "APPROVED ",
  draft: "",
  notsubmitted: "",
  pending: "SUBMITTED ",
  rejected: "",
} as const;
const approvalNow = Schema.Literals([
  "notsubmitted",
  "draft",
  "pending",
  "approved",
  "rejected",
]).annotate({
  description:
    "Its approval now, as zoho-people::time-logs::list gives it. The person reads when it was submitted or approved, and nothing changes when Zoho has it otherwise.",
});

const namesOneTwice = (logs: readonly { readonly id: string }[]) =>
  new Set(logs.map(({ id }) => id)).size === logs.length
    ? undefined
    : "time_logs names a time log twice";

const billed = (billable: boolean | undefined) =>
  billable === undefined ? undefined : `${billable ? "" : "not "}billable`;

export const { contract: createTimeLogFor, describe: describeCreateFor } =
  asking({
    description:
      "Logs another employee's time against a job in Zoho People, where the account may.",
    error: AskFailure,
    id: CREATE_FOR,
    title: "Log time for someone else",
    input: Schema.Struct({ ...logged, employee: theirs, job_name: jobName }),
    line: (input) =>
      fitted(
        (most) =>
          `Log ${howLongIs(input)} on ${input.date} for ${personSaid(input.employee, most)} in Zoho People, job ${called(input.job_name, input.job_id)}${[
            // https://help.zoho.com/portal/en/kb/people/administrator-guide/timesheets/settings/articles/time-logs-settings
            `, ${billed(input.billable) ?? "billable or not as the organisation set"}`,
            saying("item", input.work_item, most, whole),
            saying("described", input.description, most),
          ].join("")}`,
        input.account
      ),
    output: Schema.Struct({ id: Id }),
    wrong: (input) =>
      oneWay(input) ??
      (input.hours === undefined && input.from === undefined
        ? "give hours, or from and to"
        : undefined),
  });

export const { contract: updateTimeLogFor, describe: describeUpdateFor } =
  asking({
    description:
      "Changes another employee's time log in Zoho People, where the account may, or the person's own that is submitted, which Zoho may still refuse. Nothing changes when the log is of another day, job or approval, or somebody else's, than the call says. Its day, job, hours or range, billing, work item and description stay as they were where the call leaves them out: Zoho is asked to change the day and the job only where the call names them, and the worker sends the others again. Hours take the place of a range, whose from and to go. A location or comments on it may be lost: Zoho gives neither back and does not say whether they stay. The day and length of one a timer made cannot be changed, and its length is not sent.",
    error: Schema.Union([AskFailure, NotTheirTime]),
    id: UPDATE_FOR,
    title: "Change someone else's logged time",
    input: Schema.Struct({
      ...relogged,
      approval_now: approvalNow,
      date_now: Day.annotate({
        description:
          "The day it is on now, as zoho-people::time-logs::list gives it. The person reads it when approving.",
      }),
      employee: theirs,
      job_name: optional(
        Schema.NonEmptyString,
        "What the new job is called; needed with job_id."
      ),
      job_name_now: jobName,
    }),
    line: (input) => {
      const what = (most: number) =>
        listing(
          input.date !== undefined && `day ${input.date}`,
          (input.hours !== undefined || input.from !== undefined) &&
            howLongNow(input),
          input.job_id !== undefined &&
            `job ${called(input.job_name ?? "", input.job_id)}`,
          billed(input.billable),
          said("item", input.work_item, most, false, whole),
          said("described", input.description, most)
        );
      const log = `time log of ${input.date_now} on ${whole(input.job_name_now)}`;
      const theirsNow = (most: number) =>
        `Change ${whose(input.employee, most)} ${SENT[input.approval_now]}`;
      const gone = "Location and comments may go";
      // The shortest leaves out the log's number, which says nothing to a person: the log is held to
      // its day, its job, its approval and whose it is all the same.
      return fittedIn(
        [
          (most) =>
            `${theirsNow(most)}${log} in Zoho People (${input.id}): ${what(most)}. Any location or comments on it may be lost`,
          (most) =>
            `${theirsNow(most)}Zoho ${log} (${input.id}): ${what(most)}. ${gone}`,
          (most) => `${theirsNow(most)}Zoho ${log}: ${what(most)}. ${gone}`,
        ],
        input.account
      );
    },
    output: Schema.Struct({
      before: TimeLog.annotate({
        description: "The time log as it was before the change.",
      }),
      id: Id,
    }),
    wrong: (input) =>
      changesNothing(Object.keys(input), [
        "account",
        "approval_now",
        "date_now",
        "employee",
        "id",
        "job_name_now",
      ]) ??
      ((input.job_id === undefined) === (input.job_name === undefined)
        ? oneWay(input)
        : "job_id and job_name go together"),
  });

export const { contract: deleteTimeLogs, describe: describeDeleteTimeLogs } =
  asking({
    title: "Delete logged time",
    description:
      "Deletes time logs of the person's own, for good, and hands back what each was in before, but for the stretches a timer ran, which only Zoho had. The worker first reads every one, and deletes none when one is of another day, job or length than the call says, anybody else's (NotTheirTime), or waiting for approval or approved (AlreadySubmitted): its timesheet has to go first, with zoho-people::timesheets::delete. As many at once as the person can read in one line: two or three.",
    error: Schema.Union([AskFailure, NotTheirTime, AlreadySubmitted]),
    id: "zoho-people::time-logs::delete",
    input: Schema.Struct({
      account,
      time_logs: Schema.NonEmptyArray(
        closed(
          Schema.Struct({
            date: Day,
            hours: Hours,
            id: Id.annotate({ description: "The time log." }),
            job_name: jobName,
          })
        )
      ).annotate({
        description:
          "The time logs, each as zoho-people::time-logs::list gives it now. The person reads them when approving.",
      }),
    }),
    line: (input) =>
      fitted(
        () =>
          `Delete FOR GOOD from your time in Zoho People, with all it says: ${input.time_logs
            .map(
              ({ date, hours, id, job_name }) =>
                `${date} ${howLongIs({ hours })} ${called(job_name, id)}`
            )
            .join(", ")}`,
        input.account
      ),
    output: Schema.Struct({
      before: Schema.Array(TimeLog).annotate({
        description:
          "The time logs as they were; of one a timer made, its length and not when it ran.",
      }),
      deleted: Schema.Int,
    }),
    wrong: ({ time_logs: logs }) => namesOneTwice(logs),
  });

export const { contract: createTimesheet, describe: describeCreateTimesheet } =
  asking({
    title: "Create a timesheet",
    description:
      "Puts the time logged over a range and not submitted yet into a timesheet, for the person or, where the account may, another employee, and sends it for approval when submit is true.",
    error: AskFailure,
    id: "zoho-people::timesheets::create",
    input: Schema.Struct({
      account,
      description: text("A description."),
      employee,
      from: Day,
      job_id: optional(Id, "Only this job's time."),
      job_name: optional(
        Schema.NonEmptyString,
        "What that job is called; needed with job_id."
      ),
      name: Schema.NonEmptyString.annotate({
        description: "The timesheet's name.",
      }),
      project_id: optional(Id, "Only this project's time."),
      project_name: optional(
        Schema.NonEmptyString,
        "What that project is called; needed with project_id."
      ),
      submit: optional(
        Schema.Boolean,
        "Send it for approval at once; a draft unless true."
      ),
      to: Day,
    }),
    line: (input) =>
      // https://help.zoho.com/portal/en/kb/people/employee-handbook-5-0/timesheet/articles/timesheet-service-for-employees
      fittedOrBrief(
        (most, isBrief) =>
          `Make ${whose(input.employee, most)} timesheet ${whole(input.name)} in Zoho People, ${days(input)}${[
            input.job_id === undefined
              ? ""
              : `, only job ${called(input.job_name ?? "", input.job_id)}`,
            input.project_id === undefined
              ? ""
              : `, only project ${called(input.project_name ?? "", input.project_id)}`,
            saying("described", input.description, most),
          ].join(
            ""
          )}${isBrief ? "" : ", of the time not submitted yet"}, ${input.submit === true ? "and SEND it for approval" : "as a draft"}`,
        input.account
      ),
    output: Schema.Struct({ ids: Schema.Array(Id) }),
    wrong: (input) => {
      if ((input.job_id === undefined) !== (input.job_name === undefined)) {
        return "job_id and job_name go together";
      }
      if (
        (input.project_id === undefined) !==
        (input.project_name === undefined)
      ) {
        return "project_id and project_name go together";
      }
      return input.to >= input.from
        ? undefined
        : "to must not come before from";
    },
  });

/** What the person reads of how far a timesheet is. */
const SHEET = {
  approved: "APPROVED",
  draft: "draft",
  pending: "SUBMITTED",
  rejected: "rejected",
} as const;

export const { contract: deleteTimesheet, describe: describeDeleteTimesheet } =
  asking({
    description:
      "Deletes one timesheet in Zoho People for good, submitted and approved ones too, where Zoho lets the account: the way to time that is submitted, which no other function deletes. Nothing is deleted when the timesheet reads otherwise than the call says. Zoho does not say whether the time in it stays: before hands back every time log it held, but not when a timer ran, and zoho-people::time-logs::list says which are still there.",
    error: Schema.Union([AskFailure, NotTheirTime]),
    id: DELETE_SHEET,
    title: "Delete a timesheet",
    input: Schema.Struct({
      account,
      employee: Email.annotate({
        description:
          "Whose timesheet it is, by work email, the person's own too.",
      }),
      from: Day.annotate({ description: "The timesheet's first day." }),
      hours_now: Hours.annotate({
        description:
          "Every hour on it now, as zoho-people::timesheets::list gives it in hours. The person reads it when approving, and nothing is deleted when Zoho has it otherwise.",
      }),
      id: Id.annotate({
        description: "The timesheet, from zoho-people::timesheets::list.",
      }),
      name: nameNow("timesheet"),
      status_now: Schema.Literals([
        "draft",
        "pending",
        "approved",
        "rejected",
      ]).annotate({
        description:
          "Its status now, as zoho-people::timesheets::list gives it, in lowercase. The person reads that it is SUBMITTED or APPROVED, and nothing is deleted when Zoho has it otherwise.",
      }),
      to: Day.annotate({ description: "The timesheet's last day." }),
    }),
    line: (input) =>
      fitted(
        (most) =>
          `Delete FOR GOOD the ${SHEET[input.status_now]} Zoho People timesheet ${called(input.name, input.id)} of ${personSaid(input.employee, most)}, ${days(input)}, with ${howLongIs({ hours: input.hours_now })} that may go too`,
        input.account
      ),
    output: Schema.Struct({
      before: Schema.Struct({
        time_logs: Schema.Array(TimeLog).annotate({
          description:
            "Every time log it held, as it was; of one a timer made, its length and not when it ran.",
        }),
        timesheet: Timesheet,
      }),
      id: Id,
    }),
  });

const Decision = Schema.Literals(["approved", "rejected"]);
interface Decided {
  readonly decision: typeof Decision.Type;
  readonly time_logs?:
    | readonly {
        readonly date: string;
        readonly decision: typeof Decision.Type;
        readonly id: string;
        readonly job_name: string;
      }[]
    | undefined;
}

/**
 * What a decision leaves to others: it is that of one level of approvers, unless Zoho is told
 * otherwise, and what is rejected, whole or a time log of it, has to be sent again.
 * https://www.zoho.com/people/api/timesheet/approve-timesheets.html
 * https://help.zoho.com/portal/en/kb/people/administrator-guide/timesheets/settings/articles/timesheets-settings
 */
const decided = (
  { decision, time_logs: logs = [] }: Decided,
  isBrief: boolean
) => {
  const pay = isBrief ? "" : "; pay may depend on it";
  if (decision === "approved") {
    return `${isBrief ? "Later approvers may still decide" : "Later approvers, if any, still decide"}${pay}`;
  }
  const isAll = logs.every((log) => log.decision === "rejected");
  return `They have to send ${isAll ? "it" : "the rejected time"} again${pay}`;
};

/** The time logs decided on their own, those of one decision together. */
const apart = ({ decision: rest, time_logs: logs = [] }: Decided) =>
  Decision.literals
    .map((decision) => ({
      decision,
      ones: logs
        .filter((log) => log.decision === decision)
        .map((log) => `${log.date} ${called(log.job_name, log.id)}`),
    }))
    .filter(({ ones }) => ones.length > 0)
    .map(
      ({ decision, ones }) =>
        `, but ${decision}${rest === "approved" && decision === "rejected" ? ", to be sent again" : ""}: ${ones.join(", ")}`
    )
    .join("");

export const { contract: decideTimesheet, describe: describeDecideTimesheet } =
  asking({
    title: "Approve or reject a timesheet",
    description:
      "Approves or rejects a timesheet submitted to the person the account signed in as, whole or time log by time log, at that person's own level where there are several approvers. Nothing is decided when the timesheet reads otherwise than the call says.",
    error: AskFailure,
    id: "zoho-people::timesheets::decide",
    input: Schema.Struct({
      account,
      comment: text("A comment for the person whose timesheet it is."),
      decision: Decision,
      employee: Email.annotate({
        description: "Whose timesheet it is, by work email.",
      }),
      from: Day.annotate({ description: "The timesheet's first day." }),
      id: Id.annotate({
        description: "The timesheet, from zoho-people::timesheets::list.",
      }),
      name: nameNow("timesheet"),
      time_logs: optional(
        Schema.Array(
          closed(
            Schema.Struct({
              date: Day,
              decision: Decision,
              id: Id.annotate({ description: "The time log." }),
              job_name: jobName,
            })
          )
        ),
        "A decision per time log where they differ, each from zoho-people::time-logs::list; every other one follows decision."
      ),
      to: Day.annotate({ description: "The timesheet's last day." }),
    }),
    line: (input) =>
      fittedOrBrief(
        (most, isBrief) =>
          `${input.decision === "approved" ? "APPROVE" : "REJECT"} the timesheet ${called(input.name, input.id)} of ${forWhom(input.employee, most)}, ${days(input)}${apart(input)}${saying("comment", input.comment, most)}. ${decided(input, isBrief)}`,
        input.account
      ),
    output: Schema.Struct({ id: Id }),
    wrong: ({ time_logs: logs = [] }) => namesOneTwice(logs),
  });
