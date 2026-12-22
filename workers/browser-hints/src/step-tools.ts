import type { Catalog, Match } from "./catalog.ts";
import type { tools, visit } from "./contracts.ts";

type Generation = typeof tools.input.Type;
interface Step {
  step: number;
  ids: ReadonlySet<string>;
}
const keyOf = ({ session_id, turn_id }: Generation | typeof visit.input.Type) =>
  JSON.stringify([session_id, turn_id]);

// Pre-generate carries the tools allowed by this turn, even in agent_call mode.
// Intersect with the latest inventory again when the browser returns.
export const stepTools = () => {
  const steps = new Map<string, Step>();
  const set = (input: Generation, catalog: Catalog) => {
    const key = keyOf(input);
    steps.delete(key);
    if (input.own_namespace !== "default") {
      return;
    }
    const names = new Set(input.generate.tools.map((tool) => tool.name));
    const ids = new Set<string>();
    for (const match of catalog.values()) {
      if (!match.connected) {
        continue;
      }
      for (const fn of match.functions) {
        if (names.has(fn.function_id)) {
          ids.add(fn.function_id);
        }
      }
    }
    if (ids.size === 0) {
      return;
    }
    steps.set(key, { step: input.step, ids });
    if (steps.size > 512) {
      const first = steps.keys().next();
      if (first.done !== true) {
        steps.delete(first.value);
      }
    }
  };
  const get = (input: typeof visit.input.Type, catalog: Catalog) => {
    const current = steps.get(keyOf(input));
    if (current?.step !== input.step) {
      return;
    }
    const allowed = new Map<string, Match>();
    for (const [host, match] of catalog) {
      if (!match.connected) {
        continue;
      }
      const functions = match.functions.filter((fn) =>
        current.ids.has(fn.function_id)
      );
      if (functions.length > 0) {
        allowed.set(host, { ...match, functions });
      }
    }
    return allowed;
  };
  return { get, set };
};
