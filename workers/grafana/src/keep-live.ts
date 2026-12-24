import { ServiceRefused } from "connect/service";
// The handlers of keep.ts. An invitation's code never passes through here: the list drops it, and
// revoking, which would put it in a path connect logs, waits for connect.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";

import { text } from "./fields.ts";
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

export const createInviteLive = implement(
  createInvite,
  ({ account, email, name, role }) =>
    Effect.gen(function* createInviteHandler() {
      yield* requirePersonApproval(createInvite);
      const log = yield* EvlogLogger;
      // Always by email: an invitation not emailed could only be used through its link.
      const answer = yield* grafana
        .send({
          account,
          body: {
            loginOrEmail: email,
            ...(name === undefined ? {} : { name }),
            role,
            sendEmail: true,
          },
          method: "POST",
          path: INVITES,
        })
        .pipe(
          Effect.catchTag("ServiceRefused", (refused) =>
            // Grafana keeps the invitation before it emails it, so a mail that cannot go out
            // leaves it pending and unsent.
            Effect.fail(
              refused.status === 412 || refused.status === 500
                ? new ServiceRefused({
                    service: refused.service,
                    status: refused.status,
                    reason: `${refused.reason}. Grafana may have kept the invitation unsent: see grafana::invites::list, and withdraw it on Grafana's page`,
                  })
                : refused
            )
          ),
          grafana.as(Schema.Struct({ message: Schema.String }))
        );
      log.set({ grafana: { invite: role } });
      return { message: answer.message };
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
  implement(
    revokeInvite,
    refusing(revokeInvite, () => waits(revokeInvite.id))
  ),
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
