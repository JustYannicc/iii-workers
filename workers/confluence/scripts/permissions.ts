// Writes iii-permissions.yaml from the functions the worker serves, so the list of reads stays
// exact as the generated functions change: the settings hook denied first, then every function
// marked readOnly, the hand-written ones before the generated ones. tests/permissions.test.ts
// fails when the file and this disagree.
//   pnpm --filter confluence permissions
import { writeFileSync } from "node:fs";

import { implementations } from "../src/functions.ts";

const HEAD = `# Agent permissions for the confluence worker. First match wins. Written by
# scripts/permissions.ts (pnpm --filter confluence permissions); do not edit the list by hand.
#
# Reading spaces, pages, blog posts, comments, attachments' details, labels, versions,
# restrictions, watches, templates, search results, tasks, whiteboards, databases, folders and
# smart links changes nothing, so an agent may do it without approval. Everything that writes to
# Confluence (create, edit, publish, move, copy, archive, trash, purge, restore a version,
# comment, resolve, attach, label, watch, restrict, change a space or its permissions) is left
# out and needs approval: it acts in the person's name where colleagues see it, and some of it,
# such as purging a page or deleting a space, cannot be undone.
#
# No process loads this file at runtime: the live policy is the approval-gate configuration
# entry of the deployment. This file records the posture the worker is written for.
version: 1

rules:
  # Re-reads the worker's settings; only the configuration worker's event should run it.
  - "!confluence::on-config-change"
`;

const GENERATED = /^confluence::api(?:-v1)?::/u;

/** The file's text. */
export const permissionsYaml = () => {
  const reads = implementations
    .map((each) => each.spec)
    .filter((spec) => spec.readOnly === true)
    .map((spec) => spec.id);
  const handWritten = reads.filter((id) => !GENERATED.test(id));
  const generated = reads.filter((id) => GENERATED.test(id));
  return [
    HEAD,
    "  # Hand-written reads, and the reads among the functions that name a route.\n",
    ...handWritten.map((id) => `  - ${id}\n`),
    `  # The generated reads: ${generated.length} of Atlassian's documented operations.\n`,
    ...generated.map((id) => `  - ${id}\n`),
  ].join("");
};

if (import.meta.main) {
  writeFileSync(
    new URL("../iii-permissions.yaml", import.meta.url),
    permissionsYaml()
  );
}
