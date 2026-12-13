import { SecretReference } from "connect/contracts";
import { Id } from "connect/service";
// What in Grafana comes with a credential: invitations (their codes join the org), contact points
// (their secrets reach Slack, PagerDuty, email), service account tokens. Each is here so a person's
// capability stays an agent's too, and the credential stays out of every answer: an invitation is
// listed and revoked without its code, a contact point read with its secrets blanked. What needs
// the credential itself kept for later waits for connect to keep it in the secret store.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { NeedsAnotherRoute } from "./reach.ts";
import { grafana } from "./service.ts";

const { account, Failure } = grafana;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

/** Where a credential goes once connect can keep a field of an answer in the secret store. */
/** Where an invitation's code goes when it has to be sent: in a path connect logs. */
export const MASKED_PATH =
  "connect logging a request's path with the parts a worker marks secret masked, so an invitation's code, which Grafana takes only in the path, stays out of every log; connect cannot do that yet";

export const SECRET_STORE =
  "connect keeping the value straight in iii's secret store and answering with its secret:// name; connect cannot do that yet";

const Role = Schema.Literals(["Viewer", "Editor", "Admin", "None"]);

export const Invite = Schema.Struct({
  created: Schema.String,
  email: Schema.String,
  emailSent: Schema.Boolean,
  invitedBy: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  role: Schema.String,
});

export const listInvites = defineFunction({
  description:
    "Lists the organisation's pending invitations: who, with which role, by whom, and whether the email went out. Never their codes or links, which let anyone holding them join.",
  error: Failure,
  id: "grafana::invites::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ invites: Schema.Array(Invite) }),
  readOnly: true,
});

export const createInvite = defineFunction({
  description:
    "Invites someone to the organisation with a role: Grafana emails them a link to join, or adds a Grafana user with that address at once. Needs Grafana to be able to send email: without it Grafana keeps the invitation unsent and refuses, and this fails saying so.",
  error: Failure,
  id: "grafana::invites::create",
  input: Schema.Struct({
    account,
    email: Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u)).annotate(
      {
        description:
          "Their email address. Grafana emails them a link, or adds them at once when a Grafana user has that address.",
      }
    ),
    name: optional(Schema.String, "Their name, for the email."),
    role: Role.annotate({ description: "The role they join with." }),
  }),
  output: Schema.Struct({
    message: Schema.String.annotate({
      description: "Grafana's word on it, such as Sent invite to ….",
    }),
  }),
});

export const revokeInvite = defineFunction({
  description: `Withdraws the pending invitation of an email address, so its link no longer joins. It fails with NeedsAnotherRoute until ${MASKED_PATH}.`,
  error: Schema.Union([Failure, NeedsAnotherRoute]),
  id: "grafana::invites::revoke",
  input: Schema.Struct({
    account,
    email: Schema.NonEmptyString.annotate({
      description: "The email address the invitation went to.",
    }),
  }),
  output: Schema.Struct({ revoked: Schema.Int }),
});

export const ContactPoint = Schema.Struct({
  disableResolveMessage: Schema.Boolean,
  name: Schema.String,
  secretFields: Schema.Array(Schema.String).annotate({
    description:
      "Settings that hold a secret, dotted for nested ones, such as url or http_config.oauth2.client_secret. Their values are null here.",
  }),
  settings: Schema.Record(Schema.String, Schema.Unknown).annotate({
    description:
      "The integration's settings as Grafana keeps them, secrets null. Grafana does not count every address as a secret: a generic webhook's url comes as it is.",
  }),
  type: Schema.String.annotate({
    description: "Such as slack, email, pagerduty or webhook.",
  }),
  uid: Schema.String,
});

export const listContactPoints = defineFunction({
  description:
    "Lists the contact points alerts notify: each integration's type and settings, with its secrets (webhook addresses, keys, passwords) blanked and named.",
  error: Failure,
  id: "grafana::contact-points::list",
  input: Schema.Struct({
    account,
    name: optional(Schema.String, "Only the contact point with this name."),
  }),
  output: Schema.Struct({ contactPoints: Schema.Array(ContactPoint) }),
  readOnly: true,
});

/** The capability and route of each function that waits for connect. */
export const WAITING = new Map<string, { capability: string; route: string }>([
  [
    "grafana::invites::revoke",
    {
      capability: "withdrawing an invitation without its code reaching a log",
      route: MASKED_PATH,
    },
  ],
  [
    "grafana::contact-points::secrets::keep",
    {
      capability: "keeping a contact point's secrets as secret:// references",
      route: SECRET_STORE,
    },
  ],
  [
    "grafana::service-accounts::tokens::create",
    {
      capability:
        "making a service account token without its value reaching the caller",
      route: SECRET_STORE,
    },
  ],
]);

const waiting = (id: string, does: string) => ({
  description: `${does} The value never appears in an answer. It fails with NeedsAnotherRoute until ${SECRET_STORE}.`,
  error: Schema.Union([Failure, NeedsAnotherRoute]),
  id,
});

export const keepContactPointSecrets = defineFunction({
  ...waiting(
    "grafana::contact-points::secrets::keep",
    "Keeps a contact point's secrets in iii's secret store and returns a secret:// name for each, so another worker can use them."
  ),
  input: Schema.Struct({
    account,
    uid: Id.annotate({ description: "The contact point's uid." }),
  }),
  output: Schema.Struct({
    secrets: Schema.Record(Schema.String, Schema.String).annotate({
      description: "Each secret setting's secret:// name.",
    }),
  }),
});

export const createToken = defineFunction({
  ...waiting(
    "grafana::service-accounts::tokens::create",
    "Makes a token for a service account, keeps it in iii's secret store and returns its secret:// name, which connect can link as another account."
  ),
  input: Schema.Struct({
    account,
    name: Schema.NonEmptyString.annotate({ description: "The token's name." }),
    secondsToLive: optional(
      Schema.Int,
      "How long it works, in seconds; for ever unless given."
    ),
    serviceAccount: Schema.Int.annotate({
      description: "The service account's id.",
    }),
  }),
  output: Schema.Struct({
    id: Schema.Int,
    secret: SecretReference.annotate({
      description:
        "Where the token is kept, such as secret://GRAFANA_TOKEN_CI.",
    }),
  }),
});
