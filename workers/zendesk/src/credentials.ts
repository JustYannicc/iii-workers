import { given, ServiceRefused, ServiceUnavailable } from "connect/service";
// API tokens, OAuth clients and the tokens they gave out: listed and removed, never shown.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  dayOf,
  deleteApiToken,
  deleteOAuthClient,
  listApiTokens,
  listOAuthClients,
  listOAuthTokens,
  revokeOAuthToken,
  updateApiToken,
  updateOAuthClient,
} from "./credential-contracts.ts";
import {
  exactly,
  heldTo,
  notFound,
  peopleOf,
  sameAddress,
  sameSet,
} from "./held.ts";
import { listAll } from "./paging.ts";
import { maybe } from "./raw.ts";
import { service } from "./service.ts";

const read = <A>(
  account: string | undefined,
  path: string,
  schema: Schema.Codec<A, unknown>,
  query?: Readonly<Record<string, string>>
) => exactly({ account, method: "GET", path, query }).pipe(service.as(schema));

/** Delete one credential by its id, at `path` (a template of `{id}`). */
const remove = (account: string | undefined, path: string, id: number) =>
  Effect.gen(function* removeOne() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { removed: id } });
    yield* exactly({ account, method: "DELETE", params: { id }, path });
    return { removed: true };
  });

const offAlready = (reason: string) =>
  `the API token was turned off and no longer works; what failed is deleting it after that: ${reason}`;

/**
 * A token is turned off before it is deleted, so a deletion that failed leaves one that works no more.
 * The failure says that first; that nothing was sent would be true of the deletion alone.
 */
const turnedOff = <E>(failure: E): E | ServiceRefused | ServiceUnavailable => {
  if (failure instanceof ServiceRefused) {
    const { code, may_have_run, redirected_to, retry_after, status } = failure;
    return new ServiceRefused({
      ...given({ code, may_have_run, redirected_to, retry_after }),
      reason: offAlready(failure.reason),
      service: failure.service,
      status,
    });
  }
  return failure instanceof ServiceUnavailable
    ? new ServiceUnavailable({
        ...given({ may_have_run: failure.may_have_run }),
        reason: offAlready(failure.reason),
        service: failure.service,
      })
    : failure;
};

const ApiTokens = Schema.Struct({
  api_tokens: Schema.Array(
    Schema.Struct({
      active: maybe(Schema.Boolean),
      assigned_user_id: maybe(Schema.Int),
      created_at: Schema.String,
      description: maybe(Schema.String),
      id: Schema.Int,
      last_used: maybe(Schema.String),
      user_email: maybe(Schema.String),
      user_name: maybe(Schema.String),
    })
  ),
});
type ApiToken = (typeof ApiTokens.Type)["api_tokens"][number];

/** Every API token of the account, with who made each. */
const apiTokens = (account: string | undefined) =>
  read(account, "/api/v2/api_tokens.json", ApiTokens, {
    include_users: "true",
  }).pipe(Effect.map(({ api_tokens: tokens }) => tokens));

/** Who made a token, or null when Zendesk names nobody. */
const makerOf = ({ user_email: email, user_name: name }: ApiToken) =>
  [email, name].find((one) => (one ?? "") !== "") ?? null;

export const listApiTokensLive = implement(listApiTokens, ({ account }) =>
  apiTokens(account).pipe(
    Effect.map((tokens) => ({
      tokens: tokens.map((raw) => ({
        active: raw.active ?? true,
        assigned_user_id: raw.assigned_user_id ?? null,
        created_at: raw.created_at,
        description: raw.description ?? "",
        id: raw.id,
        last_used_at: raw.last_used ?? null,
        made_by: makerOf(raw),
      })),
    }))
  )
);

/** The API token of an id, called what the person read. */
const apiTokenNow = Effect.fnUntraced(function* apiTokenNow(input: {
  readonly account?: string | undefined;
  readonly description_now: string;
  readonly id: number;
}) {
  const all = yield* apiTokens(input.account);
  const now = all.find(({ id }) => id === input.id);
  if (now === undefined) {
    return yield* notFound("API token");
  }
  yield* heldTo("API token", (now.description ?? "") === input.description_now);
  return now;
});

