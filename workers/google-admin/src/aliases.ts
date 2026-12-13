// The other addresses a user or a group receives mail at.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/users.aliases and
// …/groups.aliases
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  all,
  ask,
  below,
  DIRECTORY,
  Done,
  Failure,
  Key,
  reads,
  writes,
} from "./shared.ts";
import type { Where } from "./shared.ts";

const GoogleAlias = Schema.Struct({ alias: Schema.String });
// Google types the list's items as any; each is an Alias.
const GoogleAliases = Schema.Struct({
  aliases: Schema.optionalKey(Schema.Array(GoogleAlias)),
});
const Alias = Key.annotate({
  description: "An email address in one of the Workspace's domains.",
});
const Aliases = Schema.Struct({ aliases: Schema.Array(Schema.String) });

export const listUserAliases = defineFunction({
  ...reads,
  description: "Lists a user's aliases: other addresses that deliver to them.",
  error: Failure,
  id: "google-admin::users::aliases::list",
  input: Schema.Struct({ account, user: Key }),
  output: Aliases,
});

export const addUserAlias = defineFunction({
  ...writes,
  description:
    "Adds an alias to a user: another address that delivers to them.",
  error: Failure,
  id: "google-admin::users::aliases::add",
  input: Schema.Struct({ account, alias: Alias, user: Key }),
  output: GoogleAlias,
});

export const removeUserAlias = defineFunction({
  ...writes,
  description: "Removes an alias from a user; mail to it stops arriving.",
  error: Failure,
  id: "google-admin::users::aliases::remove",
  input: Schema.Struct({ account, alias: Alias, user: Key }),
  output: Done,
});

export const listGroupAliases = defineFunction({
  ...reads,
  description: "Lists a group's aliases: other addresses that deliver to it.",
  error: Failure,
  id: "google-admin::groups::aliases::list",
  input: Schema.Struct({ account, group: Key }),
  output: Aliases,
});

export const addGroupAlias = defineFunction({
  ...writes,
  description: "Adds an alias to a group: another address that delivers to it.",
  error: Failure,
  id: "google-admin::groups::aliases::add",
  input: Schema.Struct({ account, alias: Alias, group: Key }),
  output: GoogleAlias,
});

export const removeGroupAlias = defineFunction({
  ...writes,
  description: "Removes an alias from a group; mail to it stops arriving.",
  error: Failure,
  id: "google-admin::groups::aliases::remove",
  input: Schema.Struct({ account, alias: Alias, group: Key }),
  output: Done,
});

const of = (owner: "users" | "groups", key: string): Where => ({
  params: { key, owner },
  path: `${DIRECTORY}/{owner}/{key}/aliases`,
});

const listed = (account_: string | undefined, where: Where) =>
  ask({ account: account_, ...where }, GoogleAliases).pipe(
    Effect.flatMap((answer) =>
      all(
        "aliases",
        (answer.aliases ?? []).map((each) => each.alias)
      )
    )
  );

const added = (account_: string | undefined, where: Where, alias: string) =>
  ask(
    { account: account_, body: { alias }, method: "POST", ...where },
    GoogleAlias
  );

export const aliases = serve(
  implement(listUserAliases, (input) =>
    listed(input.account, of("users", input.user))
  ),
  implement(addUserAlias, (input) =>
    added(input.account, of("users", input.user), input.alias)
  ),
  implement(removeUserAlias, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      ...below(of("users", input.user), "/{alias}", { alias: input.alias }),
    })
  ),
  implement(listGroupAliases, (input) =>
    listed(input.account, of("groups", input.group))
  ),
  implement(addGroupAlias, (input) =>
    added(input.account, of("groups", input.group), input.alias)
  ),
  implement(removeGroupAlias, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      ...below(of("groups", input.group), "/{alias}", { alias: input.alias }),
    })
  )
);
