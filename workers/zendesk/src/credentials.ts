// API tokens, OAuth clients and the tokens they gave out: listed and removed, never shown.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  deleteApiToken,
  deleteOAuthClient,
  listApiTokens,
  listOAuthClients,
  listOAuthTokens,
  revokeOAuthToken,
} from "./credential-contracts.ts";
import { maybe } from "./raw.ts";
import { service } from "./service.ts";

const read = <A>(
  account: string | undefined,
  path: string,
  schema: Schema.Codec<A, unknown>
) => service.send({ account, method: "GET", path }).pipe(service.as(schema));

const remove = (account: string | undefined, path: string, id: number) =>
  Effect.gen(function* removeOne() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { removed: id } });
    yield* service.send({ account, method: "DELETE", path });
    return { removed: true };
  });

const ApiTokens = Schema.Struct({
  api_tokens: Schema.Array(
    Schema.Struct({
      active: maybe(Schema.Boolean),
      created_at: Schema.String,
      description: maybe(Schema.String),
      id: Schema.Int,
    })
  ),
});

export const listApiTokensLive = implement(listApiTokens, ({ account }) =>
  read(account, "/api/v2/api_tokens.json", ApiTokens).pipe(
    Effect.map(({ api_tokens: tokens }) => ({
      tokens: tokens.map((raw) => ({
        active: raw.active ?? true,
        created_at: raw.created_at,
        description: raw.description ?? "",
        id: raw.id,
      })),
    }))
  )
);

export const deleteApiTokenLive = implement(deleteApiToken, ({ account, id }) =>
  remove(account, `/api/v2/api_tokens/${id}.json`, id)
);

const Clients = Schema.Struct({
  clients: Schema.Array(
    Schema.Struct({
      created_at: Schema.String,
      id: Schema.Int,
      identifier: Schema.String,
      name: Schema.String,
      redirect_uri: maybe(Schema.Array(Schema.String)),
    })
  ),
});

export const listOAuthClientsLive = implement(listOAuthClients, ({ account }) =>
  read(account, "/api/v2/oauth/clients.json", Clients).pipe(
    Effect.map(({ clients }) => ({
      clients: clients.map((raw) => ({
        created_at: raw.created_at,
        id: raw.id,
        identifier: raw.identifier,
        name: raw.name,
        redirect_uris: raw.redirect_uri ?? [],
      })),
    }))
  )
);

export const deleteOAuthClientLive = implement(
  deleteOAuthClient,
  ({ account, id }) => remove(account, `/api/v2/oauth/clients/${id}.json`, id)
);

const Tokens = Schema.Struct({
  tokens: Schema.Array(
    Schema.Struct({
      client_id: maybe(Schema.Int),
      created_at: Schema.String,
      id: Schema.Int,
      scopes: maybe(Schema.Array(Schema.String)),
      used_at: maybe(Schema.String),
      user_id: maybe(Schema.Int),
    })
  ),
});

export const listOAuthTokensLive = implement(listOAuthTokens, ({ account }) =>
  read(account, "/api/v2/oauth/tokens.json", Tokens).pipe(
    Effect.map(({ tokens }) => ({
      tokens: tokens.map((raw) => ({
        client_id: raw.client_id ?? null,
        created_at: raw.created_at,
        id: raw.id,
        scopes: raw.scopes ?? [],
        used_at: raw.used_at ?? null,
        user_id: raw.user_id ?? null,
      })),
    }))
  )
);

export const revokeOAuthTokenLive = implement(
  revokeOAuthToken,
  ({ account, id }) => remove(account, `/api/v2/oauth/tokens/${id}.json`, id)
);
