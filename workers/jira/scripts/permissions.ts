// Writes iii-permissions.yaml from the functions the worker serves, so the list of reads stays
// exact as the generated functions change: the settings hook denied first, then every function
// marked readOnly, the hand-written ones before the generated ones. tests/permissions.test.ts
// fails when the file and this disagree.
//   pnpm --filter jira permissions
import { writeFileSync } from "node:fs";

import { issueChanged, onAccountRemoved } from "../src/contracts/events.ts";
import { lookForItemChanges } from "../src/contracts/items-change.ts";
import { changeItem, listClicks } from "../src/contracts/items-click.ts";
import { issueWatchStatus, lookAtIssues } from "../src/contracts/watch.ts";
import { implementations } from "../src/functions.ts";

const HEAD = `# Agent permissions for the jira worker. First match wins. Written by scripts/permissions.ts
# (pnpm --filter jira permissions); do not edit the list by hand.
#
# Reading issues, comments, worklogs, boards, sprints, filters, dashboards, projects and Jira's
# configuration changes nothing, and a few writes touch only the person's own stars, preferences,
# columns, watching and private filters and dashboards, so an agent may do both without approval.
# Everything else that writes is left out: it asks the person, or always refuses (src/marks.ts says which, and why). The reads
# include the jira::agile:: DevOps reads (builds, deployments and the like), which answer only for
# a provider app's credential.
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
  # The event's poll asks Jira on the worker's own clock.
  - "!${issueChanged.id}::poll"
  # One chat follows one issue: its look runs on the worker's own clock. jira::issues::on-event has no
  # rule: a deny would keep a chat from observing it. It is private, so only the worker calls it.
  - "!${lookAtIssues.id}"
  # Tells pages of changes: whoever could call it could tell them of changes there were not.
  - "!${lookForItemChanges.id}"
  # A person's own click on a page of the console, which asks for no approval. It refuses every other
  # caller itself; an agent calls the function that asks.
  - "!${changeItem.id}"
  # What the person changed that way, for their own eyes on the page.
  - "!${listClicks.id}"
`;

const WATCH = `  # How a chat's watch stands. watch and unwatch write only the worker's own record, so they keep the
  # default.
  - ${issueWatchStatus.id}
`;

const ADMINISTERS = `  # What several projects or the whole site share, and who may do what: no approval of one call
  # says whom it reaches, so no agent ever calls them, and they always refuse.
`;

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
    // For the person's own eyes, and denied above.
    .filter(({ id }) => id !== listClicks.id)
    .map(({ id }) => id);
  const runs = specs
    .filter(
      (spec) => spec.onBehalf === "nobody_else" && spec.refuses === undefined
    )
    .map((spec) => spec.id)
    .toSorted();
  const handWritten = reads.filter((id) => !/^jira::(?:api|agile)::/u.test(id));
  const generated = reads.filter((id) => /^jira::(?:api|agile)::/u.test(id));
  return [
    HEAD,
    EVENTS,
    ADMINISTERS,
    ...administers.map((id) => `  - "!${id}"\n`),
    WATCH,
    "  # The person's own stars, preferences, columns, watching and private filters and dashboards.\n",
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