// Zendesk removes only a token that is off: an active one is turned off first.
export const deleteApiTokenLive = implement(deleteApiToken, (input) =>
  Effect.gen(function* deleteApiTokenHandler() {
    yield* requirePersonApproval(deleteApiToken);
    const { account, id } = input;
    const now = yield* apiTokenNow(input);
    if (now.last_used === undefined) {
      // Not said is not never.
      return yield* notFound("API token");
    }
    const { assigned_user_id: assignee = null } = now;
    const [assigned = ""] = yield* peopleOf(
      account,
      "API token",
      assignee === null ? [] : [assignee],
      { withDeleted: true }
    );
    yield* heldTo(
      "API token",
      now.created_at === input.created_now &&
        dayOf(now.last_used ?? "") === dayOf(input.last_used_now ?? "") &&
        sameAddress(makerOf(now) ?? "", input.made_by_now ?? "") &&
        sameAddress(assigned, input.assigned_to_now ?? "")
    );
    yield* exactly({
      account,
      body: { api_token: { active: false } },
      method: "PUT",
      params: { id },
      path: `/api/v2/api_tokens/{id}.json`,
    });
    return yield* remove(account, "/api/v2/api_tokens/{id}.json", id).pipe(
      Effect.mapError(turnedOff)
    );
  })
);

const Clients = Schema.Struct({
  next_page: maybe(Schema.String),
  clients: Schema.Array(
    Schema.Struct({
      created_at: Schema.String,
      id: Schema.Int,
      company: maybe(Schema.String),
      identifier: Schema.String,
      name: Schema.String,
      redirect_uri: maybe(Schema.Array(Schema.String)),
      user_id: maybe(Schema.Int),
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
        company: raw.company === "" ? null : (raw.company ?? null),
        created_at: raw.created_at,
        id: raw.id,
        identifier: raw.identifier,
        name: raw.name,
        redirect_uris: raw.redirect_uri ?? [],
        user_id: raw.user_id ?? null,
      })),
      complete,
    }))
  )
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

const OneClient = Schema.Struct({
  client: Schema.Struct({
    assignee_id: maybe(Schema.Int),
    company: maybe(Schema.String),
    description: maybe(Schema.String),
    enforce_token_expiration: maybe(Schema.Boolean),
    id: Schema.Int,
    identifier: Schema.String,
    kind: maybe(Schema.String),
    name: Schema.String,
    redirect_uri: maybe(Schema.Array(Schema.String)),
    scope: maybe(Schema.String),
    scopes: maybe(Schema.Array(Schema.String)),
    user_id: maybe(Schema.Int),
  }),
});

/**
 * What a client is, but for its name and addresses, as a change sends it again: Zendesk does not say
 * that it keeps what is left out, and one without `scope` or `scopes`, which its pages name both, may ask
 * for every right. Its pages name `kind` and `assignee_id` too, but show no client with either when one
 * is read: they go back where they are there, and the line says that they may be reset.
 * https://developer.zendesk.com/api-reference/ticketing/oauth/oauth_clients/
 */
const restOf = ({
  assignee_id: agent,
  company,
  description,
  enforce_token_expiration: expires,
  kind,
  scope,
  scopes,
}: (typeof OneClient.Type)["client"]) =>
  given({
    assignee_id: agent ?? undefined,
    company: company ?? undefined,
    description: description ?? undefined,
    enforce_token_expiration: expires ?? undefined,
    kind: kind ?? undefined,
    scope: scope === "" ? undefined : (scope ?? undefined),
    // None is a client that is not limited.
    scopes: (scopes ?? []).length === 0 ? undefined : (scopes ?? undefined),
  });

const clientNow = (account: string | undefined, id: number) =>
  exactly({
    account,
    method: "GET",
    params: { id },
    path: `/api/v2/oauth/clients/{id}.json`,
  }).pipe(
    service.as(OneClient),
    Effect.map((found) => found.client)
  );

