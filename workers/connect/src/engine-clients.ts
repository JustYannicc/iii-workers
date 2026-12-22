// The clients of the engine's signed-in listener (an rbac-proxy instance whose auth function is
// client-auth): apps and devices that are not workers. Kept apart from the MCP door's clients, so a
// connect from before these records never reads one as a door client. Connect makes each bearer
// straight into the secret store and keeps only its digest; client-auth alone reads the digests.
import { createHash, randomBytes } from "node:crypto";

import { Effect, Option, Redacted, Result, Schema } from "effect";
import { call, CurrentInvocation, EvlogLogger, implement } from "iii-effect";
import { stateGet, stateList } from "iii-effect/state";

import { now, services } from "./accounts.ts";
import {
  engineClientsCreate,
  engineClientsList,
  engineClientsRevoke,
  ExactAccountRefused,
  KeptEngineClient,
  KeptMcpClient,
  NotOwnerOf,
} from "./contracts.ts";
import type { ClientLimit } from "./contracts.ts";
import { heldTo } from "./exact-account.ts";
import { unavailable as serviceUnavailable } from "./failures.ts";
import { DOOR_SCOPES } from "./mcp-clients.ts";
import { collection } from "./records.ts";
import { say } from "./said.ts";
import { engineBearerName } from "./secret-names.ts";
import { TokenStore } from "./token-store.ts";

/** The worker that checks bearers on the signed-in listener, and the only one answered. */
const CHECKER = "client-auth";

const ENGINE_SCOPE = "connect.engine-clients";
const clients = collection(ENGINE_SCOPE, KeptEngineClient);
/** The MCP door's clients without a list: a new engine client takes none of their ids. */
const doorClients = collection(DOOR_SCOPES.all, KeptMcpClient);

/** A scope's values as stored, before any decoding, so a record that fails its schema is still seen. */
const stored = (scope: string) =>
  call(stateList, { scope }).pipe(
    Effect.orDie,
    Effect.map((values): readonly unknown[] => values)
  );

const decodeKept = Schema.decodeUnknownOption(KeptEngineClient);

/** What every stored client holds, whatever else is wrong with it: the digest of its bearer. */
const decodeDigest = Schema.decodeUnknownOption(
  Schema.Struct({ digest: Schema.String })
);

const FUNCTION_ID = /^[a-z0-9][a-z0-9_-]*(?:::[a-z0-9][a-z0-9_-]*)+$/u;
const DIGEST = /^[0-9a-f]{64}$/u;
const MOST_FUNCTIONS = 256;
const LONGEST_FUNCTION = 128;

type Kept = typeof KeptEngineClient.Type;
type LeftOut = "broken" | "shared_digest" | "not_engine" | "limited";

/** Whether two limits are for one account on one host, which could then say different things. */
const repeats = (limits: readonly (typeof ClientLimit.Type)[]) =>
  new Set(
    limits.map(({ account, host, service }) =>
      [service, host, account].join(" ")
    )
  ).size !== limits.length;

const broken = (client: Kept) =>
  !DIGEST.test(client.digest) ||
  client.functions.length === 0 ||
  client.functions.length > MOST_FUNCTIONS ||
  new Set(client.functions).size !== client.functions.length ||
  !client.functions.every(
    (id) => id.length <= LONGEST_FUNCTION && FUNCTION_ID.test(id)
  ) ||
  new Set(client.doors).size !== client.doors.length ||
  repeats(client.scope ?? []);

/** Why a kept record is not answered, or undefined when it is. */
const leftOut = (
  client: Kept,
  shared: ReadonlySet<string>,
  limited: boolean
): LeftOut | undefined => {
  if (broken(client)) {
    return "broken";
  }
  if (shared.has(client.digest)) {
    return "shared_digest";
  }
  if (!client.doors.includes("engine")) {
    return "not_engine";
  }
  if (client.scope !== undefined && !limited) {
    return "limited";
  }
  return undefined;
};

/** Digests held by more than one record, whichever store each is in. */
const sharedDigests = (digests: readonly string[]) => {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const digest of digests) {
    if (seen.has(digest)) {
      shared.add(digest);
    }
    seen.add(digest);
  }
  return shared;
};

/** A client's id from its label: lowercase, dashes, and a number when the label is taken. */
const idFor = (label: string, taken: readonly string[]) => {
  const base =
    label
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-+|-+$/gu, "")
      .slice(0, 28)
      .replaceAll(/-+$/gu, "") || "client";
  let id = base;
  for (let more = 2; taken.includes(id); more += 1) {
    id = `${base}-${more}`;
  }
  return id;
};

const unavailable = () =>
  serviceUnavailable("engine-clients", say("mcp-clients.store-refused"));

