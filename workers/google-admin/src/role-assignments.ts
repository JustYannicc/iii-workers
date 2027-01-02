// Who holds which admin role, across the Workspace or in one org unit.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/roleAssignments
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { refusing } from "person-approval";
import { describeContract } from "person-approval/contract";

import { administers, never } from "./asks.ts";
import { refusedLine } from "./lines/said.ts";
import { RoleId } from "./roles.ts";
import {
  account,
  ask,
  CUSTOMER,
  Done,
  Failure,
  Key,
  listed,
  Most,
  NextPage,
  OrgUnitId,
  PageToken,
  reads,
  Segment,
} from "./shared.ts";
import { describing } from "./takes.ts";

export const RoleAssignment = Schema.Struct({
  assignedTo: Schema.String,
  assigneeType: Schema.optionalKey(Schema.String),
  condition: Schema.optionalKey(Schema.String),
  orgUnitId: Schema.optionalKey(Schema.String),
  roleAssignmentId: Schema.String,
  roleId: Schema.String,
  scopeType: Schema.optionalKey(Schema.String),
});

export const listRoleAssignments = defineFunction({
  title: "List who has which admin role",
  ...reads,
  description:
    "Lists who holds which admin role: all assignments, one user's, or one role's.",
  error: Failure,
  id: "google-admin::role-assignments::list",
  input: Schema.Struct({
    account,
    include_indirect: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "With user: also the roles the user holds through groups.",
      })
    ),
    limit: Schema.optionalKey(Most(200)),
    page_token: PageToken,
    role: Schema.optionalKey(RoleId),
    user: Schema.optionalKey(Key),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    role_assignments: Schema.Array(RoleAssignment),
  }),
});

export const getRoleAssignment = defineFunction({
  title: "Show who holds an admin role",
  ...reads,
  description: "Reads one role assignment.",
  error: Failure,
  id: "google-admin::role-assignments::get",
  input: Schema.Struct({ account, role_assignment: Segment }),
  output: RoleAssignment,
});

export const createRoleAssignment = defineFunction({
  title: "Give someone an admin role",
  ...administers("google-admin::role-assignments::create", {
    capability: "giving somebody admin power",
    does: "Gives a user or group an admin role, across the Workspace or in one org unit.",
    instead: "Account > Admin roles > the role > Admins",
  }),
  input: Schema.Struct({
    account,
    assigned_to: Schema.String.annotate({
      description: "The user's or group's id (not its address).",
    }),
    condition: Schema.optionalKey(Schema.String),
    org_unit_id: Schema.optionalKey(OrgUnitId),
    role: RoleId,
    scope: Schema.Literals(["CUSTOMER", "ORG_UNIT"]),
  }).check(
    Schema.makeFilter(
      (given) =>
        (given.scope === "ORG_UNIT") === (given.org_unit_id !== undefined) ||
        "Give org_unit_id exactly when scope is ORG_UNIT."
    )
  ),
  output: RoleAssignment,
});
export const describeCreateRoleAssignment =
  describeContract(createRoleAssignment);

export const deleteRoleAssignment = defineFunction({
  title: "Take an admin role away",
  ...administers("google-admin::role-assignments::delete", {
    capability: "taking admin power from somebody",
    does: "Takes an admin role away.",
    instead: "Account > Admin roles > the role > Admins",
  }),
  input: Schema.Struct({ account, role_assignment: Segment }),
  output: Done,
});
export const describeDeleteRoleAssignment =
  describeContract(deleteRoleAssignment);

const ASSIGNMENTS = `${CUSTOMER}/roleassignments`;

export const roleAssignments = serve(
  implement(listRoleAssignments, (input) =>
    ask(
      {
        account: input.account,
        path: ASSIGNMENTS,
        query: {
          includeIndirectRoleAssignments: input.include_indirect,
          maxResults: input.limit,
          pageToken: input.page_token,
          roleId: input.role,
          userKey: input.user,
        },
      },
      Schema.Struct({
        items: Schema.optionalKey(Schema.Array(RoleAssignment)),
        nextPageToken: Schema.optionalKey(Schema.String),
      })
    ).pipe(
      Effect.flatMap((answer) =>
        listed("role_assignments", answer.items, answer.nextPageToken)
      )
    )
  ),
  implement(getRoleAssignment, (input) =>
    ask(
      {
        account: input.account,
        params: { role_assignment: input.role_assignment },
        path: `${ASSIGNMENTS}/{role_assignment}`,
      },
      RoleAssignment
    )
  ),
  implement(
    createRoleAssignment,
    refusing(createRoleAssignment, () => never(createRoleAssignment))
  ),
  implement(
    deleteRoleAssignment,
    refusing(deleteRoleAssignment, () => never(deleteRoleAssignment))
  ),
  describing(
    describeCreateRoleAssignment,
    refusedLine("Give somebody an admin role")
  ),
  describing(
    describeDeleteRoleAssignment,
    refusedLine("Take an admin role from somebody")
  )
);
