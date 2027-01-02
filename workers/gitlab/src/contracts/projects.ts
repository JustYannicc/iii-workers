// Making a project, putting it away, bringing it back, and what it is called. Its address, who sees it,
// how it merges and what goes with a deleted one are none of these.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { quotedText } from "person-approval/line";

import {
  ARCHIVES,
  GROUP_OPENS,
  MOVES_AGAIN,
  NOT_BACK,
  READ_ONLY,
  SAME_ADDRESS,
} from "../phrases.ts";
import { after, ending, GITLAB, MAY_RUN } from "../said.ts";
import { fitted, quoted, whole } from "../words.ts";
import type { Phrase } from "../words.ts";
import { asking, AskFailure, changesNothing, closed, split } from "./asking.ts";
import { Project } from "./repos.ts";
import { account, Failure, NamedProject, nameNow, optional } from "./shapes.ts";

/** One part of a project's address. GitLab keeps some names for itself, and says so. */
export const Part = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/u),
  Schema.makeFilter(
    (value: string) =>
      !/(?:\.git|\.atom|\.|-)$/iu.test(value) ||
      "a project's path ends in none of . - .git .atom"
  )
);
/** A group by its full path: a number says nothing to the person approving it. */
const NamedGroup = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_][\w.-]*(?:\/[A-Za-z0-9_][\w.-]*)*$/u),
  Schema.makeFilter(
    (value: string) =>
      !/^\d+$/u.test(value) ||
      "name the group by its full path such as group/subgroup, not by its number: the person approving reads it"
  )
);
const made = {
  account,
  description: optional(Schema.String, "What it is for."),
  name: Schema.NonEmptyString.annotate({ description: "What it is called." }),
  path: Part.annotate({
    description: "Its part of the address, such as new-engine.",
  }),
};

export const createProject = defineFunction({
  title: "Create a private project",
  description:
    "Makes a private, empty project in the person's own namespace. Runs without asking, since nobody else sees it. Where a project was moved away from that address, or one is there, it refuses with status 409: a new one would end for good that the old address leads on. A project the account cannot see is not noticed. For one in a group use gitlab::project::create-in-group.",
  error: Failure,
  id: "gitlab::project::create",
  input: closed(Schema.Struct(made)),
  onBehalf: "nobody_else",
  output: Project,
});

/** What a new project ends at the address of one that was moved: GitLab led it on, and never does again. */
const endsAddress = (project: string): Phrase => ({
  brief: `OLD ADDRESS OF ${project} ENDS FOR GOOD, CLOUD LOGINS FROM HERE FAIL OR COUNT AS ITS`,
  full: `This is the old address of ${project}: links, clones and pushes to it stop for good, and cloud logins of jobs here fail, or count as that project's`,
  small: `Old links to ${project} end for good, cloud logins from here fail or count as its`,
  spare: `Links and pushes to this old address of ${project} stop for good. Cloud logins of jobs here fail, or count as that one's`,
});

export const { contract: createInGroup, describe: describeCreateInGroup } =
  asking({
    title: "Create a project in a group",
    description:
      "Makes a private project in a group. Everybody in the group, in those above it and in groups invited to them can open it, each in their role there. Where the account cannot see the project that is at the address or was moved from it, that is not noticed. Where another project had the address before, a deleted one too, GitLab 19.1 and later give jobs here no ID token by the path; an older one lets them pass for that project.",
    error: AskFailure,
    id: "gitlab::project::create-in-group",
    input: Schema.Struct({
      ...made,
      group: NamedGroup.annotate({
        description: "The group's full path, such as team/platform.",
      }),
      leads_to_now: optional(
        NamedProject,
        "The project the new address leads to now, since that one was moved or renamed: gitlab::repo::view of the address answers with another path_with_namespace. Left out when nothing is there. The person reads it, and nothing is made when it is otherwise."
      ),
      readme: Schema.Boolean.annotate({
        description:
          "Whether it begins with a README, on its default branch. That first commit can start a pipeline.",
      }),
    }),
    line: ({
      account: as,
      description,
      group,
      leads_to_now,
      name,
      path,
      readme,
    }) =>
      fitted(
        (most, say) =>
          `Make the private ${say(GITLAB)}project ${group}/${path} (${quoted(name, most)})${after(
            description !== undefined &&
              `description ${quoted(description, most, quotedText)}`,
            readme ? "with a README" : "empty"
          )}${ending(say, leads_to_now !== undefined && endsAddress(leads_to_now), GROUP_OPENS, readme && MAY_RUN)}`,
        as
      ),
    output: Project,
    shorter: ({ description }) =>
      description === undefined
        ? "the group's path leaves no room: a person makes it in GitLab"
        : "make it without the description, and add that with gitlab::project::edit",
  });

export const {
  contract: archiveProjectAny,
  describe: describeArchiveProjectAny,
  own: archiveProject,
} = split({
  title: "Archive a project",
  description:
    "Puts a project away: it stays readable, and nobody can change anything in it until it is brought back (gitlab::project::unarchive). Its pipeline schedules and pull mirrors stop until then: tell the person.",
  id: "gitlab::project::archive",
  input: Schema.Struct({ account, project: NamedProject }),
  line: ({ account: as, project }) =>
    fitted(
      (_, say) =>
        `Archive ${say(GITLAB)}${project}${ending(say, READ_ONLY, ARCHIVES)}`,
      as
    ),
  output: Schema.Struct({ archived: Schema.Boolean }),
  when: "it has no website, no domain for one and no forks, whose links end with it, and no open merge request from or to another project, which would close",
});

