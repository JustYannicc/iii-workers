/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Who is in a project, and letting somebody in, changing what they may do and taking them out. Each
// change reaches one person and shows or takes from them, so it asks first, and its line says what
// their role lets them do.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  DEVELOPER,
  ENDS_THEIRS,
  GROUP_MORE,
  GUEST,
  MAILS_THEM,
  MAINTAINER,
  MAY_STAY,
  MOVES_END,
  OWNER,
  PLANNER,
  REPORTER,
  SEAT,
  SECURITY_MANAGER,
  SHUT_OUT,
  STAYS_OUT,
  STILL_INTERNAL,
  STILL_PUBLIC,
} from "../phrases.ts";
import { ending, GITLAB } from "../said.ts";
import { fitted, quoted } from "../words.ts";
import type { Phrase, Say } from "../words.ts";
import { asking, AskFailure } from "./asking.ts";
import { NotOffered } from "./planned.ts";
import {
  account,
  Day,
  Failure,
  NamedProject,
  nameNow,
  NextPage,
  NumericId,
  optional,
  paging,
  ProjectId,
  User,
  Username,
} from "./shapes.ts";

/** GitLab's own roles: its number for each, how a person reads it, and what it lets somebody do. */
export const ROLES = {
  developer: { can: DEVELOPER, level: 30, name: "Developer" },
  guest: { can: GUEST, level: 10, name: "Guest" },
  maintainer: { can: MAINTAINER, level: 40, name: "Maintainer" },
  owner: { can: OWNER, level: 50, name: "Owner" },
  planner: { can: PLANNER, level: 15, name: "Planner" },
  reporter: { can: REPORTER, level: 20, name: "Reporter" },
  security_manager: {
    can: SECURITY_MANAGER,
    level: 25,
    name: "Security Manager",
  },
} as const satisfies Readonly<
  Record<
    string,
    { readonly can: Phrase; readonly level: number; readonly name: string }
  >
>;

export const Role = Schema.Literals([
  "guest",
  "planner",
  "reporter",
  "security_manager",
  "developer",
  "maintainer",
  "owner",
]);
export type Role = typeof Role.Type;

/** GitLab's number of a role. */
export const levelOf = (role: Role) => ROLES[role].level;
/** The role of a number, or undefined for one that is none in a project. */
export const roleOf = (level: number) =>
  Role.literals.find((role) => levelOf(role) === level);

export const Ends = Schema.NullOr(Day);

export const Member = Schema.Struct({
  ...User.fields,
  awaiting: optional(
    Schema.Literal(true),
    "GitLab lists them but does not let them in yet: an owner has to agree, or a seat is missing."
  ),
  custom_role: optional(
    Schema.String,
    "The role of this GitLab's own that they have, which adds to role."
  ),
  expires_at: Ends.annotate({
    description: "The day their access ends, YYYY-MM-DD; null for no end.",
  }),
  role: Role,
});
export type Member = typeof Member.Type;

/** What the groups of a project give somebody in it, besides a role of their own there. */
export const ThroughGroups = Schema.Union([
  Role,
  Schema.Literals(["none", "unknown"]),
]);
export type ThroughGroups = typeof ThroughGroups.Type;

export const Visibility = Schema.Literals(["private", "internal", "public"]);

export const viewMember = defineFunction({
  title: "Show a project member",
  description:
    "Reads one person in a GitLab project: their own role there and when it ends, what a group gives them besides, and who can open the project. Read it before changing a member. gitlab::member::list finds their username.",
  error: Failure,
  id: "gitlab::member::view",
  input: Schema.Struct({
    account,
    project: ProjectId,
    username: Username.annotate({ description: "Their username, without @." }),
  }),
  output: Schema.Struct({
    member: Schema.NullOr(Member).annotate({
      description:
        "Their own membership in the project; null when they have none.",
    }),
    through_groups: ThroughGroups.annotate({
      description:
        "What they can do there through a group, whatever happens to their own membership: a role, none, or unknown when the account cannot read every group that could let them in.",
    }),
    user: User,
    visibility: Visibility,
  }),
  readOnly: true,
});

/** Somebody among all who are in a project, whatever lets them in. */
export const InProject = Schema.Struct({
  ...Member.fields,
  role: Schema.NullOr(Role).annotate({
    description:
      "The most they can do there, by their own membership or a group's; null for one that is none of GitLab's roles for a project.",
  }),
});

