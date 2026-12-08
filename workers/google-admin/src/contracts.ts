/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account that administers a Workspace; without it the
// default account is used. Every function reads.
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect";

import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

/** What any Google Admin function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

/** A user or group as the Directory API names one: its id, or its email address. */
// Never only dots: "." and ".." would be read as part of the address.
const Key = Schema.String.check(
  Schema.isPattern(/^(?!\.+$)[A-Za-z0-9._%+'-]+(?:@[A-Za-z0-9.-]+)?$/u)
);

const Limit = (most: number) =>
  Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })).annotate({
    description: `Most to return, 100 unless given (at most ${most}).`,
  });

const NextPage = Schema.NullOr(Schema.String).annotate({
  description:
    "Pass as page_token to read the next page; null on the last page.",
});

export const User = Schema.Struct({
  created_at: Schema.NullOr(Schema.String),
  email: Schema.String,
  id: Schema.String,
  is_admin: Schema.Boolean,
  last_login_at: Schema.NullOr(
    Schema.String.annotate({
      description:
        "When the user last signed in; null if never (Google says 1970-01-01).",
    })
  ),
  name: Schema.NullOr(Schema.String),
  org_unit: Schema.NullOr(Schema.String),
  suspended: Schema.Boolean,
});
export type User = typeof User.Type;

export const Group = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  direct_members: Schema.NullOr(Schema.Int),
  email: Schema.String,
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
});
export type Group = typeof Group.Type;

export const Member = Schema.Struct({
  email: Schema.NullOr(Schema.String),
  id: Schema.String,
  role: Schema.String.annotate({ description: "OWNER, MANAGER or MEMBER." }),
  status: Schema.NullOr(Schema.String).annotate({
    description: "ACTIVE, ARCHIVED, SUSPENDED or UNDEFINED.",
  }),
  type: Schema.String.annotate({
    description: "USER, GROUP, CUSTOMER or EXTERNAL.",
  }),
});
export type Member = typeof Member.Type;

export const listUsers = defineFunction({
  ...reads,
  description:
    "Lists the users of the Workspace the account administers, by first name, optionally matching a Directory search such as name:Ada or isSuspended=true.",
  error: Failure,
  id: "google-admin::users::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(Limit(500)),
    page_token: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "A Directory search (https://developers.google.com/workspace/admin/directory/v1/guides/search-users).",
      })
    ),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    users: Schema.Array(User),
  }),
});

export const getUser = defineFunction({
  ...reads,
  description:
    "Reads one user of the Workspace the account administers, by id or email address.",
  error: Failure,
  id: "google-admin::users::get",
  input: Schema.Struct({ account, user: Key }),
  output: User,
});

export const listGroups = defineFunction({
  ...reads,
  description:
    "Lists the groups of the Workspace the account administers, or the groups one user belongs to.",
  error: Failure,
  id: "google-admin::groups::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(Limit(200)),
    page_token: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "A Directory group search, such as name:Sales* (https://developers.google.com/workspace/admin/directory/v1/guides/search-groups).",
      })
    ),
    user: Schema.optionalKey(
      Key.annotate({
        description:
          "Only the groups this user belongs to. Google searches groups only across the Workspace, so this cannot be given with query.",
      })
    ),
  }).check(
    Schema.makeFilter(
      (given) =>
        given.user === undefined ||
        given.query === undefined ||
        "Give user or query, not both: Google searches groups only across the Workspace."
    )
  ),
  output: Schema.Struct({
    groups: Schema.Array(Group),
    next_page_token: NextPage,
  }),
});

export const getGroup = defineFunction({
  ...reads,
  description:
    "Reads one group of the Workspace the account administers, by id or email address.",
  error: Failure,
  id: "google-admin::groups::get",
  input: Schema.Struct({ account, group: Key }),
  output: Group,
});

export const listMembers = defineFunction({
  ...reads,
  description:
    "Lists the members of one group: who, their role in it, and whether they are a user or a group.",
  error: Failure,
  id: "google-admin::members::list",
  input: Schema.Struct({
    account,
    group: Key,
    limit: Schema.optionalKey(Limit(200)),
    page_token: Schema.optionalKey(Schema.String),
    roles: Schema.optionalKey(
      Schema.Array(Schema.Literals(["OWNER", "MANAGER", "MEMBER"])).annotate({
        description: "Only members with one of these roles.",
      })
    ),
  }),
  output: Schema.Struct({
    members: Schema.Array(Member),
    next_page_token: NextPage,
  }),
});
