/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Users: read, create, change, delete and restore them, make them admins, sign them out, and
// invite guests. https://developers.google.com/workspace/admin/directory/reference/rest/v1/users
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  ask,
  below,
  counted,
  DIRECTORY,
  Done,
  Failure,
  Json,
  Key,
  Limit,
  MY_CUSTOMER,
  NextPage,
  PAGE,
  reads,
  Segment,
  writes,
} from "./shared.ts";
import type { Where } from "./shared.ts";

// Google's way of saying "never signed in".
const NEVER = "1970-01-01T00:00:00.000Z";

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

// The parts of Google's User this worker reads.
const GoogleUser = Schema.Struct({
  creationTime: Schema.optionalKey(Schema.String),
  id: Schema.String,
  isAdmin: Schema.optionalKey(Schema.Boolean),
  lastLoginTime: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(
    Schema.Struct({ fullName: Schema.optionalKey(Schema.String) })
  ),
  orgUnitPath: Schema.optionalKey(Schema.String),
  primaryEmail: Schema.String,
  suspended: Schema.optionalKey(Schema.Boolean),
});
const UserPage = Schema.Struct({
  nextPageToken: Schema.optionalKey(Schema.String),
  users: Schema.optionalKey(Schema.Array(GoogleUser)),
});

export const user = (found: typeof GoogleUser.Type): User => ({
  created_at: found.creationTime ?? null,
  email: found.primaryEmail,
  id: found.id,
  is_admin: found.isAdmin ?? false,
  last_login_at:
    found.lastLoginTime === undefined || found.lastLoginTime === NEVER
      ? null
      : found.lastLoginTime,
  name: found.name?.fullName ?? null,
  org_unit: found.orgUnitPath ?? null,
  suspended: found.suspended ?? false,
});

// The fields a person sets on a user, in Google's names.
const userFields = {
  archived: Schema.optionalKey(Schema.Boolean),
  changePasswordAtNextLogin: Schema.optionalKey(Schema.Boolean),
  customSchemas: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Record(Schema.String, Json)).annotate({
      description:
        "Values of custom schema fields, by schema name then field name.",
    })
  ),
  includeInGlobalAddressList: Schema.optionalKey(Schema.Boolean),
  orgUnitPath: Schema.optionalKey(Schema.String),
  recoveryEmail: Schema.optionalKey(Schema.String),
  recoveryPhone: Schema.optionalKey(
    Schema.String.annotate({
      description: "In E.164 form, such as +15555550100.",
    })
  ),
  suspended: Schema.optionalKey(Schema.Boolean),
};
const Name = Schema.Struct({
  familyName: Schema.String,
  givenName: Schema.String,
});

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
    show_deleted: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Only users deleted in the last 20 days, whose ids users::undelete takes.",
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

export const createUser = defineFunction({
  ...writes,
  description:
    "Creates a user in the Workspace the account administers, with a first password: the one the person gives on connect's Accounts page under the account (8 to 100 characters), which connect puts in this request and forgets after it. Until it is given it fails with RequestRefused saying so.",
  error: Failure,
  id: "google-admin::users::create",
  input: Schema.Struct({
    account,
    user: Schema.Struct({
      ...userFields,
      name: Name,
      primaryEmail: Schema.String,
    }),
  }),
  output: User,
});

export const updateUser = defineFunction({
  ...writes,
  description:
    "Changes a user: name, primary address, password, org unit, suspension, recovery details or custom fields. Fields left out stay as they are. A new password is the one the person gives on connect's Accounts page under the account, sent with set_password and forgotten after.",
  error: Failure,
  id: "google-admin::users::update",
  input: Schema.Struct({
    account,
    changes: Schema.Struct({
      ...userFields,
      name: Schema.optionalKey(Name),
      primaryEmail: Schema.optionalKey(Schema.String),
    }),
    set_password: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Give the user the password the person gave on connect's Accounts page; false unless given.",
      })
    ),
    user: Key,
  }),
  output: User,
});

