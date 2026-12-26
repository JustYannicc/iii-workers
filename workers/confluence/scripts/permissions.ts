// Writes iii-permissions.yaml from the functions the worker serves, so the list of reads stays
// exact as the generated functions change: the settings hook denied first, then every function
// marked readOnly, the hand-written ones before the generated ones. tests/permissions.test.ts
// fails when the file and this disagree.
//   pnpm --filter confluence permissions
import { writeFileSync } from "node:fs";

import {
  blogPostChanged,
  onAccountRemoved,
  pageChanged,
} from "../src/event-contracts.ts";
import { implementations } from "../src/functions.ts";

const HEAD = `# Agent permissions for the confluence worker. First match wins. Written by
# scripts/permissions.ts (pnpm --filter confluence permissions); do not edit the list by hand.
#
# Reading spaces, pages, blog posts, comments, attachments' details, labels, versions,
# restrictions, watches, templates, search results, tasks, whiteboards, databases, folders and
# smart links changes nothing, and a few writes touch only what is the person's own, so an agent
# may do both without approval. Everything else that writes is left out: it asks the person, or
# always refuses (src/marks.ts says which, and why).
#
# No process loads this file at runtime: the live policy is the approval-gate configuration
# entry of the deployment. This file records the posture the worker is written for.
version: 1

rules:
  # Re-reads the worker's settings; only the configuration worker's event should run it.
  - "!confluence::on-config-change"
  # Who may do what in many spaces or on the whole site: no approval of one call says whom it
  # reaches, so no agent ever calls them, and they always refuse.
`;

const EVENTS = `  # Deletes what is kept about accounts removed on Connections; it runs by itself.
  - "!${onAccountRemoved.id}"
  # The events: observed, never called. Their polls ask Confluence on the worker's own clock.
  - "!${pageChanged.id}"
  - "!${pageChanged.id}::poll"
  - "!${blogPostChanged.id}"
  - "!${blogPostChanged.id}::poll"
`;

const GENERATED = /^confluence::api(?:-v1)?::/u;

/** The file's text. */
export const permissionsYaml = () => {
  const specs = implementations.map((each) => each.spec);
  const administers = specs
    .filter((spec) => spec.onBehalf === "administers")
    .map((spec) => spec.id)
    .toSorted();
  // The functions that describe a call to the person asked are the gate's, not an agent's.
  const reads = specs
    .filter(({ internal, readOnly }) => readOnly === true && internal !== true)
    .map(({ id }) => id);
  const runs = specs
    .filter(
      (spec) => spec.onBehalf === "nobody_else" && spec.refuses === undefined
    )
    .map((spec) => spec.id)
    .toSorted();
  const handWritten = reads.filter((id) => !GENERATED.test(id));
  const generated = reads.filter((id) => GENERATED.test(id));
  return [
    HEAD,
    ...administers.map((id) => `  - "!${id}"\n`),
    EVENTS,
    "  # What is the person's own.\n",
    ...runs.map((id) => `  - ${id}\n`),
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
