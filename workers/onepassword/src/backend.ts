// The handlers. The three backend functions answer only the secrets worker, and answer every
// failure as a reply `{ error: { code, message } }` with a fixed message: never a value, never
// what the SDK said. The wide event gets the secret's name, the operation and the code.
import { Effect, Option, Redacted } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { Callers } from "./callers.ts";
import type { ErrorReply, StatusReason } from "./contracts.ts";
import { get, put, remove, status } from "./contracts.ts";
import { PROBLEMS, Refused, refusedBy } from "./refusals.ts";
import type { Problem } from "./refusals.ts";
import { settings } from "./settings.ts";
import { OnePassword } from "./store.ts";
import type { Vault } from "./store.ts";

type Reason = typeof StatusReason.Type;

/**
 * The items 1Password created for the running round trip's probe secret
 * (`onepassword::round-trip`), by reference, until this worker's own `delete` has removed each
 * one. Only the name in `probeNames` is kept here. (Reading an item back right after deleting it
 * can still succeed, so what counts as gone is the delete, not a read.)
 */
export const probeItems = new Set<string>();

/** The probe name of the round trip that is running, if one is. */
export const probeNames = new Set<string>();

/** The tag on every item this worker creates; it reads, replaces and deletes only those. */
export const TAG = "iii-secret";

/** The only worker these functions answer, in this worker's namespace. */
export const SECRETS_WORKER = "secrets";

/** `<vault id>/<item id>`: both are needed to reach the item; opaque to the secrets worker. */
const referenceTo = (vaultId: string, itemId: string) => `${vaultId}/${itemId}`;

const REFERENCE = /^(?<vault>[A-Za-z0-9]+)\/(?<item>[A-Za-z0-9]+)$/u;

export const parseReference = (reference: string) => {
  const match = REFERENCE.exec(reference.trim());
  const vault = match?.groups?.vault;
  const item = match?.groups?.item;
  return vault === undefined || item === undefined
    ? Effect.fail(new Refused({ problem: "reference_invalid" }))
    : Effect.succeed({ item, vault });
};

/** How long the vault a name resolved to is remembered, so a put does not list vaults each time. */
export const VAULT_REMEMBERED_MS = 10 * 60_000;
const vaultFound = new WeakMap<
  object,
  { readonly at: number; readonly name: string; readonly vault: Vault }
>();

/** The vault the `vault` setting names: by id, else by its one exact name. */
export const vaultNamed = (wanted: string) =>
  Effect.gen(function* resolveVault() {
    const name = wanted.trim();
    if (name === "") {
      return yield* new Refused({ problem: "vault_not_set" });
    }
    const store = yield* OnePassword;
    const known = vaultFound.get(store);
    if (
      known !== undefined &&
      known.name === name &&
      Date.now() - known.at < VAULT_REMEMBERED_MS
    ) {
      return known.vault;
    }
    const found = yield* listedVault(name);
    vaultFound.set(store, { at: Date.now(), name, vault: found });
    return found;
  });

/** The vault named `name` among those the service account sees. */
const listedVault = (name: string) =>
  Effect.gen(function* listVaults() {
    const store = yield* OnePassword;
    const vaults = yield* store.vaults.pipe(
      Effect.mapError(refusedBy("vault_not_found"))
    );
    const byId = vaults.find((vault) => vault.id === name);
    if (byId !== undefined) {
      return byId;
    }
    const byTitle = vaults.filter((vault) => vault.title === name);
    const [only] = byTitle;
    if (only === undefined) {
      return yield* new Refused({ problem: "vault_not_found" });
    }
    if (byTitle.length > 1) {
      return yield* new Refused({ problem: "vault_ambiguous" });
    }
    return only satisfies Vault;
  });

/**
 * Refuses a reference into any vault but the one the `vault` setting names: a reference that
 * reached another vault the service account sees would read or delete an item there.
 */
const inConfiguredVault = (vaultId: string) =>
  Effect.gen(function* sameVault() {
    const { vault: wanted } = yield* settings.get;
    const configured = yield* vaultNamed(wanted);
    if (configured.id !== vaultId) {
      return yield* new Refused({ problem: "reference_invalid" });
    }
  });

/** The item at the reference, when it is one this worker created; anything else is not found. */
const ownItem = (vault: string, item: string) =>
  Effect.gen(function* own() {
    const store = yield* OnePassword;
    const found = yield* store
      .read(vault, item)
      .pipe(Effect.mapError(refusedBy("secret_not_found")));
    if (!found.tags.includes(TAG)) {
      return yield* new Refused({ problem: "secret_not_found" });
    }
    return found;
  });

/** Forget cached answers on an authentication failure and return only fixed text. */
export const refusal = (problem: Problem) =>
  Effect.gen(function* refusalReply() {
    if (problem === "auth_failed") {
      const store = yield* OnePassword;
      recentStatus.delete(store);
      vaultFound.delete(store);
    }
    const [code, message] = PROBLEMS[problem];
    return { error: { code, message } } satisfies typeof ErrorReply.Type;
  });

/**
 * One backend call: admit only the secrets worker, run `body`, and answer a refusal as the
 * reply the secrets worker reads. The name, the operation and the code go on the wide event.
 */
