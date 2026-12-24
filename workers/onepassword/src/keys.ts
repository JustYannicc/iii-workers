// The keys a person put in the vault themselves, for the connect worker alone: their names, and the
// value of the one it is about to connect. The wide event gets counts and codes, never a title, a
// website or a value.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { refusal, vaultNamed } from "./backend.ts";
import { Callers } from "./callers.ts";
import { listKeys, releaseKey } from "./contracts.ts";
import { isPersons } from "./key-item.ts";
import { Refused, refusedBy } from "./refusals.ts";
import { settings } from "./settings.ts";
import { OnePassword } from "./store.ts";

/** The only worker these functions answer, in this worker's namespace. */
export const CONNECT_WORKER = "connect";

/** One call: admit only the connect worker, find the vault, and answer refusals as replies. */
const answer = <A, R>(
  op: "list" | "release",
  callerId: string | undefined,
  body: (vaultId: string) => Effect.Effect<A, Refused, R>
) =>
  Effect.gen(function* keysCall() {
    const log = yield* EvlogLogger;
    log.set({ keys: { op } });
    const callers = yield* Callers;
    const caller = yield* callers
      .nameOf(callerId)
      .pipe(Effect.mapError(() => new Refused({ problem: "caller_unknown" })));
    if (Option.getOrUndefined(caller) !== CONNECT_WORKER) {
      return yield* new Refused({ problem: "keys_forbidden" });
    }
    const { offer_keys: offered, vault: wanted } = yield* settings.get;
    if (!offered) {
      return yield* new Refused({ problem: "keys_not_offered" });
    }
    const vault = yield* vaultNamed(wanted);
    return yield* body(vault.id);
  }).pipe(
    Effect.catchTag("Refused", ({ problem }) =>
      Effect.gen(function* refuse() {
        const reply = yield* refusal(problem);
        const log = yield* EvlogLogger;
        log.set({ keys: { code: reply.error.code } });
        return reply;
      })
    )
  );

export const listKeysLive = implement(listKeys, (input) =>
  answer("list", input._caller_worker_id, (vaultId) =>
    Effect.gen(function* list() {
      const store = yield* OnePassword;
      const listed = yield* store
        .keys(vaultId)
        .pipe(Effect.mapError(refusedBy("vault_not_found")));
      const keys = listed
        .filter(isPersons)
        .map(({ id, title, websites }) => ({ id, title, websites }));
      const log = yield* EvlogLogger;
      log.set({ keys: { found: keys.length } });
      return { keys };
    })
  )
);

export const releaseKeyLive = implement(releaseKey, (input) =>
  answer("release", input._caller_worker_id, (vaultId) =>
    Effect.gen(function* release() {
      const store = yield* OnePassword;
      const item = yield* store
        .openKey(vaultId, input.id)
        .pipe(Effect.mapError(refusedBy("key_not_found")));
      if (!isPersons(item)) {
        return yield* new Refused({ problem: "key_not_found" });
      }
      const { title, value, websites } = item;
      if (value === undefined) {
        return yield* new Refused({ problem: "key_empty" });
      }
      const log = yield* EvlogLogger;
      log.set({ keys: { released: true } });
      return { title, value, websites };
    })
  )
);
