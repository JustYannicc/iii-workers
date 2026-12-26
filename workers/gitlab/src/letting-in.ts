// Letting somebody in once the person approved exactly this call. GitLab answers "success" and "created"
// also when it did something else, or nothing, so each is looked at again afterwards.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  approveRequest,
  createInvitation,
  deleteInvitation,
  denyRequest,
  levelOf,
  maybe,
  NotOffered,
  NotWhatWasApproved,
} from "./contracts.ts";
import type { Role } from "./contracts.ts";
import { heldTo } from "./held.ts";
import {
  isPerson,
  memberAt,
  membersOf,
  outcomeOf,
  OWN_ACCESS,
} from "./memberships.ts";
import type { Named } from "./memberships.ts";
import { below, everyPage, fixedAt, get, projectAt } from "./requests.ts";
import { API, note, service } from "./service.ts";
import { Listed, orNull } from "./through-groups.ts";

const invitationsOf = (project: string) =>
  below(projectAt(project), "/invitations");
const requestsOf = (project: string) =>
  below(projectAt(project), "/access_requests");

const Invitation = Schema.Struct({
  access_level: Schema.Int,
  invite_email: Schema.String,
});

/** The invitation of an address nobody took yet, or undefined. */
const invitationOf = (
  account: string | undefined,
  project: string,
  email: string
) =>
  get(account, invitationsOf(project), Schema.Array(Invitation), {
    query: email,
  }).pipe(
    Effect.map((found) =>
      found.find(
        ({ invite_email }) => invite_email.toLowerCase() === email.toLowerCase()
      )
    )
  );

/** What GitLab answers an invitation with, whatever became of it: always 201. */
const Taken = Schema.Struct({
  queued_users: maybe(Schema.Record(Schema.String, Schema.String)),
  status: Schema.String,
});

const Own = Schema.Struct({ email: maybe(Schema.String), id: Schema.Int });
const Address = Schema.Struct({ email: Schema.String });
/**
 * Whether an address is one of the account's own: its first, any other, or the one GitLab makes for its
 * commits, `<id>-<username>@…`. Inviting it would write the account's own role anew.
 */
const isOwn = Effect.fnUntraced(function* isOwn(
  account: string | undefined,
  email: string
) {
  const self = yield* get(account, fixedAt(`${API}/user`), Own);
  const others = yield* get(
    account,
    fixedAt(`${API}/user/emails`),
    Schema.Array(Address),
    { per_page: 100 }
  );
  return (
    email.startsWith(`${self.id}-`) ||
    [self, ...others].some((one) => one.email?.toLowerCase() === email)
  );
});

const InProject = Schema.Struct({ username: Schema.String });
/**
 * Somebody with a role of their own in the project whose public address this is: GitLab finds a member by
 * that one alone, so it says nothing of any other address.
 */
const memberOf = (
  account: string | undefined,
  project: string,
  email: string
) =>
  get(account, membersOf(project), Schema.Array(InProject), {
    query: email,
  }).pipe(Effect.map(([member]) => member));
const inAlready = ({ username }: typeof InProject.Type) => ({
  capability: "Inviting somebody who is in the project already",
  reason: `GitLab finds @${username} by that address, and an invitation would write its role and end over theirs without showing which they have. Look whether it is them.`,
  route: `gitlab::member::update for ${username}, whose line shows the role they have; gitlab::member::view reads it.`,
});

const notDone = (why_not: string) =>
  ({ outcome: "not_done", why_not }) as const;

/** What became of an invitation GitLab took, as far as it can be seen: it names no account of the address. */
const becameOf = (found: typeof Invitation.Type | undefined, level: number) => {
  if (found === undefined) {
    return { outcome: "has_account" } as const;
  }
  return found.access_level === level
    ? ({ outcome: "invited" } as const)
    : notDone(
        "GitLab has an invitation for that address in another role than was asked for. Read it, and take it back before inviting again."
      );
};

