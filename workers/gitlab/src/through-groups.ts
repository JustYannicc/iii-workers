// What the groups of a project give somebody in it, whatever happens to their own membership there:
// the group the project is in and those above it, and every group invited to one of them or to the project,
// with the groups invited to those. GitLab leaves out what the account may not see without a word, so
// "none" is said only where nothing can be left out, and "unknown" for all else. How GitLab lists them:
// https://gitlab.com/gitlab-org/gitlab/-/blob/master/app/finders/group_members_finder.rb
// https://gitlab.com/gitlab-org/gitlab/-/blob/master/app/finders/projects/groups_finder.rb
import { Effect, Schema } from "effect";

import { levelOf, maybe, roleOf, User, Visibility } from "./contracts.ts";
import type { ThroughGroups } from "./contracts.ts";
import {
  below,
  fixedAt,
  get,
  getPage,
  groupAt,
  projectAt,
} from "./requests.ts";
import type { At } from "./requests.ts";
import { API } from "./service.ts";

/** What of a project says who gets in. */
export const Entrance = Schema.Struct({
  namespace: Schema.Struct({ id: Schema.Int, kind: Schema.String }),
  path_with_namespace: Schema.String,
  // The invited groups the account may see, and those alone.
  shared_with_groups: maybe(
    Schema.Array(
      Schema.Struct({ group_access_level: Schema.Int, group_id: Schema.Int })
    )
  ),
  visibility: Visibility,
});

/** Somebody in a project or a group, as GitLab lists them. */
export const Listed = Schema.Struct({
  ...User.fields,
  access_level: Schema.Int,
  expires_at: maybe(Schema.String),
  member_role: maybe(Schema.Struct({ name: maybe(Schema.String) })),
  membership_state: maybe(Schema.String),
});

/** What is at an address, or null where GitLab has nothing. */
export const orNull = <A>(
  account: string | undefined,
  at: At,
  schema: Schema.Codec<A, unknown>
) =>
  get(account, at, schema).pipe(
    Effect.catchTag("ServiceRefused", (refused) =>
      refused.status === 404 ? Effect.succeed(null) : Effect.fail(refused)
    )
  );

/** Somebody in a group's own list: null when not, undefined when GitLab does not let it be read. */
const listedIn = (account: string | undefined, group: number, user: number) =>
  orNull(
    account,
    below(groupAt(String(group)), "/members/all/{user}", { user }),
    Listed
  ).pipe(
    Effect.catchTag("ServiceRefused", (refused) =>
      refused.status === 403 ? Effect.succeed(undefined) : Effect.fail(refused)
    )
  );

/**
 * Somebody among all whom a group lets in, those of the groups invited to it too: null when not. Only to
 * who is in the group does GitLab list all of them, so to anybody else it is undefined, not known.
 */
const inGroup = Effect.fnUntraced(function* inGroup(
  account: string | undefined,
  group: number,
  self: number,
  person: number
) {
  const own = yield* listedIn(account, group, self);
  return own === null || own === undefined
    ? undefined
    : yield* listedIn(account, group, person);
});

/** GitLab's own role of somebody a group lists, or undefined for one that says less than they can do. */
const plainRole = ({
  access_level,
  member_role,
  membership_state,
}: typeof Listed.Type) =>
  (member_role ?? null) === null && membership_state !== "awaiting"
    ? roleOf(access_level)
    : undefined;

/**
 * Whether a group's list has the members of private groups invited to it too. Before 17.4 a setting of
 * the instance could leave them out: https://docs.gitlab.com/api/project_members/
 */
const listsAll = (account: string | undefined) =>
  orNull(
    account,
    fixedAt(`${API}/version`),
    Schema.Struct({ version: Schema.String })
  ).pipe(
    Effect.map((found) => {
      const [major = 0, minor = 0] = (found?.version ?? "")
        .split(".")
        .map(Number);
      return major > 17 || (major === 17 && minor >= 4);
    })
  );

const Group = Schema.Struct({ full_path: Schema.String, id: Schema.Int });
/** The most groups invited to a project that are asked about one by one. */
const MOST = 10;

/** Every group invited to the project itself, those the account may not see too; undefined for too many. */
const invitedTo = Effect.fnUntraced(function* invitedTo(
  account: string | undefined,
  project: string,
  { path_with_namespace }: typeof Entrance.Type
) {
  const { items, next_page } = yield* getPage(
    account,
    below(projectAt(project), "/groups"),
    Group,
    { per_page: 100, with_shared: true }
  );
  const invited = items.filter(
    ({ full_path }) => !path_with_namespace.startsWith(`${full_path}/`)
  );
  return next_page !== null || invited.length > MOST ? undefined : invited;
});

/** The role groups give the person in the project: none, or unknown when it cannot be told for certain. */
export const throughGroups = Effect.fnUntraced(function* throughGroups(
  account: string | undefined,
  project: string,
  there: typeof Entrance.Type,
  person: number
) {
  const isInGroup = there.namespace.kind === "group";
  const invited = yield* invitedTo(account, project, there);
  if (invited?.length === 0 && !isInGroup) {
    return "none";
  }
  if (invited === undefined || !(yield* listsAll(account))) {
    return "unknown";
  }
  const self = yield* get(
    account,
    fixedAt(`${API}/user`),
    Schema.Struct({ id: Schema.Int })
  );
  let above: ThroughGroups = "none";
  if (isInGroup) {
    const found = yield* inGroup(account, there.namespace.id, self.id, person);
    above =
      found === null ? "none" : ((found && plainRole(found)) ?? "unknown");
  }
  if (above === "unknown") {
    return above;
  }
  const level = above === "none" ? 0 : levelOf(above);
  const gives = new Map(
    (there.shared_with_groups ?? []).map((one) => [
      one.group_id,
      one.group_access_level,
    ])
  );
  // One that lists them says at most what they get, so it settles nothing but that it is no more than that.
  const mayGiveMore = yield* Effect.all(
    invited.map(({ id }) => {
      const most = gives.get(id);
      if (most === undefined) {
        return Effect.succeed(true);
      }
      return most <= level
        ? Effect.succeed(false)
        : inGroup(account, id, self.id, person).pipe(
            Effect.map((one) => one !== null)
          );
    }),
    { concurrency: 3 }
  );
  return mayGiveMore.includes(true) ? "unknown" : above;
});