export const engineClientsListLive = implement(engineClientsList, (input) =>
  Effect.gen(function* listEngineClients() {
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    if (caller !== CHECKER) {
      return yield* new NotOwnerOf({ worker: CHECKER });
    }
    const log = yield* EvlogLogger;
    // Read as stored: a record that does not decode is counted as broken, and its digest still
    // counts as held, so the record sharing it is left out too.
    const engineValues = yield* stored(ENGINE_SCOPE);
    // Every client of the MCP door, held to a list or not: a digest is one client's alone.
    const doorValues = [
      ...(yield* stored(DOOR_SCOPES.all)),
      ...(yield* stored(DOOR_SCOPES.bounded)),
    ];
    const shared = sharedDigests(
      [...engineValues, ...doorValues].flatMap((value) =>
        Option.toArray(decodeDigest(value)).map(({ digest }) => digest)
      )
    );
    const limited = input.supports_limits === true;
    const reasons: Record<string, number> = {};
    const answered = engineValues.flatMap((value) => {
      const decoded = decodeKept(value);
      const why = Option.isNone(decoded)
        ? "broken"
        : leftOut(decoded.value, shared, limited);
      if (why !== undefined || Option.isNone(decoded)) {
        const reason = why ?? "broken";
        reasons[reason] = (reasons[reason] ?? 0) + 1;
        return [];
      }
      const client = decoded.value;
      return [
        client.scope === undefined
          ? {
              digest: client.digest,
              functions: client.functions,
              id: client.id,
            }
          : {
              digest: client.digest,
              functions: client.functions,
              id: client.id,
              limits: client.scope,
            },
      ];
    });
    // Counts and reasons only: never a digest or a list of functions.
    log.set({
      connect: {
        engine_clients: { answered: answered.length, left_out: reasons },
      },
    });
    return { clients: answered };
  })
);

/**
 * Why a limit cannot be kept, as one word, or undefined when it can: it names an account connect
 * has, of a service whose requests it can hold to one account, on the host that account is on.
 */
const whyNotKept = Effect.fnUntraced(function* whyNotKept(
  limit: typeof ClientLimit.Type
) {
  const known = yield* services.get(limit.service);
  if (Option.isNone(known)) {
    return "service";
  }
  const held = yield* heldTo(known.value, "", {
    account_id: limit.account,
    host: limit.host,
  });
  return Result.isFailure(held) ? held.failure : undefined;
});

export const engineClientsCreateLive = implement(engineClientsCreate, (input) =>
  Effect.gen(function* createEngineClient() {
    const log = yield* EvlogLogger;
    // Before any bearer is made: a limit nothing can match would only surface as refused calls.
    const limits = input.limits ?? [];
    let why: string | undefined = repeats(limits) ? "repeated" : undefined;
    for (const limit of limits) {
      why ??= yield* whyNotKept(limit);
    }
    if (why !== undefined) {
      log.set({ connect: { refused: why } });
      return yield* new ExactAccountRefused();
    }
    const store = yield* TokenStore;
    const kept = yield* clients.list;
    const door = yield* doorClients.list;
    const id = idFor(input.label, [
      ...kept.map((client) => client.id),
      ...door.map((client) => client.id),
    ]);
    const bearer = randomBytes(32).toString("hex");
    const name = engineBearerName(id);
    const written = yield* store
      .write(name, Redacted.make(bearer), Option.none())
      .pipe(Effect.mapError(unavailable));
    if (!written) {
      return yield* unavailable();
    }
    const digest = createHash("sha256").update(bearer, "ascii").digest("hex");
    const at = yield* now;
    const made = yield* clients.create(id, {
      digest,
      doors: ["engine"],
      functions: [...new Set(input.functions)],
      id,
      label: input.label,
      made: at,
      ...(input.limits !== undefined && { scope: input.limits }),
    });
    if (!made) {
      // Another client took the id meanwhile: its bearer is not this one, so this one goes.
      yield* store.remove(name).pipe(Effect.ignore);
      return yield* unavailable();
    }
    log.set({ connect: { engine_client: id } });
    return { id, label: input.label };
  })
);

export const engineClientsRevokeLive = implement(engineClientsRevoke, (input) =>
  Effect.gen(function* revokeEngineClient() {
    const log = yield* EvlogLogger;
    const store = yield* TokenStore;
    // Read as stored: a record that no longer decodes is still taken back. A failed read fails the
    // call and removes nothing.
    const known = yield* call(stateGet, {
      key: input.id,
      scope: ENGINE_SCOPE,
    }).pipe(Effect.orDie);
    if (known === null || known === undefined) {
      return { revoked: false };
    }
    // The record first, so client-auth stops taking the bearer even if the store is slow to forget it.
    yield* clients.remove(input.id);
    yield* store.remove(engineBearerName(input.id)).pipe(
      Effect.tapError((failure) =>
        Effect.logWarning(
          `the bearer of ${input.id} stays in the secret store: ${failure.reason}`
        )
      ),
      Effect.ignore
    );
    log.set({ connect: { engine_client: input.id } });
    return { revoked: true };
  })
);