export const {
  contract: unarchiveProject,
  describe: describeUnarchiveProject,
} = asking({
  title: "Unarchive a project",
  description:
    "Brings an archived project back: it can be changed again, and its pipeline schedules and pull mirrors go on by themselves. Its website does not come back until a pipeline makes it. One archived with its group comes back only with the group.",
  error: AskFailure,
  id: "gitlab::project::unarchive",
  input: Schema.Struct({ account, project: NamedProject }),
  line: ({ account: as, project }) =>
    fitted(
      (_, say) =>
        `Bring ${say(GITLAB)}${project} back from the archive${ending(say, MOVES_AGAIN, MAY_RUN, NOT_BACK)}`,
      as
    ),
  output: Schema.Struct({ archived: Schema.Boolean }),
});

const edited = {
  account,
  name_now: nameNow("project's name"),
  project: NamedProject,
};
const Topics = Schema.Array(
  Schema.NonEmptyString.check(
    Schema.makeFilter(
      (topic: string) =>
        (!topic.includes(",") && topic.trim() === topic) ||
        "a topic's name holds no comma, and no blank at either end"
    )
  )
);
/** GitLab tells topics apart by their letters alone, whether small or capital. */
const isAmong = (topic: string, topics: readonly string[]) =>
  topics.some((one) => one.toLowerCase() === topic.toLowerCase());
/** All its topics from now on, and those that fall out. */
const topicsSaid = (
  topics: readonly string[] | undefined,
  topics_now: readonly string[] = []
) => {
  if (topics === undefined) {
    return [];
  }
  const gone = topics_now.filter((topic) => !isAmong(topic, topics));
  return [
    topics.length === 0
      ? "no topics"
      : `topics now ${topics.map(whole).join(", ")}`,
    gone.length > 0 && `without ${gone.map(whole).join(", ")}`,
  ];
};
/**
 * Topics GitLab makes: anybody can read their names, whoever sees the project, and without an account too
 * unless an administrator turned that off: https://docs.gitlab.com/api/topics/
 */
const makesTopics = (topics: readonly string[]): Phrase => {
  const names = topics.map(whole).join(", ");
  return {
    brief: `MAKES TOPIC ${names} FOR ANYBODY TO READ, FOR GOOD`,
    full: `Makes the topic ${names}, whose name anybody can read, signed in or not, for good`,
    spare: `Makes topic ${names}, which anybody can read, signed in or not, for good`,
  };
};
/** What is wrong with the topics of a call. */
const wrongTopics = ({
  new_topics = [],
  topics,
  topics_now,
}: {
  readonly new_topics?: readonly string[];
  readonly topics?: readonly string[];
  readonly topics_now?: readonly string[];
}) => {
  if ((topics === undefined) !== (topics_now === undefined)) {
    return "topics and topics_now go together: those it has from now on, and all it has now";
  }
  return new_topics.every(
    (topic) => isAmong(topic, topics ?? []) && !isAmong(topic, topics_now ?? [])
  )
    ? undefined
    : "new_topics names only topics that are in topics and not in topics_now";
};

export const {
  contract: editProjectAny,
  describe: describeEditProjectAny,
  own: editProject,
} = split({
  title: "Edit a project",
  description:
    "Changes what a project is called, its description or its topics. Its address stays as it is.",
  id: "gitlab::project::edit",
  input: Schema.Struct({
    ...edited,
    description: optional(Schema.String, "The new one; empty for none."),
    name: optional(Schema.NonEmptyString, "What it is called from now on."),
    new_topics: optional(
      Topics,
      "Those of topics that this GitLab does not have yet, or that cannot be told: gitlab::api::get of /api/v4/topics with search finds one. Anybody can read a new one's name, signed in or not, and only an administrator deletes it. The person reads them, and nothing changes when they are others."
    ),
    topics: optional(
      Topics,
      "All its topics; they take the place of those it has, empty for none. Needs topics_now."
    ),
    topics_now: optional(
      Topics,
      "All it has now (topics of gitlab::repo::view, or of its answer through gitlab::api::get). The person reads which fall out, and nothing changes when they are others."
    ),
  }),
  line: ({
    account: as,
    description,
    name,
    name_now,
    new_topics,
    project,
    topics,
    topics_now,
  }) =>
    fitted(
      (most, say) =>
        `Change ${say(GITLAB)}${project} (${quoted(name_now, most)})${after(
          name !== undefined && `name ${quoted(name, most)}`,
          description !== undefined &&
            (description === ""
              ? "no description"
              : `description ${quoted(description, most, quotedText)}`),
          ...topicsSaid(topics, topics_now)
        )}${ending(say, new_topics !== undefined && new_topics.length > 0 && makesTopics(new_topics), SAME_ADDRESS)}`,
      as
    ),
  output: Schema.Struct({
    ...Project.fields,
    before: Schema.Struct({
      description: Schema.NullOr(Schema.String),
      name: Schema.String,
      topics: optional(
        Schema.Array(Schema.String),
        "Left out when GitLab did not say."
      ),
    }).annotate({ description: "What it was called just before." }),
  }),
  when: "it makes no topic this GitLab does not have yet: anybody could read its name, signed in or not, and only an administrator deletes one",
  wrong: (input) =>
    wrongTopics(input) ??
    changesNothing(Object.keys(input), Object.keys(edited)),
});
