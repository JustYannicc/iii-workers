// How Zoho People signs people in and where its API lives: a product of the Zoho suite, so one
// Zoho sign-in serves it and any other Zoho product a person turns on, at the account's own data
// centre (people.zoho.eu for an account at zoho.eu).
import { defineService } from "connect/service";
import { zoho } from "zoho-suite";

export const service = defineService({
  ...zoho({
    host: "people",
    id: "zoho-people",
    name: "Zoho People",
    // Reading and changing one's own attendance, time logs and leave, and finding an employee's
    // record. Adding a scope later means every connected account signs in again.
    scopes: [
      "ZOHOPEOPLE.attendance.ALL",
      "ZOHOPEOPLE.timetracker.ALL",
      "ZOHOPEOPLE.leave.ALL",
      "ZOHOPEOPLE.forms.READ",
    ],
  }),
  connecting: {
    not_yet:
      "Zoho’s guide for GET /oauth/user/info leaves out the required permission and response fields. We need to confirm that profile access returns ZUID and Email for the signed-in account.",
  },
});
