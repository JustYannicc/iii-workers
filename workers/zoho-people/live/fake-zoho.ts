// A fake Zoho data centre for proving zoho-people with the real connect, no Zoho account needed:
// its accounts server (sign-in, tokens, who is signed in) and the part of the People API the proof
// uses, over HTTPS on this machine, answering in the shapes Zoho documents. One person, one
// organisation whose dates are dd-MMM-yyyy, a week of attendance, two jobs and a leave request.
//
//   node workers/zoho-people/live/fake-zoho.ts <cert.pem> <key.pem>
//
// It prints the client id and secret to give connect. Every name under zoho.test reaches it from a
// process started with `node --import workers/zoho-people/live/hosts.ts`.
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";

import { accounts } from "./oauth.ts";
import type { Answer } from "./oauth.ts";

const [certPath, keyPath] = process.argv.slice(2);
if (certPath === undefined || keyPath === undefined) {
  console.error("usage: node live/fake-zoho.ts <cert.pem> <key.pem>");
  process.exit(2);
}
const PORT = Number(process.env.ZOHO_TEST_PORT ?? "49443");
// check-public: allow-next-line a reserved name for tests, nobody's machine
const DOMAIN = "zoho.test";

const person = {
  email: "ada@example.com",
  first: "Ada",
  last: "Lovelace",
  subject: "700100200.123456789",
};
const client = { id: "1000.FAKECLIENT", secret: "fake-client-secret" };
const zoho = accounts({ client, domain: DOMAIN, location: "test", person });

const EMPLOYEE_ID = "900000000000000001";

// The organisation's format, dd-MMM-yyyy, from ISO.
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const org = (iso: string) => {
  const [year, month, day] = iso.split("-");
  return `${day ?? ""}-${MONTHS[Number(month) - 1] ?? ""}-${year ?? ""}`;
};
const iso = (text: string) => {
  const [day, month, year] = text.split("-");
  const index = MONTHS.indexOf(month ?? "") + 1;
  return `${year ?? ""}-${String(index).padStart(2, "0")}-${day ?? ""}`;
};