export const listMembers = defineFunction({
  title: "List project members",
  description:
    "Lists who is in a GitLab project, through a group too, or finds one of them by a part of their name: their username, full name, id and role. Use it to turn a name into the username that assignees, reviewers, a mention or gitlab::member::view take. Somebody it does not find is not in the project, or is in a group this account may not see.",
  error: Failure,
  id: "gitlab::member::list",
  input: Schema.Struct({
    account,
    project: ProjectId,
    search: optional(
      Schema.NonEmptyString,
      "Only those with this in their full name or username. When several fit, ask the person whom they mean."
    ),
    ...paging,
  }),
  output: Schema.Struct({
    members: Schema.Array(InProject),
    next_page: NextPage,
  }),
  readOnly: true,
});

const MemberFailure = Schema.Union([AskFailure, NotOffered]);

export const who = {
  account,
  name_now: nameNow("person's full name"),
  project: NamedProject,
  user_id: NumericId.annotate({
    description:
      "The id of their account (user.id of gitlab::member::view): a username that was given up can be somebody else's. The person reads it, and nothing changes when it is another.",
  }),
  username: Username.annotate({ description: "Their username, without @." }),
};
const inRole = {
  role_now: Role.annotate({
    description:
      "Their own role in the project now (gitlab::member::view). The person reads it when approving, and nothing changes when it is another.",
  }),
};
export const until = {
  expires_at: Ends.annotate({
    description:
      "The day their access ends, YYYY-MM-DD: from then on they cannot open it. null for no end.",
  }),
};

interface Person {
  readonly name_now: string;
  readonly user_id: number;
  readonly username: string;
}
/** Somebody by username and id, whole, and by the name they gave themselves, which may be cut. */
export const whom = ({ name_now, user_id, username }: Person, most: number) =>
  `@${username} (${quoted(name_now, most)}, id ${user_id})`;

/** The day access ends does not count any more, which a short line leaves to the README. */
const untilSaid = (say: Say, day: string) =>
  say({ brief: day, full: `the start of ${day}`, small: day, spare: day });
export const endSaid = (say: Say, expires_at: string | null) =>
  expires_at === null ? "with no end" : `until ${untilSaid(say, expires_at)}`;

/** Whoever changes members can move the day their own access ends. */
export const movesEnd = (role: Role, expires_at: string | null) =>
  expires_at !== null && levelOf(role) >= levelOf("maintainer") && MOVES_END;

export const notDone = optional(
  Schema.String,
  "Why it is not, in words, when it is not."
);

export const { contract: addMember, describe: describeAddMember } = asking({
  title: "Add someone to a project",
  description:
    "Adds one person who has a GitLab account to a project, in a role. It is done only when the answer's added is true: some GitLabs hold it back until an administrator agrees. Somebody who has a role of their own there already is refused with 409: change it with gitlab::member::update. Nobody is given a role below the one a group above the project gives them.",
  error: AskFailure,
  id: "gitlab::member::add",
  input: Schema.Struct({ ...who, ...until, role: Role }),
  line: ({ account: as, expires_at, project, role, ...person }) =>
    fitted(
      (most, say) =>
        `Add ${whom(person, most)} to ${say(GITLAB)}${project} as ${ROLES[role].name} ${endSaid(say, expires_at)}${ending(say, ROLES[role].can, movesEnd(role, expires_at), SEAT, MAILS_THEM)}`,
      as
    ),
  output: Schema.Struct({
    added: Schema.Boolean,
    member: optional(Member, "Their membership, when GitLab made it."),
    why_not: notDone,
  }),
});

interface Changed {
  readonly expires_at: string | null;
  readonly expires_at_now: string | null;
  readonly role: Role;
  readonly role_now: Role;
}
const isLess = ({ role, role_now }: Changed) =>
  levelOf(role) < levelOf(role_now);
/** What becomes of somebody's role, and of the day it ends, as it was where it changes. */
const roleSaid = ({ role, role_now }: Changed) =>
  role === role_now
    ? ROLES[role].name
    : `${ROLES[role].name} instead of ${ROLES[role_now].name}`;
const daySaid = (say: Say, { expires_at, expires_at_now }: Changed) =>
  expires_at === expires_at_now
    ? endSaid(say, expires_at)
    : `${endSaid(say, expires_at)} instead of ${expires_at_now === null ? "no end" : untilSaid(say, expires_at_now)}`;
/** What follows a change: a new role says all it lets them do, the same one is known. */
const changes = (call: Changed) => [
  call.role !== call.role_now && ROLES[call.role].can,
  isLess(call) && GROUP_MORE,
  movesEnd(call.role, call.expires_at),
  // Every role but a guest's has a seat already wherever there are seats:
  // https://docs.gitlab.com/subscriptions/manage_seats/#billable-users
  call.role_now === "guest" && call.role !== "guest" && SEAT,
  MAILS_THEM,
];

