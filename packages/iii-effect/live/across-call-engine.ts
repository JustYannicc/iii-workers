// What the across-call proof reads from the engine and how it checks: the engine's own functions,
// polling, the trace tree's spans, and a tally of failed checks.
import { Effect, Schedule, Schema } from "effect";

import { defineFunction } from "../src/index.ts";

/** Every call of the proof goes through the engine. */
export const remote = { dispatch: "remote" } as const;

let failures = 0;
export const check = (label: string, ok: boolean, seen?: unknown) => {
  console.log(
    `${ok ? "ok    " : "FAILED"} ${label}${ok || seen === undefined ? "" : ` (saw ${JSON.stringify(seen)})`}`
  );
  if (!ok) {
    failures += 1;
  }
};

// --- the engine's own functions -------------------------------------------------------------
const engineFn = <I>(id: string, input: Schema.Codec<I, I>) =>
  defineFunction({ description: id, id, input, output: Schema.Unknown });
const ByTrace = Schema.Struct({ trace_id: Schema.String });
export const tracesTree = engineFn("engine::traces::tree", ByTrace);
export const logsList = engineFn("engine::logs::list", ByTrace);
export const functionsInfo = engineFn(
  "engine::functions::info",
  Schema.Struct({ function_id: Schema.String })
);
export const observersList = engineFn(
  "engine::observers::list",
  Schema.Struct({ worker: Schema.String })
);

/** Run `effect` until `done` holds for its result, every 250 ms for at most 20 s. */
export const poll = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  done: (a: A) => boolean
) =>
  effect.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("250 millis"),
      times: 80,
      until: done,
    })
  );

interface SpanNode {
  readonly name: string;
  readonly span_id: string;
  readonly parent_span_id?: string;
  readonly service_name?: string;
  readonly children?: readonly SpanNode[];
}
const isNode = (value: unknown): value is SpanNode =>
  typeof value === "object" && value !== null && "span_id" in value;
export const spansOf = (tree: unknown): SpanNode[] => {
  const roots =
    typeof tree === "object" && tree !== null && "roots" in tree
      ? tree.roots
      : [];
  const out: SpanNode[] = [];
  const walk = (node: unknown) => {
    if (!isNode(node)) {
      return;
    }
    out.push(node);
    for (const child of node.children ?? []) {
      walk(child);
    }
  };
  for (const root of Array.isArray(roots) ? roots : []) {
    walk(root);
  }
  return out;
};

/** JSON with every object's keys sorted: the engine stores a schema with its keys reordered. */
export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, child: unknown) =>
    typeof child === "object" && child !== null && !Array.isArray(child)
      ? Object.fromEntries(
          Object.entries(child).toSorted(([a], [b]) => a.localeCompare(b))
        )
      : child
  );

/** How many checks failed so far. */
export const failureCount = () => failures;
