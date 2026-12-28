// The keys a person put in the vault themselves, for the connect worker alone: their names, and the
// value of the one it is about to connect or to copy for another worker, which is a setting of its
// own. The wide event gets counts and codes, never a title, a website or a value.
import { Effect } from "effect";
import { callerConnection, EvlogLogger, implement } from "iii-effect";

import { refusal, vaultNamed } from "./backend.ts";
import { Callers } from "./callers.ts";
import { listKeys, releaseKey } from "./contracts.ts";
import { isPersons } from "./key-item.ts";
import { Refused, refusedBy } from "./refusals.ts";
import { settings } from "./settings.ts";
import { OnePassword } from "./store.ts";

/** The only worker these functions answer, in this worker's namespace. */
export const CONNECT_WORKER = "connect";

/** What the person turned on beside finding their keys. */
interface Offered {
  readonly copies: boolean;
}

/** One call: admit only the connect worker, see what is offered, and answer refusals as replies. */
const answer = <A, R>(
  op: "list" | "release",
  body: (
    offered: Offered,
    /** The vault's id: 1Password may be asked for it. */
    vaultId: Effect.Effect<string, Refused, OnePassword>
  ) => Effect.Effect<A, Refused, R>
) =>
  Effect.gen(function* keysCall() {
    const log = yield* EvlogLogger;
    log.set({ keys: { op } });
    const connection = yield* callerConnection;
    const callers = yield* Callers;
    const isConnect = yield* callers
      .isWorker(CONNECT_WORKER, connection)
      .pipe(Effect.mapError(() => new Refused({ problem: "caller_unknown" })));
    if (!isConnect) {
      return yield* new Refused({ problem: "keys_forbidden" });
    }
    const {
      copy_keys: copies,
      offer_keys: offered,
      vault: wanted,
    } = yield* settings.get;
    if (!offered) {
      return yield* new Refused({ problem: "keys_not_offered" });
    }
    return yield* body(
      { copies },
      Effect.map(vaultNamed(wanted), ({ id }) => id)
    );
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

export const listKeysLive = implement(listKeys, ({ without_keys: isBare }) =>
  answer("list", ({ copies }, vaultId) =>
    Effect.gen(function* list() {
      const also = copies ? { copies: true as const } : {};
      if (isBare === true) {
        return { ...also, keys: [] };
      }
      const store = yield* OnePassword;
      const listed = yield* store
        .keys(yield* vaultId)
        .pipe(Effect.mapError(refusedBy("vault_not_found")));
      const keys = listed
        .filter(isPersons)
        .map(({ id, title, websites }) => ({ id, title, websites }));
      const log = yield* EvlogLogger;
      log.set({ keys: { found: keys.length } });
      return { ...also, keys };
    })
  )
);

export const releaseKeyLive = implement(releaseKey, (input) =>
  answer("release", ({ copies }, vaultId) =>
    Effect.gen(function* release() {
      if (input.for === "copy" && !copies) {
        return yield* new Refused({ problem: "copies_not_offered" });
      }
      const store = yield* OnePassword;
      const item = yield* store
        .openKey(yield* vaultId, input.id)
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