const answer = <A, R>(
  op: "put" | "get" | "delete",
  name: string,
  callerId: string | undefined,
  body: Effect.Effect<A, Refused, R>
) =>
  Effect.gen(function* backendCall() {
    const log = yield* EvlogLogger;
    log.set({ secret: { name, op } });
    const callers = yield* Callers;
    const caller = yield* callers
      .nameOf(callerId)
      .pipe(Effect.mapError(() => new Refused({ problem: "caller_unknown" })));
    if (Option.getOrUndefined(caller) !== SECRETS_WORKER) {
      return yield* new Refused({ problem: "forbidden" });
    }
    return yield* body;
  }).pipe(
    Effect.catchTag("Refused", ({ cause, problem }) =>
      Effect.gen(function* refuse() {
        const reply = yield* refusal(problem);
        const log = yield* EvlogLogger;
        log.set({ secret: { code: reply.error.code } });
        if (cause !== undefined) {
          log.set({ onepassword: { cause } });
        }
        return reply;
      })
    )
  );

export const putLive = implement(put, (input) =>
  answer(
    "put",
    input.name,
    input._caller_worker_id,
    Effect.gen(function* store() {
      const log = yield* EvlogLogger;
      const op = yield* OnePassword;
      const value = Redacted.make(input.value);
      const { vault: wanted } = yield* settings.get;
      const vault = yield* vaultNamed(wanted);
      const item = yield* op
        .create({ tags: [TAG], title: input.name, value, vaultId: vault.id })
        .pipe(Effect.mapError(refusedBy("vault_not_found")));
      log.set({ secret: { created: true } });
      const reference = referenceTo(vault.id, item);
      if (probeNames.has(input.name)) {
        probeItems.add(reference);
      }
      return { reference };
    })
  )
);

export const getLive = implement(get, (input) =>
  answer(
    "get",
    input.name,
    input._caller_worker_id,
    Effect.gen(function* read() {
      const at = yield* parseReference(input.reference);
      const found = yield* ownItem(at.vault, at.item);
      // Read, but answered only from the configured vault.
      yield* inConfiguredVault(at.vault);
      const value = yield* Option.match(found.value, {
        onNone: () => Effect.fail(new Refused({ problem: "value_missing" })),
        onSome: Effect.succeed,
      });
      return { value: Redacted.value(value) };
    })
  )
);

export const removeLive = implement(remove, (input) =>
  answer(
    "delete",
    input.name,
    input._caller_worker_id,
    Effect.gen(function* drop() {
      const log = yield* EvlogLogger;
      const at = yield* parseReference(input.reference);
      const op = yield* OnePassword;
      // Gone already, or not this worker's: nothing is deleted.
      const owned = yield* ownItem(at.vault, at.item).pipe(
        Effect.as(true),
        Effect.catchIf(
          (refused) => refused.problem === "secret_not_found",
          () => Effect.succeed(false)
        )
      );
      // Deleted only in the configured vault.
      if (owned) {
        yield* inConfiguredVault(at.vault);
      }
      const deleted = owned
        ? yield* op.remove(at.vault, at.item).pipe(
            Effect.as(true),
            Effect.catchIf(
              (failure) => failure.kind === "not_found",
              () => Effect.succeed(false)
            ),
            Effect.mapError(refusedBy("secret_not_found"))
          )
        : false;
      log.set({ secret: { deleted } });
      if (probeNames.has(input.name) && deleted) {
        probeItems.delete(input.reference.trim());
      }
      return { deleted };
    })
  )
);

const STATUS_REASONS: ReadonlySet<string> = new Set<Reason>([
  "auth_failed",
  "permission_denied",
  "rate_limited",
  "token_file_exposed",
  "token_missing",
  "unreachable",
  "vault_ambiguous",
  "vault_not_found",
  "vault_not_set",
]);

const isStatusReason = (problem: Problem): problem is Problem & Reason =>
  STATUS_REASONS.has(problem);

/**
 * How long a status answer about the vault is reused: callers that poll it (a verify run, a page)
 * do not each cost a 1Password request. Keyed by the token's state and the `vault` setting, so
 * a new token or another vault is asked about at once.
 */
export const STATUS_CACHE_MS = 15_000;
const recentStatus = new WeakMap<
  object,
  { readonly at: number; readonly key: string; readonly reason: Reason }
>();

export const statusLive = implement(status, () =>
  Effect.gen(function* check() {
    const log = yield* EvlogLogger;
    const store = yield* OnePassword;
    const { vault: wanted } = yield* settings.get;
    const vault = wanted.trim() !== "";
    const tokenState = store.token();
    const key = `${tokenState}|${store.tokenTag()}|${wanted.trim()}`;
    const cached = recentStatus.get(store);
    const fresh =
      cached !== undefined &&
      cached.key === key &&
      Date.now() - cached.at < STATUS_CACHE_MS
        ? cached.reason
        : undefined;
    const reason: Reason =
      tokenState === "present"
        ? (fresh ??
          (yield* vaultNamed(wanted).pipe(
            Effect.as("ok" as const),
            Effect.catchTag("Refused", ({ cause, problem }) => {
              if (cause !== undefined) {
                log.set({ onepassword: { cause } });
              }
              return Effect.succeed(
                isStatusReason(problem) ? problem : "unreachable"
              );
            })
          )))
        : tokenState;
    if (tokenState === "present" && fresh === undefined) {
      recentStatus.set(store, { at: Date.now(), key, reason });
    }
    log.set({ vault: { cached: fresh !== undefined, reason } });
    return {
      reachable: reason === "ok",
      reason,
      token: tokenState === "present",
      vault,
    };
  })
);
