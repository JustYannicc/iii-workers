import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
// The worker's functions on a test worker with a stand-in for connect, answering as Zoho People
// does: every request here asks for the answer's bytes, so answers are given as Zoho's JSON text.
import { Layer } from "effect";
import { serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import * as attendanceChanges from "../src/attendance-changes.ts";
import * as attendance from "../src/attendance.ts";
import * as describing from "../src/describing.ts";
import * as leaveChanges from "../src/leave-changes.ts";
import * as leave from "../src/leave.ts";
import * as pages from "../src/pages.ts";
import { WEB_SCOPE } from "../src/pages.ts";
import * as requestChanges from "../src/request-changes.ts";
import * as requests from "../src/requests.ts";
import * as routes from "../src/routes.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import * as time from "../src/time.ts";
import * as timers from "../src/timers.ts";
import * as timesheets from "../src/timesheets.ts";

const handlers = [
  ...Object.values(attendance),
  ...Object.values(attendanceChanges),
  ...Object.values(describing),
  ...Object.values(leave),
  ...Object.values(leaveChanges),
  ...Object.values(requestChanges),
  ...Object.values(requests),
  pages.readPageLive,
  pages.signInLive,
  ...Object.values(routes),
  ...Object.values(time),
  ...Object.values(timers),
  ...Object.values(timesheets),
].filter((each) => typeof each === "object" && "spec" in each);

/** Zoho's answer as connect hands it on when asked for bytes. */
export const zoho = (body: unknown, status = 200): Answer => ({
  body: Buffer.from(
    typeof body === "string" ? body : JSON.stringify(body)
  ).toString("base64"),
  content_type: "application/json;charset=UTF-8",
  status,
});

/**
 * Zoho's answer about one time log, shaped as its own sample; an owner left undefined is not in it:
 * https://www.zoho.com/people/api/timesheet/timelog-details.html
 */
export const timeLogDetails = (
  sent: Sent,
  owner: string | undefined,
  more: {
    /** Undefined for a time log Zoho says no state of. */
    readonly approvalStatus?: string | undefined;
    readonly billingStatus?: string | undefined;
    readonly description?: unknown;
    readonly hours?: string | undefined;
    readonly fromTime?: number | string | null;
    readonly isCurrentlyRunning?: boolean;
    readonly jobName?: string;
    readonly taskName?: string;
    readonly timelogId?: string;
    readonly timerLog?: boolean;
    readonly toTime?: number;
    readonly type?: string;
    readonly workDate?: string;
  } = {}
): Answer =>
  zoho({
    response: {
      message: "Data fetched successfully",
      result: [
        {
          approvalStatus: "notsubmitted",
          billingStatus: "billable",
          employeeMailId: owner,
          erecno: "900000000000000001",
          hours: "01:30",
          isEditAllowed: true,
          jobId: "900000000000000002",
          jobName: "Release",
          timelogId: sent.query?.timelogId,
          timerLog: true,
          type: "2",
          workDate: "2026-03-05",
          ...more,
        },
      ],
      status: 0,
      uri: "/api/timetracker/gettimelogdetails",
    },
  });

/** A time log somebody wrote, not a timer. */
export const BY_HAND = { timerLog: false, type: "0" };
/** Zoho's answer when the person has no timesheet. */
export const NO_TIMESHEET = zoho({
  response: { message: "No records", status: 0 },
});
export const DETAILS = "/people/api/timetracker/gettimelogdetails";
export const TIMESHEETS = "/people/api/timetracker/gettimesheet";

/** What a request sent as a form. */
export const formOf = (sent: Sent | undefined): Record<string, string> =>
  Object.fromEntries(
    new URLSearchParams(
      Buffer.from(sent?.body_base64 ?? "", "base64").toString("utf-8")
    )
  );

export const standIn = (
  answer: Answer | ((sent: Sent) => Answer),
  options: {
    readonly dateFormat?: string;
    /** Date formats of single accounts, by name. */
    readonly dateFormats?: Record<string, string>;
    /** Stand-ins for other workers' functions, such as the browser's. */
    readonly others?: Layer.Layer<never, never, IIIWorker>;
    /** Who calls, such as the harness releasing a call the person approved. */
    readonly caller?: string;
  } = {}
) => {
  // Every handler of the worker, whose types differ one from another, as serve takes them.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- serve's rest parameter is a tuple of distinct implementations
  const served = serve(...(handlers as Parameters<typeof serve>));
  const functions = (
    options.others === undefined
      ? served
      : Layer.mergeAll(served, options.others)
  ).pipe(
    Layer.provide(keyValueStore({ scope: WEB_SCOPE })),
    Layer.provide(
      settings.of({
        date_format: options.dateFormat ?? "dd-MMM-yyyy",
        date_formats: options.dateFormats ?? {},
        page_wait_seconds: 1,
        sign_in_minutes: 1,
      })
    )
  );
  const connected = {
    account: {
      identity: { id: "7001", name: "ada@example.com" },
      site: "zoho.eu",
    },
    service: service.service,
  };
  const { run, sent } = withConnect(
    functions,
    answer,
    options.caller === undefined
      ? connected
      : { ...connected, caller: { worker: options.caller } }
  );
  return {
    run,
    sent,
  };
};
