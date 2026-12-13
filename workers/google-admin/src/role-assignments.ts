// Who holds which admin role, across the Workspace or in one org unit.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/roleAssignments
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import { RoleId } from "./roles.ts";
import {
  account,
  act,
  ask,
  bareId,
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
  writes,
} from "./shared.ts";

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
  ...reads,
  description: "Reads one role assignment.",
  error: Failure,
  id: "google-admin::role-assignments::get",
  input: Schema.Struct({ account, role_assignment: Segment }),
  output: RoleAssignment,
});

export const createRoleAssignment = defineFunction({
  ...writes,
  description:
    "Gives a user or group an admin role, across the Workspace or in one org unit.",
  error: Failure,
  id: "google-admin::role-assignments::create",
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

export const deleteRoleAssignment = defineFunction({
  ...writes,
  description: "Takes an admin role away: deletes the assignment.",
  error: Failure,
  id: "google-admin::role-assignments::delete",
  input: Schema.Struct({ account, role_assignment: Segment }),
  output: Done,
});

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
  implement(createRoleAssignment, (input) =>
    ask(
      {
        account: input.account,
        body: {
          assignedTo: input.assigned_to,
          roleId: input.role,
          scopeType: input.scope,
          ...(input.org_unit_id === undefined
            ? {}
            : { orgUnitId: bareId(input.org_unit_id) }),
          ...(input.condition === undefined
            ? {}
            : { condition: input.condition }),
        },
        method: "POST",
        path: ASSIGNMENTS,
      },
      RoleAssignment
    )
  ),
  implement(deleteRoleAssignment, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      params: { role_assignment: input.role_assignment },
      path: `${ASSIGNMENTS}/{role_assignment}`,
    })
  )
);
