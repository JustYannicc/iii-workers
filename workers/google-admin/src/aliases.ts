// The other addresses a user or a group receives mail at.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/users.aliases and
// …/groups.aliases
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import { asks, showsWhole } from "./asks.ts";
import { addGroupAliasLine, removeGroupAliasLine } from "./lines/groups.ts";
import { addUserAliasLine, removeUserAliasLine } from "./lines/people.ts";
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
} from "./shared.ts";
import type { Where } from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import { Address, onGroup, onUser, theGroup, theUser } from "./there.ts";

const GoogleAlias = Schema.Struct({ alias: Schema.String });
// Google types the list's items as any; each is an Alias.
const GoogleAliases = Schema.Struct({
  aliases: Schema.optionalKey(Schema.Array(GoogleAlias)),
});
const Alias = Address.annotate({
  description: "An email address in one of the Workspace's domains.",
});
const Aliases = Schema.Struct({ aliases: Schema.Array(Schema.String) });

export const listUserAliases = defineFunction({
  title: "List a user's other addresses",
  ...reads,
  description: "Lists a user's aliases: other addresses that deliver to them.",
  error: Failure,
  id: "google-admin::users::aliases::list",
  input: Schema.Struct({ account, user: Key }),
  output: Aliases,
});

export const addUserAlias = defineFunction({
  title: "Add another address for a user",
  ...asks(
    "google-admin::users::aliases::add",
    "Adds an alias to a user: another address that delivers to them."
  ),
  input: Schema.Struct({ account, alias: Alias, ...onUser }).check(
    showsWhole(addUserAliasLine)
  ),
  output: GoogleAlias,
});
export const describeAddUserAlias = describeContract(addUserAlias);

export const removeUserAlias = defineFunction({
  title: "Remove a user's other address",
  ...asks(
    "google-admin::users::aliases::remove",
    "Removes an alias from a user; mail to it stops arriving."
  ),
  input: Schema.Struct({ account, alias: Alias, ...onUser }).check(
    showsWhole(removeUserAliasLine)
  ),
  output: Done,
});
export const describeRemoveUserAlias = describeContract(removeUserAlias);

export const listGroupAliases = defineFunction({
  title: "List a group's other addresses",
  ...reads,
  description: "Lists a group's aliases: other addresses that deliver to it.",
  error: Failure,
  id: "google-admin::groups::aliases::list",
  input: Schema.Struct({ account, group: Key }),
  output: Aliases,
});

export const addGroupAlias = defineFunction({
  title: "Add another address for a group",
  ...asks(
    "google-admin::groups::aliases::add",
    "Adds an alias to a group: another address that delivers to it."
  ),
  input: Schema.Struct({ account, alias: Alias, ...onGroup }).check(
    showsWhole(addGroupAliasLine)
  ),
  output: GoogleAlias,
});
export const describeAddGroupAlias = describeContract(addGroupAlias);

export const removeGroupAlias = defineFunction({
  title: "Remove a group's other address",
  ...asks(
    "google-admin::groups::aliases::remove",
    "Removes an alias from a group; mail to it stops arriving."
  ),
  input: Schema.Struct({ account, alias: Alias, ...onGroup }).check(
    showsWhole(removeGroupAliasLine)
  ),
  output: Done,
});
export const describeRemoveGroupAlias = describeContract(removeGroupAlias);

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
    Effect.gen(function* add() {
      yield* requirePersonApproval(addUserAlias);
      yield* takesAll(addUserAlias, input);
      const { found } = yield* theUser(input);
      return yield* added(input.account, of("users", found.id), input.alias);
    })
  ),
  implement(removeUserAlias, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(removeUserAlias);
      yield* takesAll(removeUserAlias, input);
      const { found } = yield* theUser(input);
      return yield* act({
        account: input.account,
        method: "DELETE",
        ...below(of("users", found.id), "/{alias}", { alias: input.alias }),
      });
    })
  ),
  implement(listGroupAliases, (input) =>
    listed(input.account, of("groups", input.group))
  ),
  implement(addGroupAlias, (input) =>
    Effect.gen(function* add() {
      yield* requirePersonApproval(addGroupAlias);
      yield* takesAll(addGroupAlias, input);
      const { found } = yield* theGroup(input);
      return yield* added(input.account, of("groups", found.id), input.alias);
    })
  ),
  implement(removeGroupAlias, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(removeGroupAlias);
      yield* takesAll(removeGroupAlias, input);
      const { found } = yield* theGroup(input);
      return yield* act({
        account: input.account,
        method: "DELETE",
        ...below(of("groups", found.id), "/{alias}", { alias: input.alias }),
      });
    })
  ),
  describing(describeAddUserAlias, addUserAliasLine),
  describing(describeRemoveUserAlias, removeUserAliasLine),
  describing(describeAddGroupAlias, addGroupAliasLine),
  describing(describeRemoveGroupAlias, removeGroupAliasLine)
);
