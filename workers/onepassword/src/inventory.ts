import { Clock, Effect, Option, Schema } from "effect";
import {
  call,
  CONSOLE_PREFIX,
  CurrentInvocation,
  defineFunction,
  EvlogLogger,
  implement,
} from "iii-effect";

import {
  parseReference,
  refusal,
  SECRETS_WORKER,
  TAG,
  vaultNamed,
} from "./backend.ts";
import { Callers } from "./callers.ts";
import { items, RemovalFailed, removeOrphan } from "./contracts.ts";
import { Refused, refusedBy } from "./refusals.ts";
import { settings } from "./settings.ts";
import { OnePassword } from "./store.ts";

const backendReferences = defineFunction({
  description: "All current item references for the calling backend.",
  id: "secrets::backend-references",
  input: Schema.Struct({}),
  output: Schema.Struct({ references: Schema.Array(Schema.String) }),
});

const consoleCaller = (name: string | undefined) =>
  name?.startsWith(CONSOLE_PREFIX) === true &&
  name.length > CONSOLE_PREFIX.length;

const liveItems = (vaultId: string) =>
  Effect.gen(function* readIndex() {
    const { references } = yield* call(backendReferences, {}).pipe(
      Effect.mapError(() => new Refused({ problem: "index_unavailable" }))
    );
    const live = new Set<string>();
    for (const reference of references) {
      const at = yield* parseReference(reference);
      if (at.vault === vaultId) {
        live.add(at.item);
      }
    }
    return live;
  });

const earliestRemoval = (createdAt: number, hours: number) =>
  createdAt + hours * 3_600_000;

export const itemsLive = implement(items, ({ includeReferenced }) =>
  Effect.gen(function* inventory() {
    const log = yield* EvlogLogger;
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    const page = consoleCaller(caller);
    if (!page && caller !== "iii-cli:call") {
      return yield* new Refused({ problem: "caller_refused" });
    }
    const store = yield* OnePassword;
    const { vault: wanted, orphanAgeHours } = yield* settings.get;
    const vault = yield* vaultNamed(wanted);
    const listed = yield* store
      .items(vault.id)
      .pipe(Effect.mapError(refusedBy("vault_not_found")));
    // Read the index last so a newer item cannot be compared with an older index.
    const live = yield* liveItems(vault.id);
    const now = yield* Clock.currentTimeMillis;
    const rows = [];
    for (const { vaultId, tags, id, title, createdAt, updatedAt } of listed) {
      if (vaultId === vault.id && tags.includes(TAG)) {
        const referenced = live.has(id);
        if (includeReferenced === true || !referenced) {
          const removableAt = earliestRemoval(createdAt, orphanAgeHours);
          const row = { createdAt, id, referenced, title, updatedAt };
          rows.push(
            page && !referenced && now < removableAt
              ? { ...row, removableAt }
              : row
          );
        }
      }
    }
    log.set({ inventory: { count: rows.length } });
    return { items: rows };
  }).pipe(
    Effect.catchTag("Refused", ({ problem }) =>
      Effect.gen(function* refused() {
        const reply = yield* refusal(problem);
        const log = yield* EvlogLogger;
        log.set({ inventory: { code: reply.error.code } });
        return reply;
      })
    )
  )
);

const mayRemove = (callerId: string | undefined) =>
  Effect.gen(function* allowed() {
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    if (consoleCaller(caller)) {
      return true;
    }
    if (caller !== SECRETS_WORKER) {
      return false;
    }
    const callers = yield* Callers;
    const name = yield* callers
      .nameOf(callerId)
      .pipe(Effect.mapError(() => new Refused({ problem: "caller_unknown" })));
    return Option.getOrUndefined(name) === SECRETS_WORKER;
  });

// Run inside the store's write queue. Read fresh overviews (no concealed fields),
// check the current setting and ask secrets last, even if the page just listed the item.
const unreferenced = (vaultId: string, id: string) =>
  Effect.gen(function* check() {
    const store = yield* OnePassword;
    const listed = yield* store
      .items(vaultId)
      .pipe(Effect.mapError(refusedBy("vault_not_found")));
    const matches = listed.filter(
      (item) => item.vaultId === vaultId && item.id === id
    );
    const [item] = matches;
    if (
      matches.length !== 1 ||
      item === undefined ||
      !item.tags.includes(TAG) ||
      !Number.isSafeInteger(item.createdAt) ||
      item.createdAt <= 0
    ) {
      return false;
    }
    const { vault, orphanAgeHours } = yield* settings.get;
    if (
      (yield* vaultNamed(vault)).id !== vaultId ||
      (yield* Clock.currentTimeMillis) <
        earliestRemoval(item.createdAt, orphanAgeHours)
    ) {
      return false;
    }
    return !(yield* liveItems(vaultId)).has(id);
  });

export const removeOrphanLive = implement(removeOrphan, (input) =>
  Effect.gen(function* removeOne() {
    const log = yield* EvlogLogger;
    if (!(yield* mayRemove(input._caller_worker_id))) {
      return yield* new Refused({ problem: "caller_refused" });
    }
    const { id } = input;
    if (id.toLowerCase() === "all") {
      return yield* new Refused({ problem: "reference_invalid" });
    }
    const store = yield* OnePassword;
    const vault = yield* vaultNamed((yield* settings.get).vault);
    const removed = yield* store
      .removeIf(vault.id, id, unreferenced(vault.id, id))
      .pipe(
        Effect.catchTag("StoreFailed", (error) =>
          error.kind === "not_found"
            ? Effect.succeed(false)
            : Effect.fail(refusedBy("secret_not_found")(error))
        )
      );
    const ids = removed ? [id] : [];
    log.set({ removal: { count: ids.length } });
    return { count: ids.length, ids };
  }).pipe(
    Effect.catchTag("Refused", ({ problem }) =>
      Effect.gen(function* failed() {
        const {
          error: { code },
        } = yield* refusal(problem);
        const log = yield* EvlogLogger;
        log.set({ removal: { code } });
        return yield* new RemovalFailed({ code });
      })
    )
  )
);
