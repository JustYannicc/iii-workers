// Where a message to the person themselves (`onBehalf: "sends_to_person"`) may take its
// recipient, read in a handler's code-only source: Connect's `thePerson`, the person's own chat
// (`theOwnChat`, messages/own-chat), or a call of a contract that is itself `sends_to_person`,
// such as notify::send's, known by the name the source imported it under and never by a function
// id written as a string. Pure; worker-contracts.ts resolves the imports to their marks.
import type { OnBehalf } from "../packages/iii-effect/src/contract.ts";
import { escape } from "./handler-source.ts";

/** The helpers that answer the person's own address, by name. */
export const RECIPIENT_HELPERS: readonly string[] = ["thePerson", "theOwnChat"];

/** Whether `handler` takes its recipient from one of the three. */
export const toThePerson = (
  handler: string,
  callees: ReadonlyMap<string, OnBehalf | undefined>
): boolean => {
  if (
    new RegExp(`\\b(?:${RECIPIENT_HELPERS.join("|")})\\(`, "u").test(handler)
  ) {
    return true;
  }
  const relayed = [...callees].flatMap(([local, mark]) =>
    mark === "sends_to_person" ? [escape(local)] : []
  );
  return (
    relayed.length > 0 &&
    new RegExp(`\\bcall\\(\\s*(?:${relayed.join("|")})\\s*[,)]`, "u").test(
      handler
    )
  );
};

/** One name a module's imports bind, and where it comes from. */
export interface Imported {
  /** The name the source uses: `notesSend`, or `notes` for `import * as notes`. */
  readonly local: string;
  /** The name the module exports it under; `*` for the namespace. */
  readonly imported: string;
  readonly from: string;
}

/**
 * The values `source` imports: `import { a, b as c } from "x"` and `import * as ns from "x"`,
 * never `import type` or a type-only name.
 */
export const importsOf = (source: string): Imported[] =>
  [
    ...source.matchAll(
      /^import\s+(?!type\b)(?:\*\s+as\s+(?<ns>[\w$]+)|\{(?<names>[^}]*)\})\s+from\s+["'](?<from>[^"']+)["']/gmu
    ),
  ].flatMap(({ groups }) => {
    const from = groups?.from ?? "";
    if (groups?.ns !== undefined) {
      return [{ from, imported: "*", local: groups.ns }];
    }
    return (groups?.names ?? "").split(",").flatMap((part) => {
      const binding =
        /^(?<imported>[\w$]+)(?:\s+as\s+(?<alias>[\w$]+))?$/u.exec(
          part.trim()
        )?.groups;
      // `type A` does not match, so a type-only name is left out.
      return binding?.imported === undefined
        ? []
        : [
            {
              from,
              imported: binding.imported,
              local: binding.alias ?? binding.imported,
            },
          ];
    });
  });
