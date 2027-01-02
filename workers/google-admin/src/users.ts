/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Users: read, create, change, delete and restore them, make them admins, sign them out, and
// invite guests. https://developers.google.com/workspace/admin/directory/reference/rest/v1/users
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import {
  administers,
  asks,
  Before,
  changesSomething,
  HANDS_BACK,
  heldTo,
  never,
  OwnAccount,
  readNow,
  SendFailure,
  showsWhole,
  spends,
} from "./asks.ts";
import {
  customOf,
  CustomValues,
  keptValues,
  orOnlyNewValues,
  saysWhichValuesGo,
  ValuesGone,
  ValuesNew,
  valuesOf,
} from "./custom-values.ts";
import {
  createGuestLine,
  createUserLine,
  deleteUserLine,
  setArchivedLine,
  signOutLine,
  undeleteUserLine,
  updateUserLine,
} from "./lines/people.ts";
import { refusedLine } from "./lines/said.ts";
import { OrgUnitPlace } from "./org-units.ts";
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
  Phone,
  reads,
  Segment,
} from "./shared.ts";
import type { Where } from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import {
  Address,
  AdminNow,
  adminNow,
  isSame,
  notOwnAccount,
  onUser,
  replaced,
  theUser,
} from "./there.ts";
import type { OnUser } from "./there.ts";

// Google's way of saying "never signed in".
const NEVER = "1970-01-01T00:00:00.000Z";

export const User = Schema.Struct({
  created_at: Schema.NullOr(Schema.String),
  email: Schema.String,
  id: Schema.String,
  is_admin: Schema.NullOr(Schema.Boolean).annotate({
    description:
      "Whether they are a super administrator; null when Google does not say, as of one who is deleted.",
  }),
  is_delegated_admin: Schema.NullOr(Schema.Boolean).annotate({
    description:
      "Holds an admin role other than super administrator; null when Google does not say.",
  }),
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
  isDelegatedAdmin: Schema.optionalKey(Schema.Boolean),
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
  is_admin: found.isAdmin ?? null,
  is_delegated_admin: found.isDelegatedAdmin ?? null,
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
  changePasswordAtNextLogin: Schema.optionalKey(Schema.Boolean),
  customSchemas: Schema.optionalKey(CustomValues),
  includeInGlobalAddressList: Schema.optionalKey(Schema.Boolean),
  orgUnitPath: Schema.optionalKey(OrgUnitPlace),
  suspended: Schema.optionalKey(Schema.Boolean),
};
// How they get back in when they cannot sign in: only of an account that is new.
const recovery = {
  recoveryEmail: Schema.optionalKey(Schema.String),
  recoveryPhone: Schema.optionalKey(Phone),
};
const Name = Schema.Struct({
  familyName: Schema.String,
  givenName: Schema.String,
});

export const listUsers = defineFunction({
  title: "List users",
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
  title: "Show a user",
  ...reads,
  description:
    "Reads one user of the Workspace the account administers, by id or email address. With with_custom_fields it answers the values of the Workspace's own fields too, which can be personal.",
  error: Failure,
  id: "google-admin::users::get",
  input: Schema.Struct({
    account,
    user: Key,
    with_custom_fields: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Also answers custom_fields: what the user has in the fields the Workspace added itself, such as an employee number or a home address, those only administrators and the person can read included. Ask for it only when it is needed; google-admin::users::update needs it to change one that has several values.",
      })
    ),
  }),
  output: Schema.Struct({
    ...User.fields,
    custom_fields: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Record(Schema.String, Json)).annotate(
        {
          description:
            "The custom fields the user has a value in, by schema name then field name, as Google has them: a field with several values is a list of objects. Only with with_custom_fields.",
        }
      )
    ),
  }),
});

export const createUser = defineFunction({
  title: "Create a user",
  ...spends(
    "google-admin::users::create",
    "Creates a user in the Workspace the account administers, with a first password: the one the person gives on the Connections page under the account (8 to 100 characters), which connect puts in this request and forgets after it. Until it is given it fails with RequestRefused saying so. Without orgUnitPath Google puts them in the top org unit. It may cost a licence every month."
  ),
  input: Schema.Struct({
    account,
    user: Schema.Struct({
      ...userFields,
      ...recovery,
      name: Name,
      primaryEmail: Address,
    }),
  }).check(showsWhole(createUserLine)),
  output: User,
});
export const describeCreateUser = describeContract(createUser);

