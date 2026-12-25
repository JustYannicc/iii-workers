// The worker's promises about itself: the description connect takes, which functions write, the
// agent permissions that follow from that, and dates read the ways Zoho writes them.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { test } from "vitest";

import { parseExact } from "../src/answers.ts";
import * as contractsModule from "../src/contracts.ts";
import { dayOf, formatDate, hoursOf, timeOf } from "../src/dates.ts";
import { service } from "../src/service.ts";

test("Zoho People offers regional sign-in with an operator app", () => {
  const { auth, connecting, name, suite } = service.service;
  assert.equal(name, "Zoho People");
  assert.deepEqual(suite, { id: "zoho", name: "Zoho People" });
  assert.equal(connecting?.not_yet, undefined);
  assert.equal(connecting?.app_from?.url, "https://api-console.zoho.com/");
  assert.match(
    connecting?.app_from?.how ?? "",
    /Server-based Applications.*Authorized Redirect URIs.*Client Secret/u
  );
  assert.match(connecting?.site_from?.how ?? "", /zoho\.eu/u);
  // https://www.zoho.com/people/api/scopes.html
  // https://www.zoho.com/accounts/protocol/oauth/sign-in-using-zoho.html
  assert.equal(auth.type, "oauth2");
  assert.deepEqual(auth.scopes, [
    "openid",
    "email",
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
  ]);
});

const WRITES = new Set([
  "zoho-people::remote-work::create",
  "zoho-people::remote-work::cancel",
  "zoho-people::duty-requests::create",
  "zoho-people::duty-requests::cancel",
  "zoho-people::permissions::create",
  "zoho-people::permissions::cancel",
  "zoho-people::comp-off::create",
  "zoho-people::comp-off::cancel",
  "zoho-people::leave-grants::create",
  "zoho-people::leave-grants::cancel",

  "zoho-people::admin-settings::update",
  "zoho-people::approvals::decide",
  "zoho-people::attendance::break-end",
  "zoho-people::attendance::break-start",
  "zoho-people::leave::cancel-days",
  "zoho-people::timers::pause",
  "zoho-people::timers::resume",
  "zoho-people::timers::start",
  "zoho-people::timesheets::decide",
  "zoho-people::timesheets::delete",
  "zoho-people::timesheets::withdraw",
  "zoho-people::attendance-entries::create",
  "zoho-people::attendance-entries::delete",
  "zoho-people::attendance-entries::update",
  "zoho-people::attendance::check-in",
  "zoho-people::attendance::check-out",
  "zoho-people::attendance::regularize",
  "zoho-people::leave::cancel",
  "zoho-people::leave::create",
  "zoho-people::pages::sign-in",
  "zoho-people::time-logs::create",
  "zoho-people::time-logs::create-for",
  "zoho-people::time-logs::delete",
  "zoho-people::time-logs::update",
  "zoho-people::time-logs::update-for",
  "zoho-people::timesheets::create",
]);

test("exactly the functions that change nothing are read-only, and only those are open to agents", async () => {
  const exported: readonly unknown[] = Object.values(contractsModule);
  const contracts = exported.filter(
    (value): value is { id: string; readOnly?: boolean } =>
      typeof value === "object" &&
      value !== null &&
      "id" in value &&
      typeof value.id === "string" &&
      value.id.startsWith("zoho-people::") &&
      // What the person approving a call reads, for the gate alone.
      !value.id.endsWith("::describe")
  );
  const permissions = await readFile(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  const open = permissions
    .split("\n")
    .flatMap(
      (line) => /^ {2}- (?<id>zoho-people::\S+)$/u.exec(line)?.groups?.id ?? []
    );
  assert.equal(contracts.length, 57);
  for (const contract of contracts) {
    assert.equal(
      contract.readOnly === true,
      !WRITES.has(contract.id),
      contract.id
    );
    // A name that begins with on- is an event's, which no agent calls.
    assert.doesNotMatch(contract.id, /::on-/u);
  }
  assert.deepEqual(
    open.filter((id) => !id.endsWith("::describe")).toSorted(),
    contracts
      .filter((each) => !WRITES.has(each.id))
      .map((each) => each.id)
      .toSorted()
  );
  assert.match(permissions, /^ {2}- "!zoho-people::on-config-change"$/mu);
});

test("dates go out in the organisation's format and come back as ISO from every way Zoho writes them", () => {
  assert.equal(formatDate("2026-03-05", "dd-MMM-yyyy"), "05-Mar-2026");
  assert.equal(formatDate("2026-03-05", "MM/dd/yyyy"), "03/05/2026");
  assert.equal(
    formatDate("2026-03-05T08:15", "yyyy-MM-dd HH:mm:ss"),
    "2026-03-05 08:15:00"
  );
  assert.equal(dayOf("05-Mar-2026", "dd-MMM-yyyy"), "2026-03-05");
  assert.equal(dayOf("03/05/2026", "MM/dd/yyyy"), "2026-03-05");
  assert.equal(dayOf("-", "dd-MMM-yyyy"), undefined);
  assert.equal(
    timeOf("05-Mar-2026 - 08:15 PM", "dd-MMM-yyyy"),
    "2026-03-05T20:15"
  );
  assert.equal(
    timeOf("05-Mar-2026 12:05 AM", "dd-MMM-yyyy"),
    "2026-03-05T00:05"
  );
  assert.equal(
    timeOf("2026-03-05 08:15:00", "dd-MMM-yyyy"),
    "2026-03-05T08:15:00"
  );
  assert.equal(timeOf("05/03/2026 18:00", "dd/MM/yyyy"), "2026-03-05T18:00");
  assert.equal(timeOf("-", "dd-MMM-yyyy"), undefined);
  assert.equal(hoursOf("07:45"), 7.75);
  assert.equal(hoursOf("-00:30"), -0.5);
  assert.equal(hoursOf("-"), undefined);
});

test("long numbers in an answer keep every digit, and strings and amounts are left alone", () => {
  assert.deepEqual(
    parseExact(
      '{"id":900000000000000001,"name":"a 12345678901234567 b","n":[1.5,900000000000000006],"rate":200}'
    ),
    {
      id: "900000000000000001",
      n: [1.5, "900000000000000006"],
      name: "a 12345678901234567 b",
      rate: 200,
    }
  );
});
