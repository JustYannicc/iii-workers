// Add claimed scopes and their private accessors to iii-effect's in-memory state.
// Tests can inspect or seed the backing store directly, outside the worker.
import { Predicate, Schema } from "effect";
import type { MemoryState } from "iii-effect";
import { stateSwap, stateTake } from "iii-effect/state";

const claim = Schema.decodeUnknownSync(
  Schema.Struct({
    functions_prefix: Schema.String,
    scopes: Schema.Array(Schema.String),
  })
);

export const withJournalScopes = (
  state: MemoryState,
  { keepNulls = false } = {}
): MemoryState => {
  const owners = new Map<string, string>();
  return (id, payload) => {
    if (id === "state::claim-namespace") {
      const { functions_prefix: worker, scopes } = claim(payload);
      for (const scope of scopes) {
        if (owners.has(scope) && owners.get(scope) !== worker) {
          throw new Error("scope already reserved");
        }
        owners.set(scope, worker);
      }
      return { value: { claimed: true } };
    }
    const scope = Predicate.hasProperty(payload, "scope")
      ? String(payload.scope)
      : "";
    const owner = owners.get(scope);
    if (owner === undefined) {
      return state(id, payload);
    }
    if (id.startsWith("state::")) {
      throw new Error("public call to a reserved scope");
    }
    if (!id.startsWith(`${owner}::state::`)) {
      return;
    }
    const fn = id.slice(owner.length + 2);
    const answer = state(fn, payload);
    if (fn !== stateSwap.id) {
      return answer;
    }
    const result = Schema.decodeUnknownSync(stateSwap.output)(answer?.value);
    if (
      !keepNulls &&
      result.swapped &&
      Predicate.hasProperty(payload, "value") &&
      payload.value === null
    ) {
      state(stateTake.id, payload);
    }
    return {
      value: {
        ...result,
        durable:
          Predicate.hasProperty(payload, "durable") && payload.durable === true,
      },
    };
  };
};