export const createInvitationLive = implement(
  createInvitation,
  ({ account, email: address, expires_at, project, role }) =>
    Effect.gen(function* invite() {
      yield* requirePersonApproval(createInvitation);
      yield* note({ project, role });
      // GitLab keeps an address in small letters, and finds it only as it is kept.
      const email = address.toLowerCase();
      if (yield* isOwn(account, email)) {
        return yield* new NotOffered(OWN_ACCESS);
      }
      const member = yield* memberOf(account, project, email);
      if (member !== undefined) {
        return yield* new NotOffered(inAlready(member));
      }
      // A second one would change the first without a mail.
      yield* heldTo(
        "invitation",
        (yield* invitationOf(account, project, email)) === undefined,
        "other_state"
      );
      const answer = yield* service
        .send({
          account,
          body: given({
            access_level: levelOf(role),
            email,
            expires_at: expires_at ?? undefined,
          }),
          method: "POST",
          ...invitationsOf(project),
        })
        .pipe(service.as(Taken));
      if (Object.keys(answer.queued_users ?? {}).length > 0) {
        return notDone(
          "Nobody is let in yet: this GitLab wants an administrator to agree first, and has asked for it."
        );
      }
      if (answer.status !== "success") {
        return notDone(
          "GitLab did not take it. The project's group may allow only some addresses, have no seat left or let nobody be added, the day's number of invitations may be used up, or an account with that address has a higher role through a group."
        );
      }
      const found = yield* invitationOf(account, project, email).pipe(
        Effect.option
      );
      return found._tag === "None"
        ? ({ outcome: "unknown" } as const)
        : becameOf(found.value, levelOf(role));
    })
);

export const deleteInvitationLive = implement(
  deleteInvitation,
  ({ account, email, project, role_now }) =>
    Effect.gen(function* takeBack() {
      yield* requirePersonApproval(deleteInvitation);
      yield* note({ project });
      const found = yield* invitationOf(account, project, email);
      if (found === undefined) {
        return yield* new NotWhatWasApproved({
          reason: "not_found",
          what: "invitation",
        });
      }
      yield* heldTo("invitation", found.access_level === levelOf(role_now));
      yield* service.send({
        account,
        method: "DELETE",
        ...below(invitationsOf(project), "/{email}", {
          email: found.invite_email,
        }),
      });
      return { deleted: true };
    })
);

/** Somebody by username, id and name, and whether they asked to get into the project and still wait. */
const hasAsked = Effect.fnUntraced(function* hasAsked(call: Named) {
  const { account, project } = call;
  const { id } = yield* isPerson(call);
  const { items } = yield* everyPage(
    account,
    requestsOf(project),
    Schema.Struct({ id: Schema.Int })
  );
  return { id, isWaiting: items.some((one) => one.id === id) };
});
const notAsked = new NotWhatWasApproved({
  reason: "not_found",
  what: "access request",
});

/** Whether somebody is in as was approved: in that role, and with no end. */
const standing = (listed: typeof Listed.Type, role: Role) =>
  outcomeOf(listed, { expires_at: null, role }).pipe(
    Effect.map(({ done, ...outcome }) => ({ added: done, ...outcome }))
  );

export const approveRequestLive = implement(
  approveRequest,
  ({ role, ...call }) =>
    Effect.gen(function* approve() {
      yield* requirePersonApproval(approveRequest);
      const { account, project } = call;
      yield* note({ project, role });
      const { id: user, isWaiting } = yield* hasAsked(call);
      if (!isWaiting) {
        // An earlier approval may have let them in: who is in is not told that nothing was changed.
        const member = yield* orNull(account, memberAt(project, user), Listed);
        if (member === null) {
          return yield* notAsked;
        }
        return yield* standing(member, role);
      }
      yield* service.send({
        account,
        body: { access_level: levelOf(role) },
        method: "PUT",
        ...below(requestsOf(project), "/{user}/approve", { user }),
      });
      // It answers with the role that was asked for also where it kept nothing of it.
      const seen = yield* orNull(account, memberAt(project, user), Listed).pipe(
        Effect.option
      );
      if (seen._tag === "None") {
        return {
          added: false,
          why_not:
            "GitLab took it, and could not be asked whether they are in: look with gitlab::member::view before anything else.",
        };
      }
      const listed = seen.value;
      if (listed === null) {
        return {
          added: false,
          why_not:
            "GitLab took it and did not let them in. The project's group may have no seat left or let nobody be added, or give them a higher role already.",
        };
      }
      return yield* standing(listed, role);
    })
);

export const denyRequestLive = implement(denyRequest, (call) =>
  Effect.gen(function* deny() {
    yield* requirePersonApproval(denyRequest);
    const { account, project } = call;
    yield* note({ project });
    const { id: user, isWaiting } = yield* hasAsked(call);
    if (!isWaiting) {
      return yield* notAsked;
    }
    yield* service.send({
      account,
      method: "DELETE",
      ...below(requestsOf(project), "/{user}", { user }),
    });
    return { denied: true };
  })
);
