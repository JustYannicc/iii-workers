// Zendesk's own credentials, as an admin sees them in Admin Center: API tokens, OAuth clients and
// the tokens they gave out. Listing and removing them works; nothing here ever returns a token or
// a secret (connect withholds `secret` and `full_token` from every answer as well). Creating one
// is in planned-contracts.ts: it waits on connect to put the new credential into the secret store.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

import { service } from "./service.ts";
import { ZendeskId } from "./shapes.ts";

const { account, Failure } = service;
const Removed = Schema.Struct({ removed: Schema.Boolean });

export const listApiTokens = defineFunction({
  description:
    "Lists the Zendesk account's API tokens: which exist, what each is for, whether it is active. Admins only; never a token's value.",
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
    "Removes a Zendesk API token, so whatever used it can no longer reach the account.",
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
    "Removes a Zendesk OAuth client; every sign-in made through it stops working.",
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
    "Lists the sign-ins OAuth clients hold on the Zendesk account: which client, whose, with what scopes, last used when. Never a token.",
  error: Failure,
  id: "zendesk::oauth-tokens::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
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
    "Ends one sign-in an OAuth client holds on the Zendesk account, as removing an app from a profile does.",
  error: Failure,
  id: "zendesk::oauth-tokens::revoke",
  input: Schema.Struct({ account, id: ZendeskId }),
  output: Removed,
});