export const updateUser = defineFunction({
  title: "Change a user",
  ...asks(
    "google-admin::users::update",
    `Changes a user: name, primary address, org unit, suspension, directory entry or custom fields. Fields left out stay as they are, custom ones too. A custom field with several values is given as the whole list: every value that stays is in it, and keeps its type unless one is given, and values_gone names the others, as google-admin::users::get with with_custom_fields reads them; so it does when a field is emptied with null. ${HANDS_BACK} With another name, Google says, they get a new ChromeOS profile and lose the old one with what is saved in it. Another org unit brings its services and settings and, where it licenses automatically, another licence, which can cost another price. Another primary address is what they sign in with then, and the old one stays an alias; Google says they lose their ChromeOS profile with what is saved in it, their Android work profile and the data of some apps. A suspended user cannot sign in, gets no new mail or invitations, and costs the same as before. The account the call is made with cannot be suspended. Archiving is google-admin::users::set-archived, since it can cost money. Another person's password and recovery details are not among these: google-admin::users::set-sign-in says why.`
  ),
  error: Schema.Union([SendFailure, OwnAccount]),
  input: Schema.Struct({
    account,
    ...onUser,
    admin_now: AdminNow,
    changes: Schema.Struct({
      ...userFields,
      name: Schema.optionalKey(Name),
      primaryEmail: Schema.optionalKey(Address),
    }),
    values_gone: Schema.optionalKey(ValuesGone),
    values_new: Schema.optionalKey(ValuesNew),
  }).check(
    showsWhole(updateUserLine, orOnlyNewValues),
    saysWhichValuesGo,
    changesSomething(({ changes }) => changes)
  ),
  output: Schema.Struct({ ...User.fields, before: Before }),
});
export const describeUpdateUser = describeContract(updateUser);

export const setArchived = defineFunction({
  title: "Archive or unarchive a user",
  ...spends(
    "google-admin::users::set-archived",
    `Archives a user, or brings them back. An archived user cannot sign in and gets no new mail; what they have stays. Archiving takes an Archived User licence, which on a flexible plan is added by itself and costs money every month from then on. Bringing them back needs a free licence of their edition, which an administrator then assigns by hand in the Admin console and which may cost money too; they are as they were before, suspended if they were. ${HANDS_BACK} The account the call is made with cannot be archived.`
  ),
  error: Schema.Union([SendFailure, OwnAccount]),
  input: Schema.Struct({
    account,
    ...onUser,
    admin_now: AdminNow,
    archived: Schema.Boolean.annotate({
      description: "true archives them, false brings them back.",
    }),
  }).check(showsWhole(setArchivedLine)),
  output: Schema.Struct({ ...User.fields, before: Before }),
});
export const describeSetArchived = describeContract(setArchived);

export const setSignIn = defineFunction({
  title: "Change how a user signs in",
  ...administers("google-admin::users::set-sign-in", {
    capability:
      "how somebody else signs in: their password, recovery address or recovery phone",
    does: "Gives a user another password, or another recovery address or phone.",
    instead: "Directory > Users > the user > Reset password, or Security",
  }),
  input: Schema.Struct({
    account,
    ...recovery,
    new_password: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description: "Another password. It is never an argument.",
      })
    ),
    user: Address,
  }),
  output: Done,
});
export const describeSetSignIn = describeContract(setSignIn);

export const deleteUser = defineFunction({
  title: "Delete a user",
  ...asks(
    "google-admin::users::delete",
    "Deletes a user. For 20 days google-admin::users::undelete can bring them back; after that their mail, files and calendars, those they share with others too, are gone for good unless handed over before the deletion, or after bringing them back. Google says that data only Vault's rules keep can be purged at once, and does not come back with them. The account the call is made with is refused."
  ),
  error: Schema.Union([SendFailure, OwnAccount]),
  input: Schema.Struct({ account, ...onUser, admin_now: AdminNow }).check(
    showsWhole(deleteUserLine)
  ),
  output: Done,
});
export const describeDeleteUser = describeContract(deleteUser);