/** A week of attendance: weekdays 08:15 to 12:00 and 12:30 to 17:00. */
const punches = new Map<string, { in: string; out?: string }[]>();
for (const day of ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05"]) {
  punches.set(day, [
    { in: "08:15", out: "12:00" },
    { in: "12:30", out: "17:00" },
  ]);
}
const minutes = (clock: string) => {
  const [hours, mins] = clock.split(":").map(Number);
  return (hours ?? 0) * 60 + (mins ?? 0);
};
const hhmm = (total: number) =>
  `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
const worked = (day: string) =>
  (punches.get(day) ?? []).reduce(
    (sum, each) =>
      sum + (each.out === undefined ? 0 : minutes(each.out) - minutes(each.in)),
    0
  );

const jobs = [
  {
    client: "Acme",
    id: "900000000000000002",
    name: "Release",
    project: "Platform",
  },
  {
    client: "Acme",
    id: "900000000000000008",
    name: "Meetings",
    project: "Internal",
  },
];
const timeLogs: {
  id: string;
  date: string;
  job: string;
  hours: string;
  description: string;
}[] = [
  {
    date: "2026-03-05",
    description: "Release review",
    hours: "03:45",
    id: "900000000000000007",
    job: "900000000000000002",
  },
];
let nextLog = 900_000_000_000_000_100n;

const json = (body: unknown, status = 200): Answer => ({ body, status });

type Route = (query: URLSearchParams) => Answer;

// The People API the proof uses, by method and path (with or without the /people prefix, as Zoho
// serves both).
const routes: Record<string, Route> = {
  "GET /api/attendance/getAttendanceEntries": (query) => {
    const day = iso(query.get("date") ?? "");
    const list = punches.get(day) ?? [];
    const stamp = (clock: string) => `${day} ${clock}:00`;
    return json({
      allowedToCheckIn: true,
      entries: list.map((each) => ({
        checkIn: stamp(each.in),
        checkIn_Location: "-",
        checkOut: each.out === undefined ? "-" : stamp(each.out),
        sourceOfPunchIn: "Web",
        sourceOfPunchOut: "Web",
      })),
      firstIn: list[0] === undefined ? "-" : stamp(list[0].in),
      lastOut:
        list.at(-1)?.out === undefined ? "-" : stamp(list.at(-1)?.out ?? ""),
      paidBreak: "00:00",
      status: list.length === 0 ? "Absent" : "Present",
      totalHrs: hhmm(worked(day)),
      unPaidBreak: "00:30",
    });
  },
  "GET /api/v3/attendance/entries": (query) => {
    const from = iso(query.get("from_date") ?? "");
    const to = iso(query.get("to_date") ?? "");
    const data = [...punches.entries()]
      .filter(([day]) => day >= from && day <= to)
      .flatMap(([day, list]) =>
        list.map((each, index) => ({
          entry_id: `9000000000000010${day.replaceAll("-", "").slice(4)}${String(index)}`,
          is_break: false,
          is_hourly_permission: false,
          is_on_duty: false,
          origin_day: org(day),
          punch_in: { punch: `${org(day)} ${each.in}`, source: "Web" },
          ...(each.out === undefined
            ? {}
            : {
                punch_out: { punch: `${org(day)} ${each.out}`, source: "Web" },
              }),
        }))
      );
    return json({
      data,
      message: "Request processed successfully.",
      status: "success",
    });
  },
  "GET /api/timetracker/gettimelogs": (query) => {
    const from = query.get("fromDate") ?? "";
    const to = query.get("toDate") ?? "";
    const result = timeLogs
      .filter((each) => each.date >= from && each.date <= to)
      .map((each) => {
        const job = jobs.find((known) => known.id === each.job);
        return {
          billingStatus: "billable",
          clientName: job?.client,
          description: each.description,
          employeeMailId: person.email,
          hours: each.hours,
          jobId: each.job,
          jobName: job?.name,
          projectName: job?.project,
          timelogId: each.id,
          type: "0",
          workDate: each.date,
        };
      });
    return json({
      response: { message: "Data fetched successfully", result, status: 0 },
    });
  },
  "GET /api/views": () =>
    json({
      response: {
        message: "Data fetched successfully",
        result: [{ displayName: "Employee View", formLinkName: "employee" }],
        status: 0,
        uri: "/api/views",
      },
    }),
  // Nobody here has sent a timesheet.
  "GET /api/timetracker/gettimesheet": () =>
    json({ response: { result: [], status: 0 } }),
  "POST /api/timetracker/addtimelog": (query) => {
    const job = query.get("jobId") ?? "";
    if (!jobs.some((known) => known.id === job)) {
      return json({
        response: {
          errors: [{ code: 8001, message: "Wrong value for parameter jobId" }],
          status: 1,
        },
      });
    }
    nextLog += 1n;
    const [hours = 0, rest = 0] = (query.get("hours") ?? "0:00")
      .split(":")
      .map(Number);
    timeLogs.push({
      date: query.get("workDate") ?? "",
      description: query.get("description") ?? "",
      hours: hhmm(hours * 60 + rest),
      id: String(nextLog),
      job,
    });
    return json({
      response: {
        message: "Timelog entry added Successfully",
        result: [{ timeLogId: String(nextLog) }],
        status: 0,
      },
    });
  },
  "GET /api/v3/time-tracker/jobs": () =>
    json({
      data: jobs.map((each) => ({
        billable_status: "BILLABLE",
        client: { id: "900000000000000005", name: each.client },
        id: each.id,
        name: each.name,
        project: { id: "900000000000000003", name: each.project },
        status: "IN_PROGRESS",
      })),
      is_next_available: false,
      status: "success",
    }),
  "GET /api/forms/employee/getRecords": () =>
    // The record id is a bare 18-digit number, as Zoho writes it.
    ({
      body: `{"response":{"result":[{"${EMPLOYEE_ID}":[{"EmailID":"${person.email}","Zoho_ID":${EMPLOYEE_ID},"FirstName":"${person.first}","LastName":"${person.last}","EmployeeID":"E1","Employeestatus":"Active"}]}],"status":0}}`,
      status: 200,
    }),
  "GET /api/v3/leave-tracker/leaves": () => ({
    body: `{"data":[{"from_date":"${org("2026-03-06")}","to_date":"${org("2026-03-06")}","date_of_request":"${org("2026-02-20")}","leave_type":{"unit":"Days","name":"Vacation","id":900000000000000004,"type":"PAID"},"approval_status":"Approved","days":{"${org("2026-03-06")}":{"leave_count":"1.0"}},"leave_id":900000000000000006,"employee":{"zoho_id":${EMPLOYEE_ID},"name":"${person.first} ${person.last}","id":"E1"}}],"status":"success"}`,
    status: 200,
  }),
  "GET /api/v2/leavetracker/reports/user": (query) => {
    if (query.get("employee") !== EMPLOYEE_ID) {
      return json(
        {
          error: {
            code: 7019,
            message:
              "'employee' parameter and value are mandatory in the API request",
          },
        },
        400
      );
    }
    return {
      body: '{"employeeName":"Ada Lovelace","leavetypes":[{"unit":"Day","leavetypeName":"Vacation","taken":1,"available":24,"type":"Paid","leavetypeID":900000000000000004}]}',
      status: 200,
    };
  },
};

const people = (method: string, url: URL): Answer => {
  const path = url.pathname.replace(/^\/people/u, "");
  const route = routes[`${method} ${path}`];
  return route === undefined
    ? json(
        { code: "INVALID_URL", message: `no fake for ${method} ${path}` },
        404
      )
    : route(url.searchParams);
};

const REFUSED = json(
  {
    response: {
      errors: { code: 7213, message: "The provided OAuth token is invalid." },
      status: 1,
    },
  },
  401
);

const read = async (request: IncomingMessage) => {
  let text = "";
  for await (const chunk of request) {
    text += String(chunk);
  }
  return text;
};

const answer = (response: ServerResponse, reply: Answer) => {
  const body =
    typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body);
  response.writeHead(reply.status, {
    "content-type": "application/json;charset=UTF-8",
    ...reply.headers,
  });
  response.end(body);
};

const server = createServer(
  { cert: readFileSync(certPath), key: readFileSync(keyPath) },
  (request, response) => {
    void (async () => {
      const host = request.headers.host ?? "";
      const url = new URL(request.url ?? "/", `https://${host}`);
      const body = await read(request);
      const { authorization } = request.headers;
      const method = request.method ?? "GET";
      let reply: Answer | undefined = REFUSED;
      if (host.startsWith("accounts.")) {
        reply = zoho.route(method, url, body, authorization);
      } else if (zoho.scopesOf(authorization) !== undefined) {
        reply = people(method, url);
      }
      console.log(
        `${request.method ?? ""} ${host}${url.pathname} ${String(reply?.status ?? 404)}`
      );
      answer(response, reply ?? json({ error: "not found" }, 404));
    })();
  }
);

server.listen(PORT, "127.0.0.1", () => {
  console.log(
    `fake Zoho at https://accounts.${DOMAIN} and https://people.${DOMAIN}, port ${String(PORT)}`
  );
  console.log(`client_id ${client.id}`);
  console.log(`client_secret ${client.secret}`);
});
