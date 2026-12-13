// Organizational units: the tree users and devices sit in, which policies follow.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/orgunits
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  all,
  ask,
  CUSTOMER,
  Done,
  Failure,
  reads,
  writes,
} from "./shared.ts";
import type { Where } from "./shared.ts";

export const OrgUnit = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  name: Schema.String,
  orgUnitId: Schema.String,
  orgUnitPath: Schema.String,
  parentOrgUnitId: Schema.optionalKey(Schema.String),
  parentOrgUnitPath: Schema.optionalKey(Schema.String),
});

/** An org unit by its full path, such as /Sales/EMEA, or by id, as id:03ph8a2z1enx4lx. */
export const OrgUnitRef = Schema.String.check(
  Schema.isPattern(
    /^(?!.*(?:^|\/)\.+(?:\/|$))(?:id:[A-Za-z0-9_-]+|(?:\/[^/]+)+)$/u
  )
).annotate({
  description:
    "An org unit's full path, such as /Sales/EMEA, or its id as id:<orgUnitId>.",
});

const Parent = Schema.String.annotate({
  description: "The parent's full path, such as / or /Sales.",
});

export const listOrgUnits = defineFunction({
  ...reads,
  description:
    "Lists the org units of the Workspace: under one unit, or all of them.",
  error: Failure,
  id: "google-admin::org-units::list",
  input: Schema.Struct({
    account,
    under: Schema.optionalKey(OrgUnitRef),
    which: Schema.optionalKey(
      Schema.Literals(["all", "children", "allIncludingParent"]).annotate({
        description:
          "all (every level below, the default), children (one level), or allIncludingParent.",
      })
    ),
  }),
  output: Schema.Struct({ org_units: Schema.Array(OrgUnit) }),
});

export const getOrgUnit = defineFunction({
  ...reads,
  description: "Reads one org unit by path or id.",
  error: Failure,
  id: "google-admin::org-units::get",
  input: Schema.Struct({ account, org_unit: OrgUnitRef }),
  output: OrgUnit,
});

export const createOrgUnit = defineFunction({
  ...writes,
  description: "Creates an org unit under a parent.",
  error: Failure,
  id: "google-admin::org-units::create",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    name: Schema.String,
    parent: Parent,
  }),
  output: OrgUnit,
});

export const updateOrgUnit = defineFunction({
  ...writes,
  description:
    "Renames an org unit, changes its description, or moves it under another parent.",
  error: Failure,
  id: "google-admin::org-units::update",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    org_unit: OrgUnitRef,
    parent: Schema.optionalKey(Parent),
  }),
  output: OrgUnit,
});

export const deleteOrgUnit = defineFunction({
  ...writes,
  description:
    "Deletes an empty org unit. Google refuses while users or devices are in it.",
  error: Failure,
  id: "google-admin::org-units::delete",
  input: Schema.Struct({ account, org_unit: OrgUnitRef }),
  output: Done,
});

const BASE = `${CUSTOMER}/orgunits`;

/** The unit's address: `id:` and its id, or its path without the leading slash, segment by segment. */
const of = (ref: string): Where =>
  ref.startsWith("id:")
    ? { params: { id: ref.slice("id:".length) }, path: `${BASE}/id:{id}` }
    : { params: { unit: ref.slice(1) }, path: `${BASE}/{unit*}` };

const fields = (input: {
  readonly description?: string;
  readonly name?: string;
  readonly parent?: string;
}) => ({
  ...(input.description === undefined
    ? {}
    : { description: input.description }),
  ...(input.name === undefined ? {} : { name: input.name }),
  ...(input.parent === undefined ? {} : { parentOrgUnitPath: input.parent }),
});

export const orgUnits = serve(
  implement(listOrgUnits, (input) =>
    ask(
      {
        account: input.account,
        path: BASE,
        query: { orgUnitPath: input.under, type: input.which ?? "all" },
      },
      Schema.Struct({
        organizationUnits: Schema.optionalKey(Schema.Array(OrgUnit)),
      })
    ).pipe(
      Effect.flatMap((answer) => all("org_units", answer.organizationUnits))
    )
  ),
  implement(getOrgUnit, (input) =>
    ask({ account: input.account, ...of(input.org_unit) }, OrgUnit)
  ),
  implement(createOrgUnit, (input) =>
    ask(
      {
        account: input.account,
        body: fields(input),
        method: "POST",
        path: BASE,
      },
      OrgUnit
    )
  ),
  implement(updateOrgUnit, (input) =>
    ask(
      {
        account: input.account,
        body: fields(input),
        method: "PATCH",
        ...of(input.org_unit),
      },
      OrgUnit
    )
  ),
  implement(deleteOrgUnit, (input) =>
    act({ account: input.account, method: "DELETE", ...of(input.org_unit) })
  )
);
