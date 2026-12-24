import type { Account } from "connect/contracts";
// Who an employee is in Zoho People, by email, and the leave types they have.
import { Effect, Schema } from "effect";

import { Row, at, given, idOf, string, unexpected } from "./answers.ts";
import type { Employee, LeaveType } from "./contracts/leave.ts";
import { ask, emailOf, sameEmail } from "./people.ts";
import { service } from "./service.ts";

/** A leave type, from either of the ways Zoho writes one. */
export const typeOf = (value: unknown): LeaveType | undefined => {
  const id = idOf(at(value, "id") ?? at(value, "leavetypeID"));
  const name = string(at(value, "name") ?? at(value, "leavetypeName"));
  if (id === undefined || name === undefined) {
    return undefined;
  }
  const unit = string(at(value, "unit"))?.toLowerCase() ?? "days";
  return {
    id,
    name,
    paid: string(at(value, "type"))?.toLowerCase() !== "unpaid",
    unit: unit.startsWith("hour") ? "hours" : "days",
  };
};

/**
 * One employee's record, found by email in the employee form: the only one Zoho found, and under
 * that very address, since whose a request is gets decided by it.
 */
export const employeeOf = Effect.fn("zoho-people.employeeOf")(
  function* employeeOf(account: string | undefined, email: string) {
    const body = yield* ask({
      account,
      method: "GET",
      path: "/people/api/forms/employee/getRecords",
      query: { searchColumn: "EMPLOYEEMAILALIAS", searchValue: email },
    }).pipe(
      service.as(
        Schema.Struct({
          response: Schema.Struct({
            result: Schema.optionalKey(
              Schema.Array(Schema.Record(Schema.String, Schema.Array(Row)))
            ),
          }),
        })
      )
    );
    const hits = (body.response.result ?? []).flatMap((each) =>
      Object.entries(each).flatMap(([key, records]) =>
        records.map((record) => ({ id: idOf(record.Zoho_ID) ?? key, record }))
      )
    );
    const [hit] = hits;
    const address = string(hit?.record.EmailID);
    if (
      hit === undefined ||
      hits.length > 1 ||
      address === undefined ||
      !sameEmail(address, email)
    ) {
      return yield* unexpected(
        "it did not give exactly one employee under the address asked for"
      );
    }
    const { id, record } = hit;
    const employee: Employee = {
      email: address,
      id,
      ...given({
        department: string(record.Department),
        designation: string(record.Designation),
        employee_id: string(record.EmployeeID),
        first_name: string(record.FirstName),
        last_name: string(record.LastName),
        location: string(record.LocationName),
        reporting_to: string(record.Reporting_To),
        status: string(record.Employeestatus),
      }),
    };
    return employee;
  }
);

// An employee's record id never changes, and finding it costs a call against Zoho's per-minute
// limits, so a balance looks it up once per account and email while the worker runs.
const MOST_KEPT = 256;
const recordIds = new Map<string, string>();
export const recordIdOf = (account: Account, email: string) => {
  // The account as connect resolved it, and its data centre: a name reused for another
  // organisation, or a changed default, is another key.
  const key = `${account.account} ${account.site ?? ""} ${email.toLowerCase()}`;
  const kept = recordIds.get(key);
  return kept === undefined
    ? employeeOf(account.account, email).pipe(
        Effect.tap((found) =>
          Effect.sync(() => {
            if (recordIds.size >= MOST_KEPT) {
              recordIds.clear();
            }
            recordIds.set(key, found.id);
          })
        ),
        Effect.map((found) => found.id)
      )
    : Effect.succeed(kept);
};

/** The employee record id of the person the account signed in as. */
export const myRecord = Effect.fn("zoho-people.myRecord")(function* myRecord(
  account: string | undefined
) {
  const found = yield* service.find(account);
  return yield* recordIdOf(found, yield* emailOf(account, undefined));
});
