/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Admin roles and the privileges they are made of.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/roles and …/privileges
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
  listed,
  Most,
  NextPage,
  PageToken,
  reads,
  Segment,
  writes,
} from "./shared.ts";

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
  ...reads,
  description: "Reads one admin role and its privileges.",
  error: Failure,
  id: "google-admin::roles::get",
  input: Schema.Struct({ account, role: RoleId }),
  output: Role,
});

export const createRole = defineFunction({
  ...writes,
  description: "Creates a custom admin role from privileges.",
  error: Failure,
  id: "google-admin::roles::create",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    name: Schema.String,
    privileges: Privileges,
  }),
  output: Role,
});

export const updateRole = defineFunction({
  ...writes,
  description:
    "Changes a custom role's name, description or privileges (privileges given replace the old).",
  error: Failure,
  id: "google-admin::roles::update",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    privileges: Schema.optionalKey(Privileges),
    role: RoleId,
  }),
  output: Role,
});

export const deleteRole = defineFunction({
  ...writes,
  description: "Deletes a custom admin role.",
  error: Failure,
  id: "google-admin::roles::delete",
  input: Schema.Struct({ account, role: RoleId }),
  output: Done,
});

export const listPrivileges = defineFunction({
  ...reads,
  description: "Lists every privilege an admin role can be built from.",
  error: Failure,
  id: "google-admin::privileges::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ privileges: Schema.Array(Privilege) }),
});

const ROLES = `${CUSTOMER}/roles`;

const roleBody = (input: {
  readonly description?: string;
  readonly name?: string;
  readonly privileges?: typeof Privileges.Type;
}) => ({
  ...(input.description === undefined
    ? {}
    : { roleDescription: input.description }),
  ...(input.name === undefined ? {} : { roleName: input.name }),
  ...(input.privileges === undefined
    ? {}
    : { rolePrivileges: input.privileges }),
});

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
  implement(createRole, (input) =>
    ask(
      {
        account: input.account,
        body: roleBody(input),
        method: "POST",
        path: ROLES,
      },
      Role
    )
  ),
  implement(updateRole, (input) =>
    ask(
      {
        account: input.account,
        body: roleBody(input),
        method: "PATCH",
        params: { role: input.role },
        path: `${ROLES}/{role}`,
      },
      Role
    )
  ),
  implement(deleteRole, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      params: { role: input.role },
      path: `${ROLES}/{role}`,
    })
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
  )
);