export const undeleteUser = defineFunction({
  title: "Restore a deleted user",
  ...spends(
    "google-admin::users::undelete",
    "Restores a user deleted in the last 20 days, with their data and access. They come back suspended if they were, or if their data was handed over. It needs a free licence, and may cost one every month."
  ),
  input: Schema.Struct({
    account,
    admin_now: Schema.NullOr(AdminNow).annotate({
      description: readNow(
        "Whether they were an administrator, from google-admin::users::list with show_deleted: super_admin when is_admin is true, else admin when is_delegated_admin is true, no when both are false, null when either is null."
      ),
    }),
    id: Segment.annotate({
      description:
        "The deleted user's id, as google-admin::users::list with show_deleted gives.",
    }),
    ...onUser,
    org_unit: Schema.optionalKey(
      OrgUnitPlace.annotate({
        description:
          "The full path of the org unit to restore into, such as /Sales. Google decides unless given.",
      })
    ),
  }).check(showsWhole(undeleteUserLine)),
  output: Done,
});
export const describeUndeleteUser = describeContract(undeleteUser);

export const makeAdmin = defineFunction({
  title: "Make someone a super admin, or stop it",
  ...administers("google-admin::users::make-admin", {
    capability: "making somebody a super administrator, or taking that away",
    does: "Makes a user a super administrator of the Workspace, or takes that away.",
    instead: "Directory > Users > the user > Admin roles and privileges",
  }),
  input: Schema.Struct({ account, admin: Schema.Boolean, user: Key }),
  output: Done,
});
export const describeMakeAdmin = describeContract(makeAdmin);

export const signOut = defineFunction({
  title: "Sign a user out everywhere",
  ...asks(
    "google-admin::users::sign-out",
    "Signs a user out of every web and device session and resets their sign-in cookies. Google says that apps such as Gmail and Drive for desktop can stay signed in."
  ),
  input: Schema.Struct({ account, ...onUser }).check(showsWhole(signOutLine)),
  output: Done,
});
export const describeSignOut = describeContract(signOut);

export const createGuest = defineFunction({
  title: "Invite a guest from outside",
  ...asks(
    "google-admin::users::create-guest",
    "Creates a guest user for someone outside the Workspace, by their own email address. Google invites them by email."
  ),
  input: Schema.Struct({ account, email: Address }).check(
    showsWhole(createGuestLine)
  ),
  output: User,
});
export const describeCreateGuest = describeContract(createGuest);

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

/** Pages of 500: more people than anybody deletes in 20 days. */
const PAGES = 20;

/** The id is a deleted user's, called what the person read. */
const isDeleted = Effect.fnUntraced(function* isDeleted({
  account: who,
  admin_now,
  id,
  name_now,
  user: address,
}: OnUser & {
  readonly admin_now: typeof AdminNow.Type | null;
  readonly id: string;
}) {
  let pageToken: string | undefined;
  for (let page = 0; page < PAGES; page += 1) {
    const answer = yield* ask(
      {
        account: who,
        path: `${DIRECTORY}/users`,
        query: {
          customer: MY_CUSTOMER,
          maxResults: 500,
          pageToken,
          showDeleted: true,
        },
      },
      UserPage
    );
    const found = answer.users?.find((each) => each.id === id);
    pageToken = answer.nextPageToken;
    if (found !== undefined || pageToken === undefined) {
      return yield* heldTo(
        "user",
        isSame(found?.primaryEmail, address) &&
          (found?.name?.fullName ?? null) === name_now &&
          (found === undefined ? null : (adminNow(found) ?? null)) === admin_now
      );
    }
  }
  yield* heldTo("user", false);
});

