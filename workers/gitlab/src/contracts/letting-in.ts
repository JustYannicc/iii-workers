// Letting somebody into a project who is not in it: an invitation by mail, for whoever has no account
// that is known, and the answer to somebody who asked. Each reaches one person, so each asks first.
import { Schema } from "effect";

import {
  ASK_AGAIN,
  BY_LINK,
  LINK_ENDS,
  MAILS_THEM,
  SEAT,
  UNTOLD,
} from "../phrases.ts";
import { ending, GITLAB } from "../said.ts";
import { addressSaid, fitted } from "../words.ts";
import { asking, AskFailure } from "./asking.ts";
import {
  endSaid,
  Member,
  movesEnd,
  notDone,
  Role,
  ROLES,
  until,
  who,
  whom,
} from "./members.ts";
import { NotOffered } from "./planned.ts";
import { account, NamedProject, optional } from "./shapes.ts";

/**
 * One address in plain letters, so it reads as nothing else in a line. A host with others comes in the
 * form mail servers use (`xn--…`), and the line says what it reads as. GitLab takes several addresses
 * with a comma between them.
 */
const Email = Schema.String.check(
  Schema.isPattern(
    /^[A-Za-z0-9][\w.+'-]{0,63}@(?:[A-Za-z0-9-]+\.)+(?:[A-Za-z]{2,}|xn--[A-Za-z0-9-]+)$/u
  )
);
const to = { account, project: NamedProject };

export const {
  contract: createInvitation,
  describe: describeCreateInvitation,
} = asking({
  title: "Invite someone by email",
  description:
    "Invites one person to a GitLab project by mail, in a role. Whoever opens the link in the mail can take it. When an account has that address, GitLab sends no link: it gives that account the role and the end at once, in place of what it has in the project. For somebody whose username is known, use gitlab::member::add. GitLab reminds them after 2, 5 and 10 days, sooner when the end is near, and drops the invitation after 90.",
  error: Schema.Union([AskFailure, NotOffered]),
  id: "gitlab::invitation::create",
  input: Schema.Struct({
    ...to,
    ...until,
    email: Email.annotate({
      description:
        "The one address to invite. Nothing is sent when it is invited already.",
    }),
    role: Role,
  }),
  line: ({ account: as, email, expires_at, project, role }) =>
    fitted(
      (_, say) =>
        `Invite ${addressSaid(say, email)} to ${say(GITLAB)}${project} as ${ROLES[role].name} ${endSaid(say, expires_at)}${ending(say, BY_LINK, ROLES[role].can, movesEnd(role, expires_at), SEAT)}`,
      as
    ),
  shorter: ({ expires_at }) =>
    expires_at === null
      ? undefined
      : "invite with no end or in a lower role, and change it with gitlab::member::update once they are in",
  output: Schema.Struct({
    outcome: Schema.Literals([
      "has_account",
      "invited",
      "not_done",
      "unknown",
    ]).annotate({
      description:
        "invited: the mail is on its way. has_account: no mail, since an account has that address; GitLab gave it the role, or holds it back until an owner agrees or there is a seat, and does not say which account it is. not_done: why_not says why. unknown: GitLab took it, and could not be asked what became of it.",
    }),
    why_not: notDone,
  }),
});

export const {
  contract: deleteInvitation,
  describe: describeDeleteInvitation,
} = asking({
  title: "Withdraw an invitation",
  description:
    "Takes back an invitation to a GitLab project that nobody took yet. gitlab::api::get lists them under /invitations of the project.",
  error: AskFailure,
  id: "gitlab::invitation::delete",
  input: Schema.Struct({
    ...to,
    email: Email.annotate({
      description: "The address, as GitLab lists it (invite_email).",
    }),
    role_now: Role.annotate({
      description:
        "The role it gives. The person reads it when approving, and nothing changes when it is another.",
    }),
  }),
  line: ({ account: as, email, project, role_now }) =>
    fitted(
      (_, say) =>
        `Take back the invitation for ${addressSaid(say, email)} to ${say(GITLAB)}${project} as ${ROLES[role_now].name}${ending(say, LINK_ENDS, UNTOLD)}`,
      as
    ),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

export const { contract: approveRequest, describe: describeApproveRequest } =
  asking({
    title: "Accept a request for access",
    description:
      "Lets somebody into a GitLab project who asked for it, in a role, with no end: gitlab::member::update sets one. It is done only when the answer's added is true. gitlab::api::get lists who asked under /access_requests of the project.",
    error: AskFailure,
    id: "gitlab::access-request::approve",
    input: Schema.Struct({ ...who, role: Role }),
    line: ({ account: as, project, role, ...person }) =>
      fitted(
        (most, say) =>
          `Let ${whom(person, most)}, who asked for it, into ${say(GITLAB)}${project} as ${ROLES[role].name} ${endSaid(say, null)}${ending(say, ROLES[role].can, SEAT, MAILS_THEM)}`,
        as
      ),
    output: Schema.Struct({
      added: Schema.Boolean,
      member: optional(Member, "Their membership, as GitLab has it after."),
      why_not: notDone,
    }),
  });

export const { contract: denyRequest, describe: describeDenyRequest } = asking({
  title: "Turn down a request for access",
  description:
    "Turns down somebody who asked to get into a GitLab project. They can ask again.",
  error: AskFailure,
  id: "gitlab::access-request::deny",
  input: Schema.Struct(who),
  line: ({ account: as, project, ...person }) =>
    fitted(
      (most, say) =>
        `Turn down ${whom(person, most)}, who asked to get into ${say(GITLAB)}${project}${ending(say, MAILS_THEM, ASK_AGAIN)}`,
      as
    ),
  output: Schema.Struct({ denied: Schema.Boolean }),
});
