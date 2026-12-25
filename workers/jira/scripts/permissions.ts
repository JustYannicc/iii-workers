// Writes iii-permissions.yaml from the functions the worker serves, so the list of reads stays
// exact as the generated functions change: the settings hook denied first, then every function
// marked readOnly, the hand-written ones before the generated ones. tests/permissions.test.ts
// fails when the file and this disagree.
//   pnpm --filter jira permissions
import { writeFileSync } from "node:fs";

import { issueChanged, onAccountRemoved } from "../src/contracts/events.ts";
import { implementations } from "../src/functions.ts";

const HEAD = `# Agent permissions for the jira worker. First match wins. Written by scripts/permissions.ts
# (pnpm --filter jira permissions); do not edit the list by hand.
#
# Reading issues, comments, worklogs, boards, sprints, filters, dashboards, projects and Jira's
# configuration changes nothing, so an agent may do it without approval. Everything that writes
# to Jira (create, edit, transition, assign, comment, log work, attach, link, watch, vote, move,
# archive, delete, and every configuration change) is left out and needs approval: it acts in the
# person's name where colleagues see it, and some of it, such as deleting a project, cannot be
# undone. The reads include the jira::agile:: DevOps reads (builds, deployments and the like),
# which answer only for a provider app's credential.
#
# No process loads this file at runtime: the live policy is the approval-gate configuration
# entry of the deployment. This file records the posture the worker is written for.
version: 1

rules:
  # Re-reads the worker's settings; only the configuration worker's event should run it.
  - "!jira::on-config-change"
`;

const EVENTS = `  # Deletes what is kept about accounts removed on Connections; it runs by itself.
  - "!${onAccountRemoved.id}"
  # The event: observed, never called. Its poll asks Jira on the worker's own clock.
  - "!${issueChanged.id}"
  - "!${issueChanged.id}::poll"
`;

/** The file's text. */
export const permissionsYaml = () => {
  const reads = implementations
    .map((each) => each.spec)
    .filter((spec) => spec.readOnly === true)
    .map((spec) => spec.id);
  const handWritten = reads.filter((id) => !/^jira::(?:api|agile)::/u.test(id));
  const generated = reads.filter((id) => /^jira::(?:api|agile)::/u.test(id));
  return [
    HEAD,
    EVENTS,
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
