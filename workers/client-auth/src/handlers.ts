// The functions. Every refusal is the same NotAllowed, whatever its reason; the reason goes
// on the invocation's wide event as a word, never the key, its digest or a header.
import { engineClientsList } from "connect/contracts";
import { Effect, Option } from "effect";
import {
  call,
  callerName,
  CallFailed,
  CurrentInvocation,
  EvlogLogger,
  implement,
} from "iii-effect";

import { workersList } from "./callees.ts";
import type { Client } from "./clients.ts";
import {
  digestOf,
  isProxied,
  limitsFor,
  matching,
  namespaceOf,
  pinnedIn,
  sort,
} from "./clients.ts";
import {
  authenticate,
  check,
  NotAllowed,
  refuseObserver,
  self,
  status,
} from "./contracts.ts";
import { Deployment, grantableOn } from "./deployment.ts";
import { ALWAYS, FORBIDDEN } from "./grantable.ts";

/** How long connect or the engine may take to answer; past it, the call is refused. */
const LOOKUP = { timeout: "5 seconds" } as const;

/** connect's engine clients, sorted, read fresh: nothing here is cached. */
const clientsNow = Effect.gen(function* readClients() {
  const deployment = yield* Deployment;
  const listed = yield* call(
    engineClientsList,
    { supports_functions: true, supports_limits: true },
    LOOKUP
  ).pipe(
    // Keep the CallFailed code callers received before Connect's refusal was typed here.
    Effect.mapError((error) =>
      error._tag === "NotOwnerOf"
        ? new CallFailed({
            code: "undecodable_failure",
            functionId: engineClientsList.id,
            message: "Connect refused the engine client list.",
          })
        : error
    )
  );
  return sort(listed.clients, grantableOn(deployment));
});

/**
 * The name a client's own connection has, in the namespace the proxy holds it to: never one of this
 * worker's own namespace, so `callerName` would not name it.
 */
const clientsName = CurrentInvocation.pipe(
  Effect.map((invocation) => invocation?.caller?.worker ?? "")
);

/** The name of the connection with this id, read fresh from the engine; empty when it lists none. */
const nameOf = (workerId: string) =>
  call(workersList, {}, LOOKUP).pipe(
    Effect.map(
      ({ workers }) =>
        workers.find((worker) => worker.id === workerId)?.name ?? ""
    )
  );

/** The admitted client a connection's name pins, with the same key it signed in with. */
const pinnedClient = (name: string) =>
  Effect.gen(function* findPinned() {
    const pinned = pinnedIn(name);
    if (pinned === undefined) {
      return Option.none();
    }
    const { admitted } = yield* clientsNow;
    return Option.fromNullishOr(
      admitted.find(
        (client) =>
          client.id === pinned.id && client.generation === pinned.generation
      )
    );
  });

const hasOrigin = (headers: Readonly<Record<string, string>>) =>
  Object.keys(headers).some((name) => name.toLowerCase() === "origin");

/** Why a connection is refused, as one word for the wide event; undefined when it is admitted. */
const refusalOf = (
  input: {
    readonly endpoint?: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly registration_namespace?: boolean;
  },
  keyed: boolean,
  found: Client | undefined
) => {
  if (input.registration_namespace !== true) {
    return "proxy";
  }
  if (input.endpoint !== "/") {
    return "endpoint";
  }
  if (hasOrigin(input.headers)) {
    return "origin";
  }
  return keyed && found !== undefined ? undefined : "key";
};

export const authenticateLive = implement(authenticate, (input) =>
  Effect.gen(function* authenticateClient() {
    const log = yield* EvlogLogger;
    const deployment = yield* Deployment;
    const caller = yield* callerName;
    if (deployment.proxy === undefined || caller !== deployment.proxy) {
      log.set({ client_auth: { refused: "caller" } });
      return yield* new NotAllowed();
    }
    // The same work for every key: the digest, the list, a comparison with every client.
    const { digest, keyed } = digestOf(input.headers.authorization);
    const sorted = yield* clientsNow.pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          log.set({ client_auth: { list: "unavailable" } });
        })
      ),
      Effect.orElseSucceed(() => ({ admitted: [], refused: [] }))
    );
    const found = matching(sorted.admitted, digest);
    const refused = refusalOf(input, keyed, found);
    if (refused !== undefined || found === undefined) {
      log.set({ client_auth: { refused: refused ?? "key" } });
      return yield* new NotAllowed();
    }
    log.set({ client_auth: { client: found.id } });
    return {
      allow_function_registration: false,
      allowed_functions: [...found.functions, ...ALWAYS],
      context: { client: found.id },
      forbidden_functions: FORBIDDEN,
      namespaces: { default: [] },
      registration_namespace: namespaceOf(found),
    };
  })
);

export const selfLive = implement(self, () =>
  Effect.gen(function* ownGrant() {
    const log = yield* EvlogLogger;
    const client = yield* pinnedClient(yield* clientsName);
    if (Option.isNone(client)) {
      log.set({ client_auth: { refused: "not_a_client" } });
      return yield* new NotAllowed();
    }
    log.set({ client_auth: { client: client.value.id } });
    return {
      client: client.value.id,
      functions: [...client.value.functions, ...ALWAYS],
    };
  })
);

export const checkLive = implement(check, (input) =>
  Effect.gen(function* checkClient() {
    const log = yield* EvlogLogger;
    // Asked by a worker that serves clients, never by a client itself.
    const asking = yield* callerName;
    if (asking === undefined || isProxied(asking)) {
      log.set({ client_auth: { refused: "asker" } });
      return yield* new NotAllowed();
    }
    const client = yield* pinnedClient(yield* nameOf(input.worker_id));
    if (
      Option.isNone(client) ||
      !client.value.functions.includes(input.function_id)
    ) {
      log.set({
        client_auth: { asker: asking, refused: "not_allowed_now" },
      });
      return yield* new NotAllowed();
    }
    // The function says how it enforces limits, and the deployment's list has to agree: one that
    // does not say is never told a client it serves is limited, so it is refused instead.
    const deployment = yield* Deployment;
    const applies = grantableOn(deployment)(input.function_id);
    if (applies !== (input.applies ?? "none")) {
      log.set({ client_auth: { asker: asking, refused: "applies" } });
      return yield* new NotAllowed();
    }
    log.set({ client_auth: { asker: asking, client: client.value.id } });
    return {
      client: client.value.id,
      ...(input.applies !== undefined && {
        limits: limitsFor(client.value, input.applies),
      }),
    };
  })
);

export const refuseObserverLive = implement(refuseObserver, () =>
  Effect.fail(new NotAllowed())
);

export const statusLive = implement(status, () =>
  Effect.gen(function* statusNow() {
    const deployment = yield* Deployment;
    const { refused } = yield* clientsNow;
    return {
      grantable: deployment.grantable.size,
      proxy: deployment.proxy !== undefined,
      refused,
    };
  })
);
