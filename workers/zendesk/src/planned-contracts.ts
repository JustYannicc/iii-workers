// What a person does in Zendesk's own pages that its Support API does not carry, or that needs
// connect to do more than it does. Each is a function with the input and output it will have;
// until its route is built it fails with NotOffered, which names that route.
import { SecretReference } from "connect/contracts";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { refusing } from "./not-offered.ts";
import { service } from "./service.ts";
import { ZendeskId } from "./shapes.ts";

const { account } = service;
const text = (description: string) => Schema.String.annotate({ description });
const SecretName = Schema.String.check(
  Schema.isPattern(/^[A-Z][A-Z0-9_]*$/u)
).annotate({
  description:
    "The name to keep it under in the secret store, such as ZENDESK_WEBHOOK_SECRET.",
});
const KeptAt = SecretReference.annotate({
  description:
    "Where the new credential is kept: secret://NAME. Never the value.",
});

export const getReport = defineFunction({
  ...refusing(
    "Reads an Explore report or dashboard as Zendesk shows it: its tables, with their rows."
  ),
  id: "zendesk::reports::get",
  input: Schema.Struct({
    account,
    dashboard: text("The dashboard's name or id, as Explore shows it."),
    tab: Schema.optionalKey(text("Which tab, when the dashboard has several.")),
  }),
  output: Schema.Struct({
    tables: Schema.Array(
      Schema.Struct({
        columns: Schema.Array(Schema.String),
        rows: Schema.Array(Schema.Array(Schema.Unknown)),
        title: Schema.String,
      })
    ),
    title: Schema.String,
  }),
  readOnly: true,
});

export const getBilling = defineFunction({
  ...refusing(
    "Reads the account's Zendesk plan, its agent seats and when it renews, as Admin Center's billing page shows them."
  ),
  id: "zendesk::billing::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    plan: Schema.String,
    renews_at: Schema.NullOr(Schema.String),
    seats: Schema.Int,
  }),
  readOnly: true,
});

const Conversation = Schema.Struct({
  channel: text("web, WhatsApp, Messenger, the mobile SDK and others."),
  id: Schema.String,
  last_message: Schema.String,
  updated_at: Schema.String,
});

export const listConversations = defineFunction({
  ...refusing(
    "Lists messaging and live chat conversations, as the agent workspace shows them before they become tickets."
  ),
  id: "zendesk::conversations::list",
  input: Schema.Struct({
    account,
    cursor: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    conversations: Schema.Array(Conversation),
    next: Schema.NullOr(Schema.String),
  }),
  readOnly: true,
});

export const replyToConversation = defineFunction({
  ...refusing(
    "Answers in a messaging or live chat conversation, as the person."
  ),
  id: "zendesk::conversations::reply",
  input: Schema.Struct({
    account,
    id: text("The conversation's id."),
    text: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({ message_id: Schema.String }),
});

export const ticketViewers = defineFunction({
  ...refusing(
    "Says who else has a ticket open right now, as the agent workspace's collision notice does, before replying over someone."
  ),
  id: "zendesk::tickets::viewers",
  input: Schema.Struct({ account, id: ZendeskId }),
  output: Schema.Struct({
    viewers: Schema.Array(
      Schema.Struct({ id: Schema.Int, name: Schema.String })
    ),
  }),
  readOnly: true,
});

export const readApp = defineFunction({
  ...refusing(
    "Reads what a Marketplace app shows in the ticket sidebar, such as an order lookup, for a ticket."
  ),
  id: "zendesk::apps::read",
  input: Schema.Struct({
    account,
    app: text("The app's name, as the sidebar shows it."),
    ticket_id: ZendeskId,
  }),
  output: Schema.Struct({ content: text("What the app shows, as text.") }),
  readOnly: true,
});

export const placeCall = defineFunction({
  ...refusing("Places or answers a Zendesk Talk call."),
  id: "zendesk::calls::place",
  input: Schema.Struct({
    account,
    phone: text("The number to call, in international form."),
  }),
  output: Schema.Struct({ call_id: Schema.String }),
});

export const setUpTwoFactor = defineFunction({
  ...refusing("Turns on two-factor sign-in for the person's own Zendesk user."),
  id: "zendesk::me::two-factor::set-up",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ enabled: Schema.Boolean }),
});

export const changePassword = defineFunction({
  ...refusing(
    "Changes the person's Zendesk password to one kept in the secret store, named by reference."
  ),
  id: "zendesk::me::password::change",
  input: Schema.Struct({
    account,
    password: Schema.String.check(
      Schema.isPattern(/^secret:\/\/[A-Z][A-Z0-9_]*$/u)
    ).annotate({
      description:
        "Where the new password is kept: secret://NAME. Never the password.",
    }),
  }),
  output: Schema.Struct({ changed: Schema.Boolean }),
});

export const createApiToken = defineFunction({
  ...refusing(
    "Would create a Zendesk API token kept in the secret store under store_as. Zendesk stopped creating API tokens on 2026-10-27 and turns every remaining one off on 2027-04-30: use an OAuth client."
  ),
  id: "zendesk::api-tokens::create",
  input: Schema.Struct({
    account,
    description: Schema.String.check(Schema.isMinLength(1)),
    store_as: SecretName,
  }),
  output: Schema.Struct({ id: Schema.Int, secret: KeptAt }),
});

export const createOAuthClient = defineFunction({
  ...refusing(
    "Creates a Zendesk OAuth client and keeps its secret in the secret store under store_as; returns only where it is kept."
  ),
  id: "zendesk::oauth-clients::create",
  input: Schema.Struct({
    account,
    identifier: text("Its unique identifier, which is the client id."),
    name: text("The name people see on the consent page."),
    redirect_uris: Schema.Array(Schema.String),
    store_as: SecretName,
  }),
  output: Schema.Struct({ id: Schema.Int, secret: KeptAt }),
});

export const renewOAuthClientSecret = defineFunction({
  ...refusing(
    "Gives a Zendesk OAuth client a new secret and keeps it in the secret store under store_as; returns only where it is kept. The old secret stops working."
  ),
  id: "zendesk::oauth-clients::new-secret",
  input: Schema.Struct({ account, id: ZendeskId, store_as: SecretName }),
  output: Schema.Struct({ secret: KeptAt }),
});

export const storeWebhookSecret = defineFunction({
  ...refusing(
    "Keeps a webhook's signing secret in the secret store under store_as, so whatever checks the webhook's deliveries can read it there; returns only where it is kept."
  ),
  id: "zendesk::webhooks::signing-secret",
  input: Schema.Struct({
    account,
    id: text("The webhook's id."),
    store_as: SecretName,
  }),
  output: Schema.Struct({ secret: KeptAt }),
});