export const { contract: changeMember, describe: describeChangeMember } =
  asking({
    title: "Change someone's role",
    description:
      "Changes the role of a member of a GitLab project, or the day their access ends; give both, the one that stays as it is. Only for somebody added to the project itself: whom a group lets in is changed in that group. It is done only when the answer's changed is true.",
    error: MemberFailure,
    id: "gitlab::member::update",
    input: Schema.Struct({
      ...who,
      ...until,
      ...inRole,
      expires_at_now: Ends.annotate({
        description:
          "The day it ends now, null for no end. The person reads it when approving, and nothing changes when it is another.",
      }),
      role: Role,
    }),
    line: ({ account: as, name_now, project, user_id, username, ...call }) =>
      fitted(
        (most, say) =>
          `${call.role === call.role_now ? "Keep" : "Make"} ${whom({ name_now, user_id, username }, most)} ${roleSaid(call)} in ${say(GITLAB)}${project}, ${daySaid(say, call)}${ending(say, ...changes(call))}`,
        as
      ),
    output: Schema.Struct({
      before: Member.annotate({ description: "Their membership before." }),
      changed: Schema.Boolean,
      member: optional(Member, "Their membership now, as GitLab answers."),
      why_not: notDone,
    }),
    shorter: ({ expires_at, expires_at_now, role, role_now }) =>
      role !== role_now && expires_at !== expires_at_now
        ? "change first the role, then the day, in two calls"
        : undefined,
    wrong: ({ expires_at, expires_at_now, role, role_now }) =>
      role === role_now && expires_at === expires_at_now
        ? "it changes nothing: give another role or another end date"
        : undefined,
  });

/** Whether somebody removed still gets in: through a group, or since the project is open to others. */
const stays = (
  through: ThroughGroups,
  visibility: typeof Visibility.Type,
  isWaiting: boolean
): readonly (Phrase | false)[] => {
  if (through !== "none" && through !== "unknown") {
    const { name } = ROLES[through];
    return [
      {
        brief: `STAYS ${name.toUpperCase()} THROUGH A GROUP`,
        full: `They stay in it as ${name} through a group`,
        spare: `They stay ${name} through a group`,
      },
    ];
  }
  return [
    through === "unknown" && MAY_STAY,
    through === "none" &&
      visibility === "private" &&
      (isWaiting ? STAYS_OUT : SHUT_OUT),
    visibility === "public" && STILL_PUBLIC,
    visibility === "internal" && STILL_INTERNAL,
  ];
};

export const { contract: removeMember, describe: describeRemoveMember } =
  asking({
    title: "Remove someone from a project",
    description:
      "Takes one person out of a GitLab project. Only their own membership goes: whom a group lets in as well stays in through it. Issues and merge requests stay assigned to them. The answer's before is what gitlab::member::add takes to let them in again.",
    error: MemberFailure,
    id: "gitlab::member::remove",
    input: Schema.Struct({
      ...who,
      ...inRole,
      awaiting: optional(
        Schema.Literal(true),
        "Give it when gitlab::member::view does: GitLab has not let them in yet. The person reads it, and nothing changes when it is otherwise."
      ),
      through_groups: ThroughGroups.annotate({
        description:
          "What a group gives them besides, as gitlab::member::view says. The person reads whether they still get in, and nothing changes when it is otherwise.",
      }),
      visibility: Visibility.annotate({
        description:
          "Who can open the project, as gitlab::member::view says. The person reads it, and nothing changes when it is otherwise.",
      }),
    }),
    line: ({
      account: as,
      awaiting: isWaiting = false,
      project,
      role_now,
      through_groups,
      visibility,
      ...person
    }) =>
      fitted((most, say) => {
        const { name } = ROLES[role_now];
        const was = isWaiting
          ? `who waits to be let in as ${name}`
          : `${name} until now`;
        return `Remove ${whom(person, most)}, ${was}, from ${say(GITLAB)}${project}${ending(say, ...stays(through_groups, visibility, isWaiting), ENDS_THEIRS)}`;
      }, as),
    output: Schema.Struct({
      before: Member.annotate({ description: "Their membership before." }),
      removed: Schema.Boolean,
      still_in: optional(
        Schema.Boolean,
        "true when GitLab still lists them in the project right after, false when it does not and no group lets them in. Left out when that is not certain."
      ),
    }),
  });
