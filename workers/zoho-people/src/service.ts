// How Zoho People signs people in and where its API lives: a product of the Zoho suite, so one
// Zoho sign-in serves it and any other Zoho product a person turns on, at the account's own data
// centre (people.zoho.eu for an account at zoho.eu).
import { defineService } from "connect/service";
import { DATA_CENTRES, zoho } from "zoho-suite";

export const service = defineService(
  zoho({
    about: "Attendance, time logs and leave",
    // The form views the person can see: one small GET with nothing to fill in, which Zoho
    // documents with the forms.READ scope alone. It answers some failures with 200 too, and its
    // own status 0 is what says it went through.
    // https://www.zoho.com/people/api/default-custom-views.html
    check: {
      // Every form its answers take, since this worker's own requests are read by it too: a
      // failure inside a 200 is { response: { status: 1 } }, { status: 1 } or
      // { status: "failure" }, and has none of these (src/answers.ts).
      accepted: [
        { field: "response.status", values: ["0"] },
        // Its attendance and work from home requests, and its newer API.
        { field: "status", values: ["0", "success"] },
        // A day's attendance, whose status is the day's (Present), the attendance report, keyed by
        // day, and the leave report say nothing of how they went, so what they hold does.
        { field: "entries" },
        { field: "*.TotalHours" },
        { field: "leavetypes" },
      ],
      path: "/people/api/views",
    },
    host: "people",
    limits: {
      headers: [],
      published:
        "allows 250 requests a day for each user on most plans, and 500 on Enterprise",
    },
    id: "zoho-people",
    name: "Zoho People",
    // Every scope Zoho People's API reference uses; a person's role there still decides what they may do.
    // All of it from the start, since a scope added later means signing in again. Forms and the
    // time tracker are asked for by operation, the spelling Zoho's API reference gives them.
    scopes: [
      "ZOHOPEOPLE.attendance.ALL",
      "ZOHOPEOPLE.employee.ALL",
      "ZOHOPEOPLE.forms.CREATE",
      "ZOHOPEOPLE.forms.READ",
      "ZOHOPEOPLE.forms.UPDATE",
      "ZOHOPEOPLE.leave.ALL",
      "ZOHOPEOPLE.payroll.ALL",
      "ZOHOPEOPLE.timetracker.CREATE",
      "ZOHOPEOPLE.timetracker.DELETE",
      "ZOHOPEOPLE.timetracker.READ",
      "ZOHOPEOPLE.timetracker.UPDATE",
    ],
  })
);

// The website is a separate sign-in on the same Connections row. API accounts stay in
// the Zoho suite. A website account is linked by Connect, never by a shared label.
export const websiteId = "zoho-people-web";
export const peopleAt = (centre: string) => `https://people.${centre}`;
export const webService = defineService({
  api: { base_url: peopleAt(DATA_CENTRES[0]) },
  auth: { type: "web_session", site: websiteId },
  connecting: {
    part_of: service.id,
    adds: "Attendance buttons and website views",
  },
  id: websiteId,
  name: "Zoho People",
});
