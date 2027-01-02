// The API already owns zoho-people. Connect and web-sessions both need the website id
// assigned to this worker. Only Connect knows which website account belongs to an API account.
import { defineSite } from "web-sessions/site";
import { DATA_CENTRES } from "zoho-suite";

import { checkIn, checkOut } from "./contracts/attendance-changes.ts";
import { peopleAt, websiteId } from "./service.ts";

// Assumptions to check on the signed-in page. Only the exact English button text is approved.
export const onPage = {
  account: ".account-email",
  button: "button.attendance-check",
  in: "Check-in",
  out: "Check-out",
  content: "main",
  title: "title",
  dashboard: "home/dashboard",
};
export const views: readonly string[] = [
  onPage.dashboard,
  "attendance/entry/summary-mode:list",
  "leavetracker/holiday/list",
];
const homes = DATA_CENTRES.map(peopleAt);
const providers = DATA_CENTRES.map((centre) => `https://accounts.${centre}`);
export const website = defineSite({
  acts: { [checkIn.id]: [onPage.in], [checkOut.id]: [onPage.out] },
  endpoints: [],
  fragments: views,
  id: websiteId,
  name: "Zoho People",
  origins: [...homes, ...providers],
  pages: ["/", "/*/zp"],
  sign_in_at: Object.fromEntries(
    DATA_CENTRES.map((centre) => [
      peopleAt(centre),
      `https://accounts.${centre}`,
    ])
  ),
  sign_in_start: { path: "/" },
  signed_in: {
    css: onPage.account,
    path: "/",
    signed_out: 'input[type="password"]',
  },
  signed_in_as: { css: onPage.account },
  trouble: { confirm_identity: ['input[type="password"]', "#login_id"] },
});
