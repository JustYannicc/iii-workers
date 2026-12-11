// Zendesk's own credentials, as an admin sees them in Admin Center: API tokens, OAuth clients and
// the sign-ins they gave out. Listing, editing and removing them works. Each handler copies out
// only the fields its output names, so no token or secret is returned; connect also withholds
// `secret`, `full_token` and `refresh_token` from every answer. Zendesk ended API tokens: none
// can be created since 2026-10-27, and every remaining one is turned off on 2027-04-30.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { service } from "./service.ts";
import { ZendeskId } from "./shapes.ts";

const { account, Failure } = service;
const Removed = Schema.Struct({ removed: Schema.Boolean });
const Complete = Schema.Boolean.annotate({
  description:
    "false when the list was cut after 2000 entries; true when it is all of them.",
});

export const listApiTokens = defineFunction({
  description:
    "Lists the Zendesk account's API tokens: which exist, what each is for, whether it is active. Admins only; never a token's value. Zendesk turns every API token off on 2027-04-30 and drops these calls then.",
  error: Failure,
  id: "zendesk::api-tokens::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    tokens: Schema.Array(
      Schema.Struct({
        active: Schema.Boolean,
        created_at: Schema.String,
        description: Schema.String,
        id: Schema.Int,
      })
    ),
  }),
  readOnly: true,
});

export const deleteApiToken = defineFunction({
  description:
    "Removes a Zendesk API token, so whatever used it can no longer reach the account. Zendesk removes only a token that is off, so an active one is turned off first.",
  error: Failure,
  id: "zendesk::api-tokens::delete",
  input: Schema.Struct({ account, id: ZendeskId }),
  output: Removed,
});

export const updateApiToken = defineFunction({
  description:
    "Changes what a Zendesk API token is described as, or turns it off or on again. Never shows its value.",
  error: Failure,
  id: "zendesk::api-tokens::update",
  input: Schema.Struct({
    account,
    active: Schema.optionalKey(Schema.Boolean),
    description: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
    id: ZendeskId,
  }),
  output: Schema.Struct({
    active: Schema.Boolean,
    description: Schema.String,
    id: Schema.Int,
  }),
});

export const listOAuthClients = defineFunction({
  description:
    "Lists the Zendesk account's OAuth clients: name, client id and where each may send people back. Never a client secret.",
  error: Failure,
  id: "zendesk::oauth-clients::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    complete: Complete,
    clients: Schema.Array(
      Schema.Struct({
        created_at: Schema.String,
        id: Schema.Int,
        identifier: Schema.String.annotate({ description: "The client id." }),
        name: Schema.String,
        redirect_uris: Schema.Array(Schema.String),
      })
    ),
  }),
  readOnly: true,
});

export const deleteOAuthClient = defineFunction({
  description:
    "Removes a Zendesk OAuth client; every sign-in made through it stops working. If it is the client connect signs in with for this Zendesk, this account's own connection ends too, until an admin makes a new client and the operator gives it to connect.",
  error: Failure,
  id: "zendesk::oauth-clients::delete",
  input: Schema.Struct({ account, id: ZendeskId }),
  output: Removed,
});

export const updateOAuthClient = defineFunction({
  description:
    "Changes a Zendesk OAuth client's name or the addresses it may send people back to. Never shows its secret.",
  error: Failure,
  id: "zendesk::oauth-clients::update",
  input: Schema.Struct({
    account,
    id: ZendeskId,
    name: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
    redirect_uris: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  output: Schema.Struct({
    id: Schema.Int,
    identifier: Schema.String,
    name: Schema.String,
    redirect_uris: Schema.Array(Schema.String),
  }),
});

export const listOAuthTokens = defineFunction({
  description:
    "Lists the sign-ins OAuth clients hold on the Zendesk account: which client, whose, with what scopes, last used when. The person's own unless all is true, which admins may ask for. Never a token.",
  error: Failure,
  id: "zendesk::oauth-tokens::list",
  input: Schema.Struct({
    account,
    all: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "true for every user's sign-ins on the account (admins only); the person's own unless given.",
      })
    ),
  }),
  output: Schema.Struct({
    complete: Complete,
    tokens: Schema.Array(
      Schema.Struct({
        client_id: Schema.NullOr(Schema.Int),
        created_at: Schema.String,
        id: Schema.Int,
        scopes: Schema.Array(Schema.String),
        used_at: Schema.NullOr(Schema.String),
        user_id: Schema.NullOr(Schema.Int),
      })
    ),
  }),
  readOnly: true,
});

export const revokeOAuthToken = defineFunction({
  description:
    "Ends one sign-in an OAuth client holds on the Zendesk account, as removing an app from a profile does. If it is the sign-in connect holds for this account, this account's own connection ends too, until the person signs in again.",
  error: Failure,
  id: "zendesk::oauth-tokens::revoke",
  input: Schema.Struct({ account, id: ZendeskId }),
  output: Removed,
});
