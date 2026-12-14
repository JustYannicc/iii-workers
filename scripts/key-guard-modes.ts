// A contract that narrows iii-effect's key guard (`keyGuard: "read"` or `"caller"`) is allowed only
// where `scripts/key-guard-modes.json` lists it with why. `"read"` holds only for an answer the
// engine itself builds, whose plain field names it never escapes; `"caller"` leaves every item to
// the caller, which checks each with `unreadableKeyIn`. Both are read off each defineFunction in
// a worker's source, its id as written (a string, or the expression the id is).
import { readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "@babel/parser";
import traverse from "@babel/traverse";
import type { NodePath } from "@babel/traverse";
import type {
  CallExpression,
  Expression,
  ObjectExpression,
  ObjectProperty,
} from "@babel/types";
import { Schema } from "effect";

export const MODES_FILE = "scripts/key-guard-modes.json";

/** One contract allowed to narrow the guard: its worker, file, id as written, mode and why. */
export interface Allowed {
  readonly worker: string;
  readonly file: string;
  readonly id: string;
  readonly mode: "read" | "caller";
  readonly why: string;
}

interface SourceFile {
  readonly path: string;
  readonly text: string;
}

interface Narrowed {
  readonly file: string;
  readonly id: string;
  readonly mode: string;
}

const AllowedEntry = Schema.Struct({
  file: Schema.String,
  id: Schema.String,
  mode: Schema.Literals(["read", "caller"]),
  why: Schema.String.check(Schema.isNonEmpty()),
  worker: Schema.String,
});
const isAllowed = Schema.is(AllowedEntry);

/** The list, from the repository's root. Entries that are not well formed fail the check. */
export const readModes = (root: string): readonly unknown[] => {
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(root, MODES_FILE), "utf-8")
  );
  return Array.isArray(parsed) ? parsed : [];
};

const propertyOf = (object: ObjectExpression, name: string) =>
  object.properties.find(
    (property) =>
      property.type === "ObjectProperty" &&
      ((property.key.type === "Identifier" && property.key.name === name) ||
        (property.key.type === "StringLiteral" && property.key.value === name))
  );

/** An id as written: the string, or the source of the expression it is. */
const asWritten = (
  text: string,
  value: Expression | ObjectProperty["value"]
): string =>
  value.type === "StringLiteral"
    ? value.value
    : text.slice(value.start ?? 0, value.end ?? 0);

/** Every defineFunction in `file` that says keyGuard, with its id as written. */
const narrowedIn = (file: SourceFile): Narrowed[] => {
  const found: Narrowed[] = [];
  const tree = parse(file.text, {
    plugins: ["typescript"],
    sourceType: "module",
  });
  traverse(tree, {
    CallExpression(at: NodePath<CallExpression>) {
      const { callee, arguments: args } = at.node;
      const [first] = args;
      if (
        callee.type !== "Identifier" ||
        callee.name !== "defineFunction" ||
        first?.type !== "ObjectExpression"
      ) {
        return;
      }
      const guard = propertyOf(first, "keyGuard");
      if (guard?.type !== "ObjectProperty") {
        return;
      }
      const mode =
        guard.value.type === "StringLiteral"
          ? guard.value.value
          : "(not a string)";
      const id = propertyOf(first, "id");
      const written =
        id?.type === "ObjectProperty"
          ? asWritten(file.text, id.value)
          : "(no id)";
      found.push({ file: file.path, id: written, mode });
    },
  });
  return found;
};

/** What a worker's source narrows that the list does not allow, and list entries it no longer has. */
export const keyGuardProblems = (
  worker: string,
  files: readonly SourceFile[],
  listed: readonly unknown[]
): string[] => {
  const problems: string[] = [];
  const allowed = listed
    .filter(isAllowed)
    .filter((each) => each.worker === worker);
  const narrowed = files.flatMap(narrowedIn);
  for (const each of narrowed) {
    const ok = allowed.some(
      (entry) =>
        entry.file === each.file &&
        entry.id === each.id &&
        entry.mode === each.mode
    );
    if (!ok) {
      problems.push(
        `${each.file}: keyGuard: "${each.mode}" on ${each.id} is not listed in ${MODES_FILE}. "read" holds only for an answer the engine itself builds; "caller" needs every item checked with unreadableKeyIn. Fix: drop keyGuard (every key is checked), or list it there with why`
      );
    }
  }
  for (const entry of allowed) {
    const still = narrowed.some(
      (each) =>
        each.file === entry.file &&
        each.id === entry.id &&
        each.mode === entry.mode
    );
    if (!still) {
      problems.push(
        `${MODES_FILE} lists keyGuard: "${entry.mode}" on ${entry.id} in ${entry.file}, which the source no longer says. Fix: take the entry off`
      );
    }
  }
  return problems;
};

/** List entries that are not well formed (each needs worker, file, id, mode and a reason). */
export const malformedModes = (listed: readonly unknown[]): string[] =>
  listed.flatMap((each) =>
    isAllowed(each)
      ? []
      : [
          `${MODES_FILE}: ${JSON.stringify(each)} needs worker, file, id, mode ("read" or "caller") and why`,
        ]
  );
