import { given, ServiceRefused } from "connect/service";
// Who may edit some cells: a protected range made, changed or taken off, once the person approved it
// and Google still has the range as they read it.
import { Effect, Schema } from "effect";
import { heldTo } from "google-suite/asking";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { theSpreadsheetNow, theTabNow } from "./as-read.ts";
import { changeProtection } from "./contracts.ts";
import { gridOf } from "./google-filters.ts";
import type { BatchUpdateSpreadsheetResponse } from "./google-spreadsheet.ts";
import {
  Protected,
  PROTECTED_FIELDS,
  protectedRanges,
  rangesOf,
} from "./protected-ranges.ts";
import type { ProtectedRange } from "./protected-ranges.ts";
import { service } from "./service.ts";
import { batchUpdate } from "./structure.ts";

type Input = typeof changeProtection.input.Type;
type Protection = NonNullable<Input["now"]>;

/** Google's ranges by number, a side left out where it begins at 0. */
const placeOf = (range: NonNullable<ProtectedRange["range"]>) =>
  JSON.stringify([
    range.sheetId ?? 0,
    range.startRowIndex ?? 0,
    range.endRowIndex ?? null,
    range.startColumnIndex ?? 0,
    range.endColumnIndex ?? null,
  ]);

const sorted = (emails: readonly string[] | undefined) =>
  JSON.stringify((emails ?? []).toSorted());

const isAs = (found: ProtectedRange, now: Protection) =>
  (found.description ?? null) === now.description &&
  (found.warningOnly ?? false) === now.warning_only &&
  (found.editors?.domainUsersCanEdit ?? false) === now.domain_can_edit &&
  sorted(found.editors?.groups) === sorted(now.groups) &&
  sorted(found.editors?.users) === sorted(now.users);

/** The protected range a call names, once it is the one the person read. */
const theProtectionNow = Effect.fnUntraced(function* theProtectionNow(
  input: Input,
  now: Protection
) {
  const ranges = yield* protectedRanges(input.account, input.spreadsheet_id);
  const found = ranges.find(
    (each) => each.protectedRangeId === input.protected_range_id
  );
  yield* heldTo(
    "the protected range",
    found?.range !== undefined &&
      placeOf(found.range) === placeOf(gridOf(input.range)) &&
      isAs(found, now)
  );
  if ((found?.unprotectedRanges ?? []).length > 0) {
    return yield* new ServiceRefused({
      reason:
        "the protected tab leaves some cells open, which this call does not say, and nothing was changed: change it in Google Sheets",
      service: service.service.name,
      status: 403,
    });
  }
  return yield* Effect.void;
});

const inGoogle = (after: Protection) =>
  given({
    description: after.description ?? "",
    // Google leaves editors out of a range that only warns.
    editors: after.warning_only
      ? undefined
      : {
          domainUsersCanEdit: after.domain_can_edit,
          groups: after.groups,
          users: after.users,
        },
    warningOnly: after.warning_only,
  });

/** The one request that does it. */
const requestOf = ({ protected_range_id: id, range, after }: Input) => {
  if (after === undefined) {
    return { deleteProtectedRange: { protectedRangeId: id } };
  }
  return id === undefined
    ? {
        addProtectedRange: {
          protectedRange: { range: gridOf(range), ...inGoogle(after) },
        },
      }
    : {
        updateProtectedRange: {
          fields: after.warning_only
            ? "description,warningOnly"
            : "description,editors,warningOnly",
          protectedRange: { protectedRangeId: id, ...inGoogle(after) },
        },
      };
};

const Made = Schema.Struct({
  replies: Schema.Tuple([
    Schema.Struct({
      addProtectedRange: Schema.Struct({
        protectedRange: Schema.Struct({ protectedRangeId: Schema.Int }),
      }),
    }),
  ]),
});

/** The id Google gave the protected range it made. */
const madeIn = (answer: typeof BatchUpdateSpreadsheetResponse.Type) =>
  Effect.succeed(answer).pipe(
    service.as(Made),
    Effect.map(
      ({ replies: [made] }) =>
        made.addProtectedRange.protectedRange.protectedRangeId
    )
  );

/** The protected ranges after the change. It is made by then, so an answer without them fails nothing. */
const rangesAfter = (updated: typeof Schema.Json.Type | undefined) =>
  Schema.is(Protected)(updated) ? rangesOf(updated) : [];

/** Google shows who may edit only to whoever may edit there. */
const isSaid = ({ editors, warningOnly }: ProtectedRange) =>
  editors !== undefined || warningOnly === true;

const protectionOf = (found: ProtectedRange) => ({
  description: found.description ?? null,
  domain_can_edit: found.editors?.domainUsersCanEdit ?? false,
  groups: found.editors?.groups ?? [],
  users: found.editors?.users ?? [],
  warning_only: found.warningOnly ?? false,
});

export const changeProtectionLive = implement(changeProtection, (input) =>
  Effect.gen(function* changeProtectionHandler() {
    yield* requirePersonApproval(changeProtection);
    const { account, now, spreadsheet_id: id } = input;
    const { tabs } = yield* theSpreadsheetNow(
      account,
      id,
      input.spreadsheet_title
    );
    yield* theTabNow(tabs, input.range.sheet_id, input.tab_title);
    if (now !== undefined) {
      yield* theProtectionNow(input, now);
    }
    const answer = yield* batchUpdate(
      account,
      id,
      [requestOf(input)],
      PROTECTED_FIELDS
    );
    const protected_range_id =
      input.protected_range_id ?? (yield* madeIn(answer));
    const found = rangesAfter(answer.updatedSpreadsheet).find(
      (each) => each.protectedRangeId === protected_range_id
    );
    return {
      now: found === undefined || !isSaid(found) ? null : protectionOf(found),
      protected_range_id,
    };
  })
);
