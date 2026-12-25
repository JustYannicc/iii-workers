// What a function's description says of what a call replaces, clears or leaves as it is: in
// Atlassian's words, and behind "In our words:" where Atlassian says it only of a field or not at
// all. scripts/openapi.ts writes both into openapi/replaces.json, from Atlassian's documents and
// from openapi/sources.json.
import held from "../openapi/replaces.json" with { type: "json" };
import type { Operation, OperationTable } from "./api.ts";

/** By document, then by method and path. */
const byDocument = new Map(
  Object.entries(held).map(([document, operations]) => [
    document,
    new Map<string, readonly string[]>(Object.entries(operations)),
  ])
);

/** The sentences on what `operation` replaces, Atlassian's first; none where nobody says any. */
export const replacesSaid = (
  { document }: Pick<OperationTable, "document">,
  { method, path }: Pick<Operation, "method" | "path">
): readonly string[] =>
  byDocument.get(document)?.get(`${method} ${path}`) ?? [];