export const deleteOAuthClientLive = implement(deleteOAuthClient, (input) =>
  Effect.gen(function* deleteOAuthClientHandler() {
    yield* requirePersonApproval(deleteOAuthClient);
    const { account, id } = input;
    const now = yield* clientNow(account, id);
    const { user_id: maker = null } = now;
    const [madeBy = ""] = yield* peopleOf(
      account,
      "OAuth client",
      maker === null ? [] : [maker],
      { withDeleted: true }
    );
    yield* heldTo(
      "OAuth client",
      now.name === input.name_now &&
        now.identifier === input.identifier_now &&
        (now.company ?? "") === (input.company_now ?? "") &&
        sameAddress(madeBy, input.made_by_now ?? "")
    );
    return yield* remove(account, "/api/v2/oauth/clients/{id}.json", id);
  })
);

/**
 * The sign-in of an id, from the list it is in: the person's own, or every user's for an admin. Not
 * from its own address, whose answer keeps all of it under `token`, which connect blanks there.
 */
const tokenNow = Effect.fnUntraced(function* tokenNow(
  account: string | undefined,
  id: number
) {
  for (const query of [{}, { all: "true" }]) {
    const { items } = yield* listAll(
      { account, path: "/api/v2/oauth/tokens.json", query, send: exactly },
      Tokens,
      (page) => page.tokens
    );
    const found = items.find((one) => one.id === id);
    if (found !== undefined) {
      return found;
    }
  }
  return yield* notFound("sign-in");
});

export const revokeOAuthTokenLive = implement(revokeOAuthToken, (input) =>
  Effect.gen(function* revokeOAuthTokenHandler() {
    yield* requirePersonApproval(revokeOAuthToken);
    const { account, id } = input;
    const { client_id: client, user_id: user } = yield* tokenNow(account, id);
    if (
      client === undefined ||
      client === null ||
      user === undefined ||
      user === null
    ) {
      return yield* notFound("sign-in");
    }
    const [email = ""] = yield* peopleOf(account, "sign-in", [user], {
      withDeleted: true,
    });
    const { name } = yield* clientNow(account, client);
    yield* heldTo(
      "sign-in",
      email.toLowerCase() === input.user_email.toLowerCase() &&
        name === input.client_name
    );
    return yield* remove(account, "/api/v2/oauth/tokens/{id}.json", id);
  })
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
    yield* requirePersonApproval(updateApiToken);
    const log = yield* EvlogLogger;
    log.set({ zendesk: { api_token: input.id } });
    const now = yield* apiTokenNow(input);
    const { api_token: token } = yield* exactly({
      account: input.account,
      body: {
        api_token: given({
          // Zendesk does not say that it keeps the one left out.
          active: input.active ?? now.active ?? undefined,
          description: input.description ?? now.description ?? undefined,
        }),
      },
      method: "PUT",
      params: { id: input.id },
      path: `/api/v2/api_tokens/{id}.json`,
    }).pipe(service.as(OneToken));
    return {
      active: token.active ?? true,
      description: token.description ?? "",
      id: token.id,
    };
  })
);

export const updateOAuthClientLive = implement(updateOAuthClient, (input) =>
  Effect.gen(function* updateOAuthClientHandler() {
    yield* requirePersonApproval(updateOAuthClient);
    const log = yield* EvlogLogger;
    log.set({ zendesk: { oauth_client: input.id } });
    const now = yield* clientNow(input.account, input.id);
    const uris = now.redirect_uri ?? [];
    yield* heldTo(
      "OAuth client",
      now.name === input.name_now &&
        (input.redirect_uris_now === undefined ||
          sameSet(input.redirect_uris_now, uris))
    );
    const { client } = yield* exactly({
      account: input.account,
      body: {
        client: {
          ...restOf(now),
          name: input.name ?? now.name,
          ...given({
            redirect_uri: input.redirect_uris ?? now.redirect_uri ?? undefined,
          }),
        },
      },
      method: "PUT",
      params: { id: input.id },
      path: `/api/v2/oauth/clients/{id}.json`,
    }).pipe(service.as(OneClient));
    return {
      id: client.id,
      identifier: client.identifier,
      name: client.name,
      redirect_uris: client.redirect_uri ?? [],
    };
  })
);
