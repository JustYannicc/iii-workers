// Which functions of ours Google has a tool of its own for, and which it has none for: a table held
// against the worker's own list and, by `pnpm tool-schemas --check`, against the tools Google lists.
import { functionIds } from "../function-ids.ts";
import table from "./google-tools.json" with { type: "json" };

/** Google's products, each with its tools and the functions that do what a tool does. */
export const googleToolTable: {
  readonly read_on: string;
  /**
   * Functions that ask Google nothing: they read or end what the worker keeps itself, or are reads
   * that refuse every call because Google's API does not offer them.
   */
  readonly asks_nothing: readonly string[];
  readonly tools: Readonly<
    Record<string, Readonly<Record<string, readonly string[]>>>
  >;
} = table;

/**
 * What is wrong with how a worker's functions are sorted: one that is in neither the table nor the
 * worker's list of those without a tool, one that is in both, or a name that is none of its
 * functions. An event, a function that refuses every call and what describes a call for its approval
 * are left out: the first two ask Google nothing, and the last goes as the call it describes.
 */
export const unsortedFunctions = (
  worker: string,
  /** What the worker's contracts file exports, `Object.entries` of it. */
  exported: Iterable<readonly [string, unknown]>,
  withoutTool: readonly string[] | { readonly allBut: readonly string[] }
): readonly string[] => {
  const ids = functionIds(worker, exported);
  const withTool = new Set(
    Object.values(googleToolTable.tools).flatMap((tools) =>
      Object.values(tools).flat()
    )
  );
  const asksNothing = new Set(googleToolTable.asks_nothing);
  const isWithout = (id: string) =>
    "allBut" in withoutTool
      ? !withoutTool.allBut.includes(id) && !asksNothing.has(id)
      : withoutTool.includes(id);
  const named = [
    ...withTool,
    ...asksNothing,
    ...("allBut" in withoutTool ? withoutTool.allBut : withoutTool),
  ].filter((id) => id.startsWith(`${worker}::`));
  return [
    ...ids.flatMap((id) => {
      const places = [
        withTool.has(id),
        asksNothing.has(id),
        isWithout(id),
      ].filter(Boolean).length;
      if (places === 1) {
        return [];
      }
      return [
        places === 0
          ? `${id} is sorted nowhere: name it beside the tool of Google's that does it (google-suite, src/testing/google-tools.json), or among the worker's functions without one`
          : `${id} is said to have a tool and to have none`,
      ];
    }),
    ...[...new Set(named)].flatMap((id) =>
      ids.includes(id)
        ? []
        : [`${id} is none of ${worker}'s functions that ask anything`]
    ),
  ].map(
    (problem) =>
      `${problem} (Google tool lists read on ${googleToolTable.read_on})`
  );
};
