// Marking a project for deletion, and bringing it back while GitLab still keeps it.
import { Schema } from "effect";

import {
  GONE_LATER,
  MOVES_AGAIN,
  STOPS_NOW,
  TELLS_MAINTAINERS,
  TELLS_OWNERS,
} from "../phrases.ts";
import { ending, GITLAB, MAY_RUN } from "../said.ts";
import { fitted, quoted } from "../words.ts";
import type { Phrase } from "../words.ts";
import { asking, AskFailure } from "./asking.ts";
import { NotOffered } from "./planned.ts";
import { Project } from "./repos.ts";
import { account, NamedProject, nameNow, optional } from "./shapes.ts";

/** For a line without room: only the project's path fills it. */
const inGitLab = () =>
  "the project's path leaves no room: a person does it in GitLab, under Settings, General, Advanced";

export const { contract: deleteProject, describe: describeDeleteProject } =
  asking({
    title: "Delete a project",
    description:
      "Marks a project for deletion: from then on nobody can change anything in it, and after some days (30 on GitLab.com, elsewhere 1 to 90 as its administrator set) GitLab deletes it for good with all that is in it. Until then gitlab::project::restore brings it back. It is done only when the answer's marked is true. Its address changes at once: keep address_now, and tell the person. Links and clones are led on from the old one, but CI files other projects include from it, and images pulled from it, break. On a GitLab before 18.3, or one that does not say its version, it refuses with NotOffered, since an older one may delete at once, or take more than it gives back.",
    error: Schema.Union([AskFailure, NotOffered]),
    id: "gitlab::project::delete",
    input: Schema.Struct({
      account,
      name_now: nameNow("project's name"),
      project: NamedProject,
    }),
    line: ({ account: as, name_now, project }) =>
      fitted(
        (most, say) =>
          `Delete ${say(GITLAB)}${project} (${quoted(name_now, most)})${ending(say, GONE_LATER, STOPS_NOW, TELLS_OWNERS)}`,
        as
      ),
    output: Schema.Struct({
      address_now: Schema.String.annotate({
        description:
          "Where the project is now: gitlab::project::restore takes this. The old address when GitLab could not be asked.",
      }),
      marked: Schema.Boolean.annotate({
        description: "Whether GitLab has it marked for deletion.",
      }),
      marked_on: optional(Schema.String, "The day it was marked."),
      why_not: optional(
        Schema.String,
        "Why it is not marked, in words, when it is not."
      ),
    }),
    shorter: inGitLab,
  });

/** What GitLab puts behind the name and the address of a project it is to delete. */
const MARK = /-(?:deleted|deletion_scheduled)-\d+$/u;
/** The address it gets again. */
const itsAddress = (project: string): Phrase | undefined => {
  const address = project.replace(MARK, "");
  return address === project
    ? undefined
    : {
        brief: "OLD ADDRESS, OR LONGER IF TAKEN",
        full: `Its address is ${address} again, or that with 5 more characters where another project has it`,
        small: "Old address again, or longer if taken",
        spare: `It is ${address} again, or longer where that is taken`,
      };
};

export const { contract: restoreProject, describe: describeRestoreProject } =
  asking({
    title: "Restore a deleted project",
    description:
      "Brings a project back that is marked for deletion: it can be changed again, and its pipeline schedules and pull mirrors go on by themselves. It gets its old name and address, or both with five more characters where another project has the address by now. One that goes with its group comes back only with the group.",
    error: AskFailure,
    id: "gitlab::project::restore",
    input: Schema.Struct({
      account,
      project: NamedProject.annotate({
        description:
          "Its full path as it is now: address_now of gitlab::project::delete, such as team/engine-deletion_scheduled-42. gitlab::repo::view of the old address answers with it too, while no other project has that one.",
      }),
    }),
    line: ({ account: as, project }) =>
      fitted(
        (_, say) =>
          `Do not delete ${say(GITLAB)}${project}, bring it back${ending(say, itsAddress(project), MOVES_AGAIN, MAY_RUN, TELLS_MAINTAINERS)}`,
        as
      ),
    output: Project,
    shorter: inGitLab,
  });
