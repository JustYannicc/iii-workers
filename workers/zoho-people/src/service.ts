// How Zoho People signs people in and where its API lives: a product of the Zoho suite, so one
// Zoho sign-in serves it and any other Zoho product a person turns on, at the account's own data
// centre (people.zoho.eu for an account at zoho.eu).
import { defineService } from "connect/service";
import { zoho } from "zoho-suite";

export const service = defineService(
  zoho({
    about: "Attendance, time logs and leave",
    host: "people",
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