export const deleteUser = defineFunction({
  ...writes,
  description:
    "Deletes a user. For 20 days users::undelete can bring them back; after that it is permanent.",
  error: Failure,
  id: "google-admin::users::delete",
  input: Schema.Struct({ account, user: Key }),
  output: Done,
});

export const undeleteUser = defineFunction({
  ...writes,
  description:
    "Restores a user deleted in the last 20 days, by the id users::list with show_deleted gives.",
  error: Failure,
  id: "google-admin::users::undelete",
  input: Schema.Struct({
    account,
    org_unit: Schema.optionalKey(
      Schema.String.annotate({
        description: "The org unit to restore into, such as /Sales.",
      })
    ),
    user: Segment,
  }),
  output: Done,
});

export const makeAdmin = defineFunction({
  ...writes,
  description:
    "Makes a user a super administrator of the Workspace, or takes that away.",
  error: Failure,
  id: "google-admin::users::make-admin",
  input: Schema.Struct({ account, admin: Schema.Boolean, user: Key }),
  output: Done,
});

export const signOut = defineFunction({
  ...writes,
  description:
    "Signs a user out of every web and device session and resets their sign-in cookies.",
  error: Failure,
  id: "google-admin::users::sign-out",
  input: Schema.Struct({ account, user: Key }),
  output: Done,
});

export const createGuest = defineFunction({
  ...writes,
  description:
    "Creates a guest user for someone outside the Workspace, by their own email address.",
  error: Failure,
  id: "google-admin::users::create-guest",
  input: Schema.Struct({ account, email: Schema.String }),
  output: User,
});

const listUsersLive = implement(listUsers, (input) =>
  Effect.gen(function* list() {
    const answer = yield* ask(
      {
        account: input.account,
        path: `${DIRECTORY}/users`,
        query: {
          customer: MY_CUSTOMER,
          maxResults: input.limit ?? PAGE,
          orderBy: "givenName",
          pageToken: input.page_token,
          query: input.query,
          showDeleted: input.show_deleted,
        },
      },
      UserPage
    );
    const users = (answer.users ?? []).map(user);
    yield* counted(users.length);
    return { next_page_token: answer.nextPageToken ?? null, users };
  })
);

/** Where the user's password goes: connect puts in what the person gave. */
const PASSWORD = { $input: "user-password" } as const;

const one = (key: string): Where => ({
  params: { key },
  path: `${DIRECTORY}/users/{key}`,
});

export const users = serve(
  listUsersLive,
  implement(getUser, (input) =>
    ask({ account: input.account, ...one(input.user) }, GoogleUser).pipe(
      Effect.map(user)
    )
  ),
  implement(createUser, (input) =>
    ask(
      {
        account: input.account,
        // connect fills {"$input"} with what the person gave; the password never comes here.
        body: { ...input.user, password: PASSWORD },
        method: "POST",
        path: `${DIRECTORY}/users`,
      },
      GoogleUser
    ).pipe(Effect.map(user))
  ),
  implement(updateUser, (input) =>
    ask(
      {
        account: input.account,
        body:
          input.set_password === true
            ? { ...input.changes, password: PASSWORD }
            : input.changes,
        method: "PATCH",
        ...one(input.user),
      },
      GoogleUser
    ).pipe(Effect.map(user))
  ),
  implement(deleteUser, (input) =>
    act({ account: input.account, method: "DELETE", ...one(input.user) })
  ),
  implement(undeleteUser, (input) =>
    act({
      account: input.account,
      body: input.org_unit === undefined ? {} : { orgUnitPath: input.org_unit },
      ...below(one(input.user), "/undelete"),
    })
  ),
  implement(makeAdmin, (input) =>
    act({
      account: input.account,
      body: { status: input.admin },
      ...below(one(input.user), "/makeAdmin"),
    })
  ),
  implement(signOut, (input) =>
    act({ account: input.account, ...below(one(input.user), "/signOut") })
  ),
  implement(createGuest, (input) =>
    ask(
      {
        account: input.account,
        body: { primaryGuestEmail: input.email },
        method: "POST",
        path: `${DIRECTORY}/users:createGuest`,
      },
      GoogleUser
    ).pipe(Effect.map(user))
  )
);
