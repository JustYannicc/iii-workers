// The OAuth clients whoever runs the engine gives connect for a suite: several of them, each with a
// name the person chose and a ref connect made, the first at each sign-in address its default. An
// account keeps the client it signed in with (its record's `client_ref`, and `client_id`), and is
// renewed with that client alone, never with whatever the default is now.
//
// One record per suite holds them all, so a name, the default and a client's id are changed
// together by compare-and-set. The single client kept before (`connect.operator-clients`) is read as
// a client named "Default", marked default, until the suite's record is first written: reading
// writes nothing, its secret reference stays the same, and older records bind their address on use.
import { randomBytes } from "node:crypto";

import { Effect, Option, Schema, Semaphore } from "effect";

import { appSuite, isForAgents } from "./apart.ts";
import { collection } from "./records.ts";

/** The single OAuth app kept per suite before clients had names. Its address can still be bound on first use. */
export const OperatorClient = Schema.Struct({
  client_id: Schema.String,
  client_secret: Schema.optionalKey(Schema.String),
  registered_redirect_uri: Schema.optionalKey(Schema.String),
  /**
   * Where the app signs people in: the issuer and token endpoint it was set for. Its id and
   * secret go there and nowhere else: a service registered again to sign in somewhere else, or an
   * account at another site, does not get them.
   */
  signs_in_at: Schema.optionalKey(Schema.String),
});
export const operatorClients = collection(
  "connect.operator-clients",
  OperatorClient
);

/** An app's second client, marked for agents at the provider: no app of its own, and gone with it. */
const AgentsClient = Schema.Struct({
  client_id: Schema.String,
  client_secret: Schema.optionalKey(Schema.String),
});

/** One OAuth client of a suite. Its secret is a reference (`secret://NAME`), never the value. */
export const OAuthClient = Schema.Struct({
  /** Connect's own id for it: random, never the service's client id. */
  client_ref: Schema.String,
  name: Schema.String,
  client_id: Schema.String,
  client_secret: Schema.optionalKey(Schema.String),
  registered_redirect_uri: Schema.optionalKey(Schema.String),
  signs_in_at: Schema.optionalKey(Schema.String),
  agents: Schema.optionalKey(AgentsClient),
  /** Absent on the client read from before names, until it is first changed. */
  created_at: Schema.optionalKey(Schema.String),
  updated_at: Schema.optionalKey(Schema.String),
});
export type Client = typeof OAuthClient.Type;

const SuiteClients = Schema.Struct({
  clients: Schema.Array(OAuthClient),
});
export type Clients = typeof SuiteClients.Type;

const suiteClients = collection("connect.oauth-clients", SuiteClients);

// Account and client records live in separate scopes. In Connect, keep their final check and
// write together when binding an account, removing a client or replacing its id. No provider
// request or secret-store write runs here.
export const withClientBindings = Semaphore.withPermits(
  Semaphore.makeUnsafe(1),
  1
);

/** The ref of the client read from before names: fixed, so reading it needs no write. */
export const LEGACY_REF = "legacy";
/** The name that client is given. */
export const LEGACY_NAME = "Default";

const NO_CLIENTS: Clients = { clients: [] };

const fromLegacy = (app: typeof OperatorClient.Type): Clients => ({
  clients: [{ ...app, client_ref: LEGACY_REF, name: LEGACY_NAME }],
});

/**
 * An app's clients as a suite signs in with them: its own, or, for a suite that signs in for agents,
 * the ones for agents in their place, without the apps that have none.
 */
export const asSuite = (view: Clients, suite: string): Clients =>
  isForAgents(suite)
    ? {
        clients: view.clients.flatMap(
          ({ agents, client_secret: _own, ...client }) =>
            agents === undefined ? [] : [{ ...client, ...agents }]
        ),
      }
    : view;

/** A suite's clients as they are kept, which is what a write changes. */
const keptClients = Effect.fnUntraced(function* keptClients(suite: string) {
  const stored = yield* suiteClients.get(appSuite(suite));
  if (Option.isSome(stored)) {
    return stored.value;
  }
  return Option.match(yield* operatorClients.get(appSuite(suite)), {
    onNone: () => NO_CLIENTS,
    onSome: fromLegacy,
  });
});

/**
 * A suite's clients: its record, or the client from before names, or none. Writes nothing. A suite
 * kept apart has none of its own: here and in every write below, its clients are the other suite's.
 */
export const clientsOf = (suite: string) =>
  keptClients(suite).pipe(Effect.map((view) => asSuite(view, suite)));

/** Whether the suite's clients are still the one read from before names: nothing written yet. */
export const stillLegacy = Effect.fnUntraced(function* stillLegacy(
  suite: string
) {
  return Option.isNone(yield* suiteClients.get(appSuite(suite)));
});

