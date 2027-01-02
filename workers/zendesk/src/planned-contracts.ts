// What a person does in Zendesk's own pages that its Support API does not carry, or that needs
// connect to do more than it does. Each is a function with the input and output it will have;
// until its route is built it fails with NotOffered, which names that route.
import { SecretReference } from "connect/contracts";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval/contract";
import { quotedText, takesOnly } from "person-approval/line";

import { WrittenOut } from "./addresses.ts";
import { refused } from "./asking.ts";
import { NotOffered, refusing } from "./not-offered.ts";
import { service } from "./service.ts";
import { ZendeskId } from "./shapes.ts";
import { fitted, quoted, whole } from "./words.ts";

const { account } = service;
/** One that would reach somebody or change an account: it would ask the person first. */
const sending = (description: string) => ({
  ...refusing(description),
  error: Schema.Union([service.Failure, NeedsPersonApproval, NotOffered]),
});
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
  title: "Read a report (not offered)",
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
  title: "Show the bill (not offered)",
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
  title: "List live chats (not offered)",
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

export const {
  contract: replyToConversation,
  describe: describeReplyToConversation,
} = refused({
  title: "Reply in a live chat (not offered)",
  ...sending(
    "Answers in a messaging or live chat conversation, as the person."
  ),
  id: "zendesk::conversations::reply",
  input: Schema.Struct({
    account,
    id: text("The conversation's id."),
    text: Schema.String.check(Schema.isMinLength(1)),
  }),
  line: ({ account: as, id, text: said }) =>
    fitted(
      (most) =>
        `Answer ${quoted(said, most, quotedText)} in the Zendesk conversation ${whole(id)}: the customer reads it`,
      as
    ),
  onBehalf: "sends",
  output: Schema.Struct({ message_id: Schema.String }),
  refuses:
    "Zendesk's Support API does not carry messaging; its messaging API is not connected.",
});

export const ticketViewers = defineFunction({
  title: "See who has a ticket open (not offered)",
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
  title: "Read an app in Zendesk (not offered)",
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

export const { contract: placeCall, describe: describePlaceCall } = refused({
  title: "Place a call (not offered)",
  ...sending("Places or answers a Zendesk Talk call."),
  id: "zendesk::calls::place",
  input: Schema.Struct({
    account,
    phone: text("The number to call, in international form."),
  }),
  line: ({ account: as, phone }) =>
    fitted(
      () => `Call ${whole(phone)} through Zendesk Talk, which can cost money`,
      as
    ),
  onBehalf: "sends",
  output: Schema.Struct({ call_id: Schema.String }),
  refuses:
    "a call is audio in the person's own browser or phone, which no function carries.",
});

export const { contract: setUpTwoFactor, describe: describeSetUpTwoFactor } =
  refused({
    title: "Set up two-factor sign-in (not offered)",
    ...sending(
      "Turns on two-factor sign-in for the person's own Zendesk user."
    ),
    id: "zendesk::me::two-factor::set-up",
    input: Schema.Struct({ account }),
    line: ({ account: as }) =>
      fitted(() => "Turn on two-factor sign-in for your own Zendesk user", as),
    onBehalf: "administers",
    output: Schema.Struct({ enabled: Schema.Boolean }),
    refuses:
      "Zendesk proves the second factor with the person's own device, on its own sign-in pages.",
  });

export const { contract: changePassword, describe: describeChangePassword } =
  refused({
    title: "Change your password (not offered)",
    ...sending(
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
    line: ({ account: as, password }) =>
      fitted(
        () => `Change your own Zendesk password to the one kept at ${password}`,
        as
      ),
    onBehalf: "administers",
    output: Schema.Struct({ changed: Schema.Boolean }),
    refuses:
      "connect cannot read a password from the secret store into a request yet, and how the account is signed in to is the person's to change.",
  });

export const { contract: createApiToken, describe: describeCreateApiToken } =
  refused({
    title: "Create an API token (not offered)",
    ...sending(
      "Would create a Zendesk API token kept in the secret store under store_as. Zendesk stopped creating API tokens on 2026-10-27 and turns every remaining one off on 2027-04-30: use an OAuth client."
    ),
    id: "zendesk::api-tokens::create",
    input: Schema.Struct({
      account,
      description: Schema.String.check(Schema.isMinLength(1)),
      store_as: SecretName,
    }),
    line: ({ account: as, description, store_as: name }) =>
      fitted(
        (most) =>
          `Make the Zendesk API token ${quoted(description, most)}, which reaches the whole account, and keep it as secret://${name}`,
        as
      ),
    onBehalf: "sends",
    output: Schema.Struct({ id: Schema.Int, secret: KeptAt }),
    refuses: "Zendesk stopped creating API tokens on 2026-10-27.",
  });

export const {
  contract: createOAuthClient,
  describe: describeCreateOAuthClient,
} = refused({
  title: "Create an app for sign-in (not offered)",
  ...sending(
    "Creates a Zendesk OAuth client and keeps its secret in the secret store under store_as; returns only where it is kept."
  ),
  id: "zendesk::oauth-clients::create",
  input: Schema.Struct({
    account,
    identifier: text("Its unique identifier, which is the client id."),
    name: text("The name people see on the consent page."),
    redirect_uris: Schema.Array(WrittenOut),
    store_as: SecretName,
  }),
  line: (input) =>
    fitted(
      () =>
        `Make the Zendesk OAuth client ${whole(input.name)} (${whole(input.identifier)}), sending sign-ins to ${input.redirect_uris.map(whole).join(", ") || "nowhere"}, and keep its secret as secret://${input.store_as}`,
      input.account
    ),
  onBehalf: "sends",
  output: Schema.Struct({ id: Schema.Int, secret: KeptAt }),
  refuses:
    "a credential from Zendesk's answer cannot go straight into the secret store yet",
});

export const {
  contract: renewOAuthClientSecret,
  describe: describeRenewOAuthClientSecret,
} = refused({
  title: "Renew an app's secret (not offered)",
  ...sending(
    "Gives a Zendesk OAuth client a new secret and keeps it in the secret store under store_as; returns only where it is kept. The old secret stops working."
  ),
  id: "zendesk::oauth-clients::new-secret",
  input: Schema.Struct({ account, id: ZendeskId, store_as: SecretName }),
  line: ({ account: as, id, store_as: name }) =>
    fitted(
      () =>
        `Give the Zendesk OAuth client ${id} a new secret, kept as secret://${name}: whatever uses the old one is cut off`,
      as
    ),
  onBehalf: "sends",
  output: Schema.Struct({ secret: KeptAt }),
  refuses:
    "a credential from Zendesk's answer cannot go straight into the secret store yet",
});

export const storeWebhookSecret = defineFunction({
  title: "Keep a webhook's secret (not offered)",
  ...refusing(
    "Keeps a webhook's signing secret in the secret store under store_as, so whatever checks the webhook's deliveries can read it there; returns only where it is kept."
  ),
  id: "zendesk::webhooks::signing-secret",
  input: takesOnly(
    Schema.Struct({
      account,
      id: text("The webhook's id."),
      store_as: SecretName,
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({ secret: KeptAt }),
  refuses:
    "a webhook's signing secret cannot go straight into the secret store yet.",
});
