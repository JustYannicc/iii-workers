import { given } from "connect/service";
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
  updateApiToken,
  updateOAuthClient,
} from "./credential-contracts.ts";
import { listAll } from "./paging.ts";
import { maybe } from "./raw.ts";
import { service } from "./service.ts";

const read = <A>(
  account: string | undefined,
  path: string,
  schema: Schema.Codec<A, unknown>
) => service.send({ account, method: "GET", path }).pipe(service.as(schema));

/** Delete one credential by its id, at `path` (a template of `{id}`). */
const remove = (account: string | undefined, path: string, id: number) =>
  Effect.gen(function* removeOne() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { removed: id } });
    yield* service.send({ account, method: "DELETE", params: { id }, path });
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

// Zendesk removes only a token that is off: an active one is turned off first.
export const deleteApiTokenLive = implement(deleteApiToken, ({ account, id }) =>
  service
    .send({
      account,
      body: { api_token: { active: false } },
      method: "PUT",
      params: { id },
      path: `/api/v2/api_tokens/{id}.json`,
    })
    .pipe(Effect.andThen(remove(account, "/api/v2/api_tokens/{id}.json", id)))
);

const Clients = Schema.Struct({
  next_page: maybe(Schema.String),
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
  listAll(
    { account, path: "/api/v2/oauth/clients.json" },
    Clients,
    (page) => page.clients
  ).pipe(
    Effect.map(({ complete, items }) => ({
      clients: items.map((raw) => ({
        created_at: raw.created_at,
        id: raw.id,
        identifier: raw.identifier,
        name: raw.name,
        redirect_uris: raw.redirect_uri ?? [],
      })),
      complete,
    }))
  )
);

export const deleteOAuthClientLive = implement(
  deleteOAuthClient,
  ({ account, id }) => remove(account, "/api/v2/oauth/clients/{id}.json", id)
);

const Tokens = Schema.Struct({
  next_page: maybe(Schema.String),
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

export const listOAuthTokensLive = implement(
  listOAuthTokens,
  ({ account, all }) =>
    listAll(
      {
        account,
        path: "/api/v2/oauth/tokens.json",
        ...(all === true ? { query: { all: "true" } } : {}),
      },
      Tokens,
      (page) => page.tokens
    ).pipe(
      Effect.map(({ complete, items }) => ({
        complete,
        tokens: items.map((raw) => ({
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
  ({ account, id }) => remove(account, "/api/v2/oauth/tokens/{id}.json", id)
);

const OneToken = Schema.Struct({
  api_token: Schema.Struct({
    active: maybe(Schema.Boolean),
    description: maybe(Schema.String),
    id: Schema.Int,
  }),
});

export const updateApiTokenLive = implement(updateApiToken, (input) =>
  Effect.gen(function* updateApiTokenHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { api_token: input.id } });
    const { api_token: token } = yield* service
      .send({
        account: input.account,
        body: {
          api_token: given({
            active: input.active,
            description: input.description,
          }),
        },
        method: "PUT",
        params: { id: input.id },
        path: `/api/v2/api_tokens/{id}.json`,
      })
      .pipe(service.as(OneToken));
    return {
      active: token.active ?? true,
      description: token.description ?? "",
      id: token.id,
    };
  })
);

const OneClient = Schema.Struct({
  client: Schema.Struct({
    id: Schema.Int,
    identifier: Schema.String,
    name: Schema.String,
    redirect_uri: maybe(Schema.Array(Schema.String)),
  }),
});

export const updateOAuthClientLive = implement(updateOAuthClient, (input) =>
  Effect.gen(function* updateOAuthClientHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { oauth_client: input.id } });
    const { client } = yield* service
      .send({
        account: input.account,
        body: {
          client: given({
            name: input.name,
            redirect_uri: input.redirect_uris,
          }),
        },
        method: "PUT",
        params: { id: input.id },
        path: `/api/v2/oauth/clients/{id}.json`,
      })
      .pipe(service.as(OneClient));
    return {
      id: client.id,
      identifier: client.identifier,
      name: client.name,
      redirect_uris: client.redirect_uri ?? [],
    };
  })
);