export const byRef = (view: Clients, ref: string) =>
  view.clients.find((client) => client.client_ref === ref);

/**
 * Whether a client serves a service that signs in at `at`: one set for there, or an older one with
 * no `signs_in_at`. The one rule for signing in with a client, renewing with it, listing it and
 * checking an import against it.
 */
export const clientServes = (
  client: { readonly signs_in_at?: string },
  at: string | undefined
) =>
  at !== undefined &&
  (client.signs_in_at === undefined || client.signs_in_at === at);

/** The client with this service client id that serves `at`: at most one, as add and update keep it. */
export const byClientId = (
  view: Clients,
  clientId: string,
  at: string | undefined
) =>
  view.clients.find(
    (client) => client.client_id === clientId && clientServes(client, at)
  );

/** One client id with its secret: an app's own, or its one for agents. */
export interface Held {
  readonly client_ref: string;
  readonly agents: boolean;
  readonly client_id: string;
  readonly client_secret?: string;
  readonly signs_in_at?: string;
}

const isSameHeld = (
  a: Pick<Held, "agents" | "client_ref">,
  b: Pick<Held, "agents" | "client_ref">
) => a.client_ref === b.client_ref && a.agents === b.agents;

const secretOf = (secret: string | undefined) =>
  secret === undefined ? {} : { client_secret: secret };

/** An app's own client id, and its one for agents where it has one. */
export const heldBy = (client: Client): readonly Held[] => {
  const { agents, client_ref, signs_in_at: at } = client;
  const place = at === undefined ? {} : { signs_in_at: at };
  const own: Held = {
    agents: false,
    client_id: client.client_id,
    client_ref,
    ...place,
    ...secretOf(client.client_secret),
  };
  return agents === undefined
    ? [own]
    : [
        own,
        {
          agents: true,
          client_id: agents.client_id,
          client_ref,
          ...place,
          ...secretOf(agents.client_secret),
        },
      ];
};

/** Every client id of the suite but `except`, an app's own and those for agents alike. */
export const heldBesides = (
  view: Clients,
  except?: Pick<Held, "agents" | "client_ref">
): readonly Held[] =>
  view.clients
    .flatMap(heldBy)
    .filter((held) => except === undefined || !isSameHeld(held, except));

/** Whether one of them has this client id where a client signs in; an unknown place is any. */
export const hasId = (
  held: readonly Held[],
  clientId: string,
  at: string | undefined
) =>
  held.some(
    (each) =>
      each.client_id === clientId &&
      (at === undefined ||
        each.signs_in_at === undefined ||
        each.signs_in_at === at)
  );

/** The first client at each sign-in address is its default. Removing it promotes the next. */
export const pickFor = (view: Clients, at: string | undefined) =>
  view.clients.find((client) => clientServes(client, at));

/** Replace a client in place, or put it first to make it the default at its own address. */
export const putClient = (
  view: Clients,
  client: Client,
  first: boolean
): Clients => {
  const others = view.clients.filter(
    (each) => each.client_ref !== client.client_ref
  );
  if (first) {
    return { clients: [client, ...others] };
  }
  if (others.length === view.clients.length) {
    return { clients: [...others, client] };
  }
  return {
    clients: view.clients.map((each) =>
      each.client_ref === client.client_ref ? client : each
    ),
  };
};

/** What an account record says of the client it signed in with. */
interface Bound {
  readonly client_ref?: string;
  readonly client_id?: string;
  readonly signed_in_at?: string;
}

/**
 * The client an account is bound to: by its `client_ref`, or, for an account from before refs, by
 * its client id where it signed in. `missing` when its ref names no client, or a client whose id
 * is no longer the account's; `none` when the account names no client connect was given (one the
 * worker registered itself, or none at all).
 */
export const boundClient = (
  view: Clients,
  record: Bound,
  accountAddress?: string
):
  | { readonly _tag: "client"; readonly client: Client }
  | { readonly _tag: "missing" }
  | { readonly _tag: "none" } => {
  if (record.client_ref !== undefined) {
    const client = byRef(view, record.client_ref);
    return client === undefined ||
      (record.client_id !== undefined && client.client_id !== record.client_id)
      ? { _tag: "missing" }
      : { _tag: "client", client };
  }
  if (record.client_id === undefined) {
    return { _tag: "none" };
  }
  // A record older than signed_in_at still has its own site. Never use default order
  // to disambiguate a client ID shared by two sites.
  const client = byClientId(
    view,
    record.client_id,
    record.signed_in_at ?? accountAddress
  );
  return client === undefined ? { _tag: "none" } : { _tag: "client", client };
};

/** Fields kept on an account after a sign-in or its first renewal with a named client. */
export const clientBinding = (
  ref: string | undefined
): { readonly client_ref?: string } =>
  ref === undefined ? {} : { client_ref: ref };

