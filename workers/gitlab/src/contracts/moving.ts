// A project's address: the last part of it, which its links, clones and images go by.
import { Schema } from "effect";

import {
  BREAKS_BY_PATH,
  BREAKS_LINKS,
  LED_ON,
  TELLS_MAINTAINERS,
} from "../phrases.ts";
import { ending, GITLAB } from "../said.ts";
import { fitted } from "../words.ts";
import type { Phrase, Say } from "../words.ts";
import { asking, AskFailure } from "./asking.ts";
import { Part } from "./projects.ts";
import { Project } from "./repos.ts";
import { account, NamedProject, optional } from "./shapes.ts";

/**
 * What the new address brings where another project was moved from it. GitLab never leads on to that again,
 * and from 19.1 on gives no job here a token that names the project by that path; before, a cloud that
 * still trusts the path lets them in:
 * https://docs.gitlab.com/administration/settings/continuous_integration/#jwt-restriction-for-reclaimed-project-paths
 */
const endsLinks = (project: string): Phrase => ({
  brief: `ENDS OLD LINKS TO ${project} FOR GOOD, CLOUD LOGINS FROM HERE STOP OR COUNT AS ITS`,
  full: `The new one is the old address of ${project}: links, clones and pushes to that stop for good, and cloud logins of the jobs here stop, or count as that project's`,
  small: `Old links to ${project} end for good, cloud logins from here stop or count as its`,
  spare: `Links and pushes to ${project} by its old address stop for good. Cloud logins of the jobs here stop, or count as that one's`,
});
/** The whole new address; short of room only what changes, since it stays in its place. */
const newAddress = (say: Say, project: string, path: string) =>
  say({
    brief: `…/${path}`,
    full: project.replace(/[^/]+$/u, path),
    small: `…/${path}`,
  });

export const { contract: changeAddress, describe: describeChangeAddress } =
  asking({
    title: "Change a project's address",
    description:
      "Changes the last part of a project's address, in the same group or namespace. Links, clones and pushes are led on from the old address until another project takes it. What goes by the address breaks at once: CI files other projects include from it, images pulled from it, API calls that name it by its path, a website without a domain of its own, and trust that a cloud, a vault or a Kubernetes agent puts in its jobs by the path. Tell the person. Where another project had the new address before, a deleted one too, GitLab 19.1 and later give its jobs no ID token until a person sets ci_id_token_sub_claim_components to begin with project_id, and then changes the trust at each cloud or vault, since the tokens name the project otherwise from then on; an older one lets them pass for that project wherever its old path is still trusted. gitlab::project::edit changes its name, not this. A project the account cannot see at the new address is not noticed.",
    error: AskFailure,
    id: "gitlab::project::change-address",
    input: Schema.Struct({
      account,
      leads_to_now: optional(
        NamedProject,
        "The project the new address leads to now, since that one was moved or renamed: gitlab::repo::view of the new address answers with another path_with_namespace. Left out when nothing is there, or this project itself. The person reads it, and nothing changes when it is otherwise."
      ),
      path: Part.annotate({
        description:
          "The new last part, such as engine-2027 for team/engine-2027.",
      }),
      project: NamedProject,
    }),
    line: ({ account: as, leads_to_now, path, project }) =>
      fitted(
        (_, say) =>
          `Change the address of ${say(GITLAB)}${project} to ${newAddress(say, project, path)}${ending(say, ...(leads_to_now === undefined ? [BREAKS_BY_PATH, LED_ON] : [endsLinks(leads_to_now), BREAKS_LINKS]), TELLS_MAINTAINERS)}`,
        as
      ),
    output: Schema.Struct({
      ...Project.fields,
      address_before: Schema.String.annotate({
        description:
          "What it was: giving it back works while nothing else has it.",
      }),
      look_at: optional(
        Schema.String,
        "What to look at, in words, when GitLab did not say that it finished."
      ),
    }),
    shorter: () =>
      "the project's path leaves no room: a person does it in GitLab, under Settings, General, Advanced",
    wrong: ({ path, project }) =>
      project.endsWith(`/${path}`)
        ? "it changes nothing: that is its address already"
        : undefined,
  });
