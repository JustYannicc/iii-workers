// The page manages named OAuth clients and can still set a default with the original form.
// A client can be removed or change its id only while no account is bound to it.
import { Effect, Struct } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement, raise } from "iii-effect";

import {
  accountsOfApp,
  findAppSuite,
  now,
  publicUrl,
  signsInAt,
  updateAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { callbackUri } from "./callback.ts";
import {
  addClient,
  clientsChanged,
  hasConsentPage,
  keepClientSecretFn,
  removeClient,
  setClient,
  updateClient,
} from "./contracts.ts";
import { serviceRejected } from "./failures.ts";
import { checkSoon } from "./first-checks.ts";
import { notKept, secretFor, secretShared } from "./kept-client-secrets.ts";
import type { GivenSecret } from "./kept-client-secrets.ts";
import { boundAccounts, prepareAnswer } from "./oauth-client-list.ts";
import {
  byClientId,
  byRef,
  changeClients,
  withClientBindings,
  clientsOf,
  putClient,
  freeName,
  freshRef,
  nameTaken,
} from "./oauth-clients.ts";
import type { Client, Clients } from "./oauth-clients.ts";
import { ownPlace } from "./place.ts";
import { awaitsAppSecret, worksWithoutSecret } from "./proof.ts";
import { say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import { atSite, isSite } from "./sites.ts";

/**
 * The suite a call is about, and its service at the site given when its clients belong to one
 * site, refused when that site is not one of the service's or the service takes no client.
 */
const appAt = Effect.fnUntraced(function* appAt(input: {
  readonly service: string;
  readonly site?: string | undefined;
}) {
  const found = yield* findAppSuite(input.service);
  if (found.service.site !== undefined) {
    const site = input.site?.toLowerCase();
    if (site === undefined || !isSite(found.service, site, yield* ownPlace)) {
      return yield* serviceRejected(
        say("services.apps-one-site", { suite: suiteNameOf(found.service) })
      );
    }
  }
  // The client belongs to the issuer it was registered with, at its site.
  const service = atSite(found.service, input.site?.toLowerCase());
  if (!hasConsentPage(service)) {
    return yield* serviceRejected(
      say("services.takes-key", { suite: suiteNameOf(service) })
    );
  }
  return { service, suite: found.suite };
});
type App = Effect.Success<ReturnType<typeof appAt>>;

/** Changes a suite's clients, refusing in connect's words when the change does not land. */
const commit = Effect.fnUntraced(function* commit(
  suite: string,
  change: Parameters<typeof changeClients<Said>>[1]
) {
  const said = suiteNameOf({ id: suite });
  const changed = yield* changeClients<Said>(suite, change).pipe(
    // A state call that fails is a defect in connect's records: nothing was written, and that is
    // said, never what the state worker answered.
    Effect.catchDefect(() =>
      serviceRejected(say("oauth-clients.not-changed", { suite: said }))
    )
  );
  if (changed._tag === "refused") {
    return yield* serviceRejected(changed.why);
  }
  if (changed._tag === "raced") {
    return yield* serviceRejected(say("oauth-clients.raced", { suite: said }));
  }
  return changed.after;
});

/** Recheck bindings at the write, after any new secret has been kept. */
const commitWithAccounts = (
  suite: string,
  change: (
    current: Clients,
    records: readonly AccountRecord[]
  ) => { readonly ok: Clients } | { readonly refused: Said }
) =>
  Effect.gen(function* commitBound() {
    const records = yield* accountsOfApp(suite);
    const after = yield* commit(suite, (current) => change(current, records));
    return { after, records };
  }).pipe(withClientBindings);

const withSecret = (client: Client, reference: string | undefined): Client => {
  if (reference !== undefined) {
    return { ...client, client_secret: reference };
  }
  const { client_secret: _gone, ...rest } = client;
  return rest;
};

/**
 * After a suite's clients changed, looks again at its accounts that lacked their app's client
 * secret: one that still works has nothing against it until it is renewed, one that ended is
 * renewed now.
 */
const recheck = Effect.fnUntraced(function* recheck(suite: string) {
  for (const record of (yield* accountsOfApp(suite)).filter(awaitsAppSecret)) {
    yield* updateAccount(record, (current) =>
      worksWithoutSecret(current)
        ? Struct.omit(current, ["check_retry", "last_error"])
        : current
    );
    yield* checkSoon(record);
  }
});

/** A new ID gets its own client. The old default may still have a sign-in in progress. */
const setDefault = Effect.fnUntraced(function* setDefault(
  app: App,
  clientId: string,
  given: GivenSecret | undefined
) {
  const { service, suite } = app;
  const at = signsInAt(service.auth);
  const sited = service.site !== undefined;
  const view = yield* clientsOf(suite);
  const before = byClientId(view, clientId, at);
  const reference =
    given === undefined
      ? undefined
      : yield* secretFor(given, { at, sited, suite }, view, before);
  const stamp = yield* now;
  const registered = callbackUri(yield* publicUrl);
  const addedRef = freshRef();
  const answer = yield* prepareAnswer(suite);
  const records = yield* accountsOfApp(suite);
  const after = yield* commit(suite, (current) => {
    const same = byClientId(current, clientId, at);
    if (
      service.identity?.from === "withings" &&
      reference === undefined &&
      same?.client_secret === undefined
    ) {
      return {
        refused: say("oauth-clients.secret-required", {
          suite: suiteNameOf(service),
        }),
      };
    }
    const ref = same?.client_ref ?? addedRef;
    if (reference !== undefined && secretShared(current, reference, ref)) {
      return {
        refused: say("oauth-clients.secret-shared", {
          suite: suiteNameOf(service),
        }),
      };
    }
    if (same !== undefined) {
      const kept = reference === undefined ? same : withSecret(same, reference);
      return {
        ok: putClient(
          current,
          {
            ...kept,
            registered_redirect_uri: registered,
            signs_in_at: at,
            updated_at: stamp,
          },
          true
        ),
      };
    }
    const added = withSecret(
      {
        client_id: clientId,
        client_ref: addedRef,
        registered_redirect_uri: registered,
        created_at: stamp,
        name: freeName(current),
        signs_in_at: at,
        updated_at: stamp,
      },
      reference
    );
    return {
      ok: putClient(current, added, true),
    };
  });
  const [chosen] = after.clients;
  if (chosen === undefined) {
    return yield* serviceRejected(
      say("oauth-clients.raced", { suite: suiteNameOf(service) })
    );
  }
  yield* recheck(suite);
  return yield* answer(after, chosen.client_ref, records);
});

export const clientsChangedLive = implement(clientsChanged, (event) =>
  Effect.succeed(event)
);

/** Tells every open Connections page that a suite's clients changed. Never fails. */
const tellClients = (suite: string) =>
  raise(clientsChanged, { suite }).pipe(
    Effect.catchTag("CallFailed", () =>
      Effect.logWarning("nobody was told that an OAuth client changed")
    )
  );

export const setClientLive = implement(setClient, (input) =>
  Effect.gen(function* setClientHandler() {
    const log = yield* EvlogLogger;
    const app = yield* appAt(input);
    log.set({ connect: { client_change: "set", suite: app.suite } });
    const saved = yield* setDefault(app, input.client_id, input.client_secret);
    log.set({ connect: { client_ref: saved.client_ref } });
    return saved;
  })
);

export const keepClientSecretLive = implement(keepClientSecretFn, (input) =>
  Effect.gen(function* keepClientSecretHandler() {
    const log = yield* EvlogLogger;
    const app = yield* appAt(input);
    log.set({ connect: { client_change: "keep-secret", suite: app.suite } });
    // Connect deletes nothing here: a secret this save or another displaced or left half made
    // stays in the store, unreferenced, until it is removed there.
    const saved = yield* setDefault(app, input.client_id, {
      pasted: input.secret,
    }).pipe(Effect.catchDefect(() => notKept()));
    log.set({ connect: { client_ref: saved.client_ref } });
    return saved;
  })
);

export const addClientLive = implement(addClient, (input) =>
  Effect.gen(function* addClientHandler() {
    const log = yield* EvlogLogger;
    const app = yield* appAt({ service: input.suite, site: input.site });
    const { service, suite } = app;
    log.set({ connect: { client_change: "add", suite } });
    const said = suiteNameOf(service);
    const at = signsInAt(service.auth);
    const view = yield* clientsOf(suite);
    const whyNot = (current: Clients): Said | undefined => {
      if (service.identity?.from === "withings" && input.secret === undefined) {
        return say("oauth-clients.secret-required", { suite: said });
      }
      if (nameTaken(current, input.name)) {
        return say("oauth-clients.name-taken", { suite: said });
      }
      return byClientId(current, input.client_id, at) === undefined
        ? undefined
        : say("oauth-clients.id-taken", { suite: said });
    };
    const early = whyNot(view);
    if (early !== undefined) {
      return yield* serviceRejected(early);
    }
    const reference =
      input.secret === undefined
        ? undefined
        : yield* secretFor(
            input.secret,
            { at, sited: service.site !== undefined, suite },
            view,
            undefined
          );
    const stamp = yield* now;
    const registered = callbackUri(yield* publicUrl);
    const ref = freshRef();
    const answer = yield* prepareAnswer(suite);
    const records = yield* accountsOfApp(suite);
    const after = yield* commit(suite, (current) => {
      const why =
        whyNot(current) ??
        (reference !== undefined && secretShared(current, reference)
          ? say("oauth-clients.secret-shared", { suite: said })
          : undefined);
      if (why !== undefined) {
        return { refused: why };
      }
      const added = withSecret(
        {
          client_id: input.client_id,
          client_ref: ref,
          registered_redirect_uri: registered,
          created_at: stamp,
          name: input.name.trim(),
          signs_in_at: at,
          updated_at: stamp,
        },
        reference
      );
      return { ok: putClient(current, added, input.make_default === true) };
    });
    log.set({ connect: { client_ref: ref } });
    yield* recheck(suite);
    yield* tellClients(suite);
    return yield* answer(after, ref, records);
  })
);

/** The suite a change of one of its clients is about, refused when it takes no client. */
const suiteFor = Effect.fnUntraced(function* suiteFor(given: string) {
  const { service, suite } = yield* findAppSuite(given);
  if (!hasConsentPage(service)) {
    return yield* serviceRejected(
      say("services.takes-key", { suite: suiteNameOf(service) })
    );
  }
  return { service, suite };
});

export const updateClientLive = implement(updateClient, (input) =>
  Effect.gen(function* updateClientHandler() {
    const log = yield* EvlogLogger;
    const { service, suite } = yield* suiteFor(input.suite);
    const ref = input.client_ref;
    log.set({ connect: { client_change: "update", client_ref: ref, suite } });
    const said = suiteNameOf(service);
    const view = yield* clientsOf(suite);
    const whyNot = (
      current: Clients,
      records: readonly AccountRecord[]
    ): Said | undefined => {
      const client = byRef(current, ref);
      if (client === undefined) {
        return say("oauth-clients.unknown", { suite: said });
      }
      if (input.name !== undefined && nameTaken(current, input.name, ref)) {
        return say("oauth-clients.name-taken", { suite: said });
      }
      if (
        input.client_id === undefined ||
        input.client_id === client.client_id
      ) {
        return undefined;
      }
      // A client id is the client's identity at the service: an account's refresh token works
      // only with the one it was issued to, so it never changes under an account.
      const bound = boundAccounts(current, client, records, service).length;
      if (bound > 0) {
        return say(
          bound === 1 ? "oauth-clients.id-bound-one" : "oauth-clients.id-bound",
          { count: bound }
        );
      }
      const taken = current.clients.some(
        (other) =>
          other.client_ref !== ref &&
          other.client_id === input.client_id &&
          (other.signs_in_at === undefined ||
            client.signs_in_at === undefined ||
            other.signs_in_at === client.signs_in_at)
      );
      return taken ? say("oauth-clients.id-taken", { suite: said }) : undefined;
    };
    if (
      input.name === undefined &&
      input.client_id === undefined &&
      input.secret === undefined &&
      input.make_default === undefined
    ) {
      return yield* serviceRejected(say("oauth-clients.nothing"));
    }
    const early = whyNot(view, yield* accountsOfApp(suite));
    if (early !== undefined) {
      return yield* serviceRejected(early);
    }
    const before = byRef(view, ref);
    const at =
      before?.signs_in_at ??
      (service.site === undefined ? signsInAt(service.auth) : undefined);
    if (input.secret !== undefined && at === undefined) {
      return yield* serviceRejected(
        say("services.apps-one-site", { suite: said })
      );
    }
    const reference =
      input.secret === undefined || at === undefined
        ? undefined
        : yield* secretFor(
            input.secret,
            { at, sited: service.site !== undefined, suite },
            view,
            before
          );
    const stamp = yield* now;
    const active = callbackUri(yield* publicUrl);
    const answer = yield* prepareAnswer(suite);
    const committed = yield* commitWithAccounts(suite, (current, records) => {
      const why =
        whyNot(current, records) ??
        (reference !== undefined && secretShared(current, reference, ref)
          ? say("oauth-clients.secret-shared", { suite: said })
          : undefined);
      const client = byRef(current, ref);
      if (why !== undefined || client === undefined) {
        return {
          refused: why ?? say("oauth-clients.unknown", { suite: said }),
        };
      }
      // A name-only change changes the name alone: the id, the secret and the default stay.
      const changed: Types.Mutable<Client> = { ...client, updated_at: stamp };
      if (input.name !== undefined) {
        changed.name = input.name.trim();
      }
      if (input.client_id !== undefined) {
        if (input.client_id !== client.client_id) {
          changed.registered_redirect_uri = active;
          // Another app, where apps have no secret: the old one's would go along with its id.
          if (service.connecting?.app_from?.no_secret === true) {
            delete changed.client_secret;
          }
        }
        changed.client_id = input.client_id;
      }
      if (reference !== undefined) {
        changed.client_secret = reference;
      }
      return { ok: putClient(current, changed, input.make_default === true) };
    });
    yield* recheck(suite);
    yield* tellClients(suite);
    return yield* answer(committed.after, ref, committed.records);
  })
);

export const removeClientLive = implement(removeClient, (input) =>
  Effect.gen(function* removeClientHandler() {
    const log = yield* EvlogLogger;
    const { service, suite } = yield* suiteFor(input.suite);
    const ref = input.client_ref;
    log.set({ connect: { client_change: "remove", client_ref: ref, suite } });
    const said = suiteNameOf(service);
    yield* commitWithAccounts(suite, (current, records) => {
      const client = byRef(current, ref);
      if (client === undefined) {
        return { refused: say("oauth-clients.unknown", { suite: said }) };
      }
      // Every account bound to it would lose the only client its refresh token works with.
      const bound = boundAccounts(current, client, records, service).length;
      if (bound > 0) {
        return {
          refused: say(
            bound === 1
              ? "oauth-clients.remove-bound-one"
              : "oauth-clients.remove-bound",
            { count: bound }
          ),
        };
      }
      const left = current.clients.filter((each) => each.client_ref !== ref);
      return { ok: { clients: left } };
    });
    return { client_ref: ref, suite };
  })
);
