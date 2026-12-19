import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import { action, query } from "iii-effect-ui";
import { configChangeId } from "iii-effect/client";

import { items, removeOrphan } from "../../src/contracts.ts";

export const inventory = query(items, {}, [configChangeId("onepassword")]);
export const confirming = Atom.make<string | null>(null);

const remove = action(removeOrphan);

// Removal cannot be observed. Refresh explicitly, even on a lost reply.
export const removeOne = Atom.fn<string>()((id, get) =>
  Effect.gen(function* removeAndRead() {
    const outcome = yield* Effect.exit(get.setResult(remove, { id }));
    get.refresh(inventory);
    yield* Effect.ignore(get.result(inventory, { suspendOnWaiting: true }));
    return yield* outcome;
  })
);