export const users = serve(
  listUsersLive,
  implement(getUser, (input) =>
    input.with_custom_fields === true
      ? ask(
          {
            account: input.account,
            ...one(input.user),
            query: { projection: "full" },
          },
          Schema.Struct({
            ...GoogleUser.fields,
            customSchemas: Schema.optionalKey(Json),
          })
        ).pipe(
          Effect.map(({ customSchemas = null, ...found }) => ({
            ...user(found),
            custom_fields: customOf({ customSchemas }),
          }))
        )
      : ask({ account: input.account, ...one(input.user) }, GoogleUser).pipe(
          Effect.map(user)
        )
  ),
  implement(createUser, (input) =>
    Effect.gen(function* create() {
      yield* requirePersonApproval(createUser);
      yield* takesAll(createUser, input);
      return yield* ask(
        {
          account: input.account,
          // connect fills {"$input"} with what the person gave; the password never comes here.
          body: { ...input.user, password: PASSWORD },
          method: "POST",
          path: `${DIRECTORY}/users`,
        },
        GoogleUser
      ).pipe(Effect.map(user));
    })
  ),
  implement(updateUser, (input) =>
    Effect.gen(function* update() {
      yield* requirePersonApproval(updateUser);
      yield* takesAll(updateUser, input);
      const { admin_now, changes } = input;
      const { customSchemas } = changes;
      const { found, raw } = yield* theUser(input, customSchemas !== undefined);
      yield* heldTo("user", adminNow(found) === admin_now);
      if (changes.suspended === true) {
        yield* notOwnAccount(input.account, found);
      }
      const custom = customSchemas && {
        customSchemas: yield* keptValues(
          raw,
          customSchemas,
          input.values_gone,
          input.values_new
        ),
      };
      const updated = yield* ask(
        {
          account: input.account,
          body: { ...changes, ...custom },
          method: "PATCH",
          ...one(found.id),
        },
        GoogleUser
      );
      const before = replaced(raw, Object.keys(changes));
      return {
        ...user(updated),
        before:
          customSchemas === undefined
            ? before
            : { ...before, customSchemas: valuesOf(raw, customSchemas) },
      };
    })
  ),
  implement(setArchived, (input) =>
    Effect.gen(function* archive() {
      yield* requirePersonApproval(setArchived);
      yield* takesAll(setArchived, input);
      const { found, raw } = yield* theUser(input);
      yield* heldTo("user", adminNow(found) === input.admin_now);
      if (input.archived) {
        yield* notOwnAccount(input.account, found);
      }
      const updated = yield* ask(
        {
          account: input.account,
          body: { archived: input.archived },
          method: "PATCH",
          ...one(found.id),
        },
        GoogleUser
      );
      return { ...user(updated), before: replaced(raw, ["archived"]) };
    })
  ),
  implement(deleteUser, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deleteUser);
      yield* takesAll(deleteUser, input);
      const { found } = yield* theUser(input);
      yield* heldTo("user", adminNow(found) === input.admin_now);
      yield* notOwnAccount(input.account, found);
      return yield* act({
        account: input.account,
        method: "DELETE",
        ...one(found.id),
      });
    })
  ),
  implement(undeleteUser, (input) =>
    Effect.gen(function* undelete() {
      yield* requirePersonApproval(undeleteUser);
      yield* takesAll(undeleteUser, input);
      yield* isDeleted(input);
      return yield* act({
        account: input.account,
        body:
          input.org_unit === undefined ? {} : { orgUnitPath: input.org_unit },
        ...below(one(input.id), "/undelete"),
      });
    })
  ),
  implement(
    makeAdmin,
    refusing(makeAdmin, () => never(makeAdmin))
  ),
  implement(
    setSignIn,
    refusing(setSignIn, () => never(setSignIn))
  ),
  implement(signOut, (input) =>
    Effect.gen(function* leave() {
      yield* requirePersonApproval(signOut);
      yield* takesAll(signOut, input);
      const { found } = yield* theUser(input);
      return yield* act({
        account: input.account,
        ...below(one(found.id), "/signOut"),
      });
    })
  ),
  implement(createGuest, (input) =>
    Effect.gen(function* invite() {
      yield* requirePersonApproval(createGuest);
      yield* takesAll(createGuest, input);
      return yield* ask(
        {
          account: input.account,
          body: { primaryGuestEmail: input.email },
          method: "POST",
          path: `${DIRECTORY}/users:createGuest`,
        },
        GoogleUser
      ).pipe(Effect.map(user));
    })
  ),
  describing(describeCreateUser, createUserLine),
  describing(describeUpdateUser, updateUserLine),
  describing(describeSetArchived, setArchivedLine),
  describing(describeDeleteUser, deleteUserLine),
  describing(describeUndeleteUser, undeleteUserLine),
  describing(describeSignOut, signOutLine),
  describing(describeCreateGuest, createGuestLine),
  describing(
    describeMakeAdmin,
    refusedLine("Make somebody a super administrator, or no longer")
  ),
  describing(describeSetSignIn, refusedLine("Change how somebody signs in"))
);
