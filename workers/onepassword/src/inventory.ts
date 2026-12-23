import { Effect, Schema } from "effect";
import {
  call,
  CurrentInvocation,
  defineFunction,
  EvlogLogger,
  implement,
} from "iii-effect";

import { parseReference, refusal, vaultNamed } from "./backend.ts";
import { items } from "./contracts.ts";
import { TAG } from "./item.ts";
import { Refused, refusedBy } from "./refusals.ts";
import { settings } from "./settings.ts";
import { OnePassword } from "./store.ts";

const backendReferences = defineFunction({
  description: "All current item references for the calling backend.",
  id: "secrets::backend-references",
  input: Schema.Struct({}),
  output: Schema.Struct({ references: Schema.Array(Schema.String) }),
});

export const itemsLive = implement(items, ({ includeReferenced }) =>
  Effect.gen(function* inventory() {
    const log = yield* EvlogLogger;
    if ((yield* CurrentInvocation)?.caller?.worker !== "iii-cli:call") {
      return yield* new Refused({ problem: "caller_refused" });
    }
    const store = yield* OnePassword;
    const { vault: wanted } = yield* settings.get;
    const vault = yield* vaultNamed(wanted);
    const listed = yield* store
      .items(vault.id)
      .pipe(Effect.mapError(refusedBy("vault_not_found")));
    // Read the index last so a newer item cannot be compared with an older index.
    const { references } = yield* call(backendReferences, {}).pipe(
      Effect.mapError(() => new Refused({ problem: "index_unavailable" }))
    );
    const live = new Set<string>();
    for (const reference of references) {
      const at = yield* parseReference(reference);
      if (at.vault === vault.id) {
        live.add(at.item);
      }
    }
    const rows = [];
    for (const { vaultId, tags, id, title, createdAt, updatedAt } of listed) {
      if (vaultId === vault.id && tags.includes(TAG)) {
        const referenced = live.has(id);
        if (includeReferenced === true || !referenced) {
          rows.push({ createdAt, id, referenced, title, updatedAt });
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
