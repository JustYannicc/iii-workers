import { ServiceRefused } from "connect/service";
// The handlers of keep.ts. An invitation's code lets whoever holds it join: the list drops it, and
// withdrawing hands it to connect as a part of the path, which connect records without it.
import { Effect, Option, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";

import { text } from "./fields.ts";
import { exactly, notFound } from "./held.ts";
import {
  createInvite,
  createToken,
  keepContactPointSecrets,
  listContactPoints,
  listInvites,
  revokeInvite,
  WAITING,
} from "./keep.ts";
import { NeedsAnotherRoute } from "./reach.ts";
import { settingsWithout } from "./secrets.ts";
import { grafana } from "./service.ts";

const INVITES = "/api/org/invites";

const RawInvite = Schema.Struct({
  code: Schema.String,
  createdOn: Schema.optionalKey(Schema.String),
  email: Schema.String,
  emailSent: Schema.optionalKey(Schema.Boolean),
  invitedByLogin: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  role: Schema.String,
});

const pending = (account: string | undefined) =>
  grafana
    .send({ account, method: "GET", path: INVITES })
    .pipe(grafana.as(Schema.Array(RawInvite)));

export const listInvitesLive = implement(listInvites, ({ account }) =>
  Effect.gen(function* listInvitesHandler() {
    const log = yield* EvlogLogger;
    const found = yield* pending(account);
    log.set({ grafana: { invites: found.length } });
    return {
      // Every field but the code and the link it makes.
      invites: found.map((invite) => {
        const name = text(invite.name);
        const invitedBy = text(invite.invitedByLogin);
        return {
          created: invite.createdOn ?? "",
          email: invite.email,
          emailSent: invite.emailSent ?? false,
          ...(invitedBy === undefined ? {} : { invitedBy }),
          ...(name === undefined ? {} : { name }),
          role: invite.role,
        };
      }),
    };
  })
);

const LOOK =
  "Look at the organisation's users (grafana::api::get of /api/org/users) and at its open invitations (grafana::invites::list) before asking again; grafana::invites::revoke withdraws one";

/**
 * What a refused invitation may have left behind: Grafana adds somebody who has a user, or keeps the
 * invitation, before it sends the mail.
 * https://github.com/grafana/grafana/blob/main/pkg/api/org_invite.go
 */
const whatIsLeft = (status: number): Option.Option<string> => {
  if (status === 412) {
    return Option.some(
      `Either they are in the organisation already, with the role they had, or Grafana cannot send mail and kept the invitation unsent. ${LOOK}`
    );
  }
  return status === 500
    ? Option.some(
        `The mail may be all that failed: they may be in the organisation now, with this role, or the invitation may be kept unsent. ${LOOK}`
      )
    : Option.none();
};

export const createInviteLive = implement(
  createInvite,
  ({ account, email, name, role }) =>
    Effect.gen(function* createInviteHandler() {
      yield* requirePersonApproval(createInvite);
      const log = yield* EvlogLogger;
      // Always by email: an invitation not emailed could only be used through its link.
      const answer = yield* exactly({
        account,
        body: {
          loginOrEmail: email,
          ...(name === undefined ? {} : { name }),
          role,
          sendEmail: true,
        },
        method: "POST",
        path: INVITES,
      }).pipe(
        Effect.catchTag("ServiceRefused", (refused) =>
          Effect.fail(
            Option.match(whatIsLeft(refused.status), {
              onNone: () => refused,
              onSome: (left) =>
                new ServiceRefused({
                  service: refused.service,
                  status: refused.status,
                  reason: `${refused.reason.replace(/\.$/u, "")}. ${left}`,
                }),
            })
          )
        ),
        grafana.as(Schema.Struct({ message: Schema.String }))
      );
      log.set({ grafana: { invite: role } });
      return { message: answer.message };
    })
);

export const revokeInviteLive = implement(revokeInvite, ({ account, email }) =>
  Effect.gen(function* revokeInviteHandler() {
    yield* requirePersonApproval(revokeInvite);
    const log = yield* EvlogLogger;
    const all = yield* exactly({ account, method: "GET", path: INVITES }).pipe(
      grafana.as(Schema.Array(RawInvite))
    );
    // Somebody invited twice has two, and an address in capitals is still theirs.
    const open = all.filter(
      (invite) => invite.email.toLowerCase() === email.toLowerCase()
    );
    if (open.length === 0) {
      return yield* notFound("invitation");
    }
    for (const { code } of open) {
      yield* exactly({
        account,
        method: "PATCH",
        params: { code },
        path: `${INVITES}/{code}/revoke`,
      });
    }
    log.set({ grafana: { invitesRevoked: open.length } });
    return { revoked: open.length };
  })
);

const RawContactPoint = Schema.Struct({
  disableResolveMessage: Schema.optionalKey(Schema.Boolean),
  name: Schema.String,
  settings: Schema.optionalKey(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Json))
  ),
  type: Schema.String,
  uid: Schema.String,
});

export const listContactPointsLive = implement(
  listContactPoints,
  ({ account, name }) =>
    Effect.gen(function* listContactPointsHandler() {
      const log = yield* EvlogLogger;
      const found = yield* grafana
        .send({
          account,
          method: "GET",
          path: "/api/v1/provisioning/contact-points",
          query: { name },
        })
        .pipe(grafana.as(Schema.Array(RawContactPoint)));
      log.set({ grafana: { contactPoints: found.length } });
      return {
        contactPoints: found.map((point) => {
          const { secretFields, settings } = settingsWithout(
            point.settings ?? {}
          );
          return {
            disableResolveMessage: point.disableResolveMessage ?? false,
            name: point.name,
            secretFields,
            settings,
            type: point.type,
            uid: point.uid,
          };
        }),
      };
    })
);

/** Why each waits, by its id. */
const waits = (id: string) =>
  new NeedsAnotherRoute(
    WAITING.get(id) ?? { capability: id, route: "none named" }
  );

export const keepLive = [
  listInvitesLive,
  createInviteLive,
  revokeInviteLive,
  listContactPointsLive,
  implement(
    keepContactPointSecrets,
    refusing(keepContactPointSecrets, () => waits(keepContactPointSecrets.id))
  ),
  implement(
    createToken,
    refusing(createToken, () => waits(createToken.id))
  ),
] as const;
