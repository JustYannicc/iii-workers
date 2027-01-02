/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Admin roles and the privileges they are made of.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/roles and …/privileges
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { refusing } from "person-approval";
import { describeContract } from "person-approval/contract";

import { administers, goneFrom, never, saysWhatGoes } from "./asks.ts";
import { refusedLine } from "./lines/said.ts";
import {
  account,
  all,
  ask,
  CUSTOMER,
  Done,
  Failure,
  listed,
  Most,
  NextPage,
  PageToken,
  reads,
  Segment,
} from "./shared.ts";
import { describing } from "./takes.ts";

const RolePrivilege = Schema.Struct({
  privilegeName: Schema.String,
  serviceId: Schema.String,
});

export const Role = Schema.Struct({
  isSuperAdminRole: Schema.optionalKey(Schema.Boolean),
  isSystemRole: Schema.optionalKey(Schema.Boolean),
  roleDescription: Schema.optionalKey(Schema.String),
  roleId: Schema.String,
  roleName: Schema.String,
  rolePrivileges: Schema.optionalKey(Schema.Array(RolePrivilege)),
});

// Google's privilege tree, flattened with each privilege's parent.
const GooglePrivilegeFields = {
  isOuScopable: Schema.optionalKey(Schema.Boolean),
  privilegeName: Schema.String,
  serviceId: Schema.String,
  serviceName: Schema.optionalKey(Schema.String),
};
interface GooglePrivilege {
  readonly isOuScopable?: boolean;
  readonly privilegeName: string;
  readonly serviceId: string;
  readonly serviceName?: string;
  readonly childPrivileges?: readonly GooglePrivilege[];
}
const GooglePrivilege: Schema.Codec<GooglePrivilege> = Schema.Struct({
  ...GooglePrivilegeFields,
  childPrivileges: Schema.optionalKey(
    Schema.Array(
      Schema.suspend((): Schema.Codec<GooglePrivilege> => GooglePrivilege)
    )
  ),
});
const flat = (
  { childPrivileges, ...privilege }: GooglePrivilege,
  parent: string | null
): (typeof Privilege.Type)[] => [
  { ...privilege, parent },
  ...(childPrivileges ?? []).flatMap((child) =>
    flat(child, privilege.privilegeName)
  ),
];
const Privilege = Schema.Struct({
  ...GooglePrivilegeFields,
  parent: Schema.NullOr(Schema.String).annotate({
    description: "The privilege this one sits under, if any.",
  }),
});

export const RoleId = Segment.annotate({
  description: "A role's id, as roles::list gives.",
});
const Privileges = Schema.Array(RolePrivilege).annotate({
  description: "Privileges by name and service id, as privileges::list gives.",
});

export const listRoles = defineFunction({
  title: "List admin roles",
  ...reads,
  description: "Lists the Workspace's admin roles, built-in and custom.",
  error: Failure,
  id: "google-admin::roles::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(Most(100)),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    roles: Schema.Array(Role),
  }),
});

export const getRole = defineFunction({
  title: "Show an admin role",
  ...reads,
  description: "Reads one admin role and its privileges.",
  error: Failure,
  id: "google-admin::roles::get",
  input: Schema.Struct({ account, role: RoleId }),
  output: Role,
});

export const createRole = defineFunction({
  title: "Create an admin role",
  ...administers("google-admin::roles::create", {
    capability:
      "a new admin role, which can carry any power over the Workspace",
    does: "Creates a custom admin role from privileges.",
    instead: "Account > Admin roles",
  }),
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    name: Schema.String,
    privileges: Privileges,
  }),
  output: Role,
});
export const describeCreateRole = describeContract(createRole);

export const updateRole = defineFunction({
  title: "Change an admin role",
  ...administers("google-admin::roles::update", {
    capability:
      "changing an admin role, for everybody who holds it, where a privilege that is left out is taken from them",
    does: "Changes a custom role's name, description or privileges. Google takes privileges as the whole list, so privileges_gone names each that is left out, which everybody who holds the role loses.",
    instead: "Account > Admin roles",
  }),
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    privileges: Schema.optionalKey(Privileges),
    privileges_gone: Schema.optionalKey(
      Schema.Array(RolePrivilege).annotate({
        description: goneFrom("privileges", "the role's privileges"),
      })
    ),
    role: RoleId,
  }).check(
    saysWhatGoes(
      ({ privileges, privileges_gone }) => ({
        given: privileges,
        gone: privileges_gone,
      }),
      "privileges and privileges_gone"
    )
  ),
  output: Role,
});
export const describeUpdateRole = describeContract(updateRole);

export const deleteRole = defineFunction({
  title: "Delete an admin role",
  ...administers("google-admin::roles::delete", {
    capability: "deleting an admin role, for everybody who holds it",
    does: "Deletes a custom admin role.",
    instead: "Account > Admin roles",
  }),
  input: Schema.Struct({ account, role: RoleId }),
  output: Done,
});
export const describeDeleteRole = describeContract(deleteRole);

export const listPrivileges = defineFunction({
  title: "List admin privileges",
  ...reads,
  description: "Lists every privilege an admin role can be built from.",
  error: Failure,
  id: "google-admin::privileges::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ privileges: Schema.Array(Privilege) }),
});

const ROLES = `${CUSTOMER}/roles`;

export const roles = serve(
  implement(listRoles, (input) =>
    ask(
      {
        account: input.account,
        path: ROLES,
        query: { maxResults: input.limit, pageToken: input.page_token },
      },
      Schema.Struct({
        items: Schema.optionalKey(Schema.Array(Role)),
        nextPageToken: Schema.optionalKey(Schema.String),
      })
    ).pipe(
      Effect.flatMap((answer) =>
        listed("roles", answer.items, answer.nextPageToken)
      )
    )
  ),
  implement(getRole, (input) =>
    ask(
      {
        account: input.account,
        params: { role: input.role },
        path: `${ROLES}/{role}`,
      },
      Role
    )
  ),
  implement(
    createRole,
    refusing(createRole, () => never(createRole))
  ),
  implement(
    updateRole,
    refusing(updateRole, () => never(updateRole))
  ),
  implement(
    deleteRole,
    refusing(deleteRole, () => never(deleteRole))
  ),
  implement(listPrivileges, (input) =>
    ask(
      { account: input.account, path: `${ROLES}/ALL/privileges` },
      Schema.Struct({
        items: Schema.optionalKey(Schema.Array(GooglePrivilege)),
      })
    ).pipe(
      Effect.flatMap((answer) =>
        all(
          "privileges",
          (answer.items ?? []).flatMap((each) => flat(each, null))
        )
      )
    )
  ),
  describing(describeCreateRole, refusedLine("Make an admin role")),
  describing(
    describeUpdateRole,
    refusedLine("Change what an admin role may do")
  ),
  describing(describeDeleteRole, refusedLine("Delete an admin role"))
);
