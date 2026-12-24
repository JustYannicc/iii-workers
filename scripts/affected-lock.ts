// Whether a lockfile change can reach more than the packages a change touches, for
// scripts/affected.ts.
import { isMap, parseAllDocuments } from "yaml";

/** A lockfile's documents without the workspace's packages, and those packages' entries by document. */
const lockParts = (text: string) => {
  const importers = new Map<string, string>();
  const rest = parseAllDocuments(text).map((document, index) => {
    const listed: unknown = document.get("importers");
    if (isMap(listed)) {
      for (const { key, value } of listed.items) {
        importers.set(`${index} ${String(key)}`, JSON.stringify(value));
      }
      document.delete("importers");
    }
    return JSON.stringify(document);
  });
  return { importers, rest: rest.join("\n") };
};

/**
 * Whether the lockfile changed only in the entries of packages the change touches anyway: a package
 * linked to another here, or a version the lockfile already had. Anything else can reach every
 * package: a new version, and a package added, removed or renamed, since some tests list them all.
 */
export const onlyLinks = (
  before: string,
  after: string,
  changedDirs: ReadonlySet<string>
): boolean => {
  const was = lockParts(before);
  const now = lockParts(after);
  return (
    was.rest === now.rest &&
    was.importers.size === now.importers.size &&
    [...was.importers.keys()].every((key) => now.importers.has(key)) &&
    [...new Set([...was.importers.keys(), ...now.importers.keys()])].every(
      (key) =>
        was.importers.get(key) === now.importers.get(key) ||
        changedDirs.has(key.slice(key.indexOf(" ") + 1))
    )
  );
};