/** Whether an account is bound to this client. */
export const boundTo = (
  view: Clients,
  client: Client,
  record: Bound,
  accountAddress: string | undefined
) => {
  const bound = boundClient(view, record, accountAddress);
  return (
    bound._tag === "client" && bound.client.client_ref === client.client_ref
  );
};

/** A fresh ref for a client: 128 random bits, as hex. */
export const freshRef = () => randomBytes(16).toString("hex");

const folded = (name: string) => name.trim().toLowerCase();

/** Whether another client of the suite has this name, whatever its case. */
export const nameTaken = (view: Clients, name: string, except?: string) =>
  view.clients.some(
    (client) =>
      client.client_ref !== except && folded(client.name) === folded(name)
  );

/** A name for a client connect makes itself: `Default`, else `Default 2`, `Default 3`… */
export const freeName = (view: Clients) => {
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? LEGACY_NAME : `${LEGACY_NAME} ${n}`;
    if (!nameTaken(view, name)) {
      return name;
    }
  }
};

/** What a change of a suite's clients came to. */
export type Changed<W> =
  | {
      readonly _tag: "changed";
      readonly before: Clients;
      readonly after: Clients;
    }
  | { readonly _tag: "refused"; readonly why: W }
  | { readonly _tag: "raced" };

/** How often a change starts again when the suite's record was first written meanwhile. */
const MOST_CREATES = 3;

/**
 * Changes a suite's clients by compare-and-set: `change` answers the clients they become, or why
 * not, and is asked again on what is stored whenever another write came first. Nothing is written
 * unless it answers a change; a change that keeps losing (`raced`) writes nothing either. The first
 * change of a suite still on the client from before names writes its record, create-only.
 */
export const changeClients = <W>(
  suite: string,
  change: (view: Clients) => { readonly ok: Clients } | { readonly refused: W }
) =>
  Effect.gen(function* changeSuiteClients() {
    for (let attempt = 0; attempt < MOST_CREATES; attempt += 1) {
      if (yield* stillLegacy(suite)) {
        const before = yield* keptClients(suite);
        const next = change(before);
        if ("refused" in next) {
          return { _tag: "refused", why: next.refused } satisfies Changed<W>;
        }
        if (yield* suiteClients.create(appSuite(suite), next.ok)) {
          return {
            _tag: "changed",
            after: next.ok,
            before,
          } satisfies Changed<W>;
        }
        continue;
      }
      let refusal: { readonly why: W } | undefined;
      const swapped = yield* suiteClients.modify(appSuite(suite), (stored) => {
        const next = change(stored);
        if ("refused" in next) {
          refusal = { why: next.refused };
          return Option.none();
        }
        refusal = undefined;
        return Option.some(next.ok);
      });
      if (Option.isSome(swapped)) {
        return {
          _tag: "changed",
          after: swapped.value.after,
          before: swapped.value.before,
        } satisfies Changed<W>;
      }
      if (refusal !== undefined) {
        return { _tag: "refused", why: refusal.why } satisfies Changed<W>;
      }
      return { _tag: "raced" } satisfies Changed<W>;
    }
    return { _tag: "raced" } satisfies Changed<W>;
  });

/**
 * Binds a client set before where it signs in was kept to `at`, as an account is at its first
 * renewal, by compare-and-set: a client changed meanwhile is left as it is. The client from before
 * names, while it is still that, is bound in its own record, as it always was.
 */
export const bindPlace = Effect.fnUntraced(function* bindPlace(
  suite: string,
  ref: string,
  at: string
) {
  if (ref === LEGACY_REF && (yield* stillLegacy(suite))) {
    yield* operatorClients.modify(appSuite(suite), (current) =>
      current.signs_in_at === undefined
        ? Option.some({ ...current, signs_in_at: at })
        : Option.none()
    );
    return;
  }
  yield* changeClients(suite, (view) => {
    const client = byRef(view, ref);
    return client === undefined || client.signs_in_at !== undefined
      ? { refused: "unchanged" as const }
      : {
          ok: {
            ...view,
            clients: view.clients.map((each) =>
              each.client_ref === ref ? { ...each, signs_in_at: at } : each
            ),
          },
        };
  });
});

/** Every client secret reference any suite's clients name, old and new: never a key's. */
export const clientSecrets = Effect.gen(function* clientSecrets() {
  const named = (yield* suiteClients.list).flatMap((view) =>
    heldBesides(view).flatMap(({ client_secret: secret }) =>
      secret === undefined ? [] : [secret]
    )
  );
  const legacy = (yield* operatorClients.list).flatMap((app) =>
    app.client_secret === undefined ? [] : [app.client_secret]
  );
  return [...named, ...legacy];
});
