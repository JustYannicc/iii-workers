// The REST writes gitlab::api sends, each with what the person approving it reads: an allow list,
// so a write GitLab adds, or one whose effect nobody here has read up, does not go out. An entry
// names every field it takes; its line shows each one given, with its value. Rights, tokens, hooks,
// integrations, imports, transfers, protected things and the whole instance are no entries, and what
// another function of the worker does is not one either. What follows a write was read in GitLab's
// REST reference (`page`, under https://docs.gitlab.com/api/) and in its source (lib/api, app/services
// and what its database deletes along); a write or a field whose whole effect one line cannot say is
// left out (archiving, a new feature flag, an environment's tier, an issue's type). That a project's
// webhooks and integrations hear of a change is true of all of them. Data, and pure.
import { Schema } from "effect";
import * as Predicate from "effect/Predicate";
import {
  address as addressPiece,
  atLength,
  quotedText,
} from "person-approval/line";

import type { Json } from "./json.ts";
import { isNamedProject, isPlainBranch, plainBranch } from "./paths.ts";
import { FOLLOWS, MAY_RUN, MAY_START, MERGES, SECRETS } from "./said.ts";
import { quoted, whole } from "./words.ts";
import type { Phrase } from "./words.ts";

/** What a field holds: whether a value is one, and how the person reads it. */
export interface Kind {
  readonly is: (value: Json) => boolean;
  /**
   * When GitLab carries out commands from it and tells the people it mentions: with the write, or
   * later, once a draft is published.
   */
  readonly read?: "later" | "now";
  readonly shown: (value: Json, most: number) => string;
  readonly takes: string;
}

const isText = (value: Json): value is string =>
  Predicate.isString(value) && value !== "";
const asText = (value: Json) => (Predicate.isString(value) ? value : "");

/** A free text, which a line may cut where that shows. */
const text: Kind = {
  is: isText,
  shown: (value, most) => quoted(asText(value), most, quotedText),
  takes: "a text",
};
/** A comment: a text GitLab also reads. */
const comment: Kind = { ...text, read: "now" };
const draft: Kind = { ...text, read: "later" };
/** A title, which a line may cut too: two may differ in any character of it. */
const title: Kind = {
  ...text,
  shown: (value, most) => quoted(asText(value), most),
};
/** A name of something, never cut. */
const name: Kind = {
  is: isText,
  shown: (value) => whole(asText(value)),
  takes: "a name",
};

/** A branch, tag or commit, by its plain name (`PlainRef` of the other functions). */
const ref: Kind = {
  is: (value) => isText(value) && isPlainBranch(value),
  shown: name.shown,
  takes: "a branch's plain name (main, not refs/heads/main), a tag or a commit",
};
/** The same for a schedule, which needs `refs/…` where a branch and a tag share a name. */
const fullRef: Kind = {
  ...name,
  shown: (value) => whole(plainBranch(asText(value))),
};

const WEB = new Set(["http:", "https:"]);
/** An address as a line says it. */
export const addressSaid = (words: string, most: number) =>
  atLength(addressPiece(words), most);
/** A web address, never cut, with no login in it. */
const address: Kind = {
  is: (value) => {
    const url = isText(value) ? URL.parse(value) : null;
    return (
      url !== null &&
      WEB.has(url.protocol) &&
      url.username === "" &&
      url.password === ""
    );
  },
  shown: (value, most) => addressSaid(asText(value), most),
  takes: "a web address without a login in it",
};
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const MOMENT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u;
const day: Kind = {
  is: (value) => isText(value) && DAY.test(value),
  shown: asText,
  takes: "a day as YYYY-MM-DD",
};
const moment: Kind = {
  is: (value) => isText(value) && MOMENT.test(value),
  shown: asText,
  takes: "an ISO 8601 time",
};
const count: Kind = {
  is: (value) => Number.isInteger(value) && Number(value) >= 0,
  shown: String,
  takes: "a whole number",
};
const flag: Kind = {
  is: Predicate.isBoolean,
  shown: String,
  takes: "true or false",
};
/** The same, where true does something its name does not tell. */
const flagThat = (does: string): Kind => ({
  ...flag,
  shown: (value) => (value === true ? `true (${does})` : "false"),
});
// GitLab ends one name and begins the next at a comma, in a list too.
const areNames = Schema.is(
  Schema.Array(Schema.String.check(Schema.isPattern(/^[^,]+$/u)))
);
const names: Kind = {
  is: areNames,
  shown: (value) =>
    areNames(value) && value.length > 0 ? value.map(whole).join(", ") : "none",
  takes: "a list of names, none with a comma in it",
};
const oneOf = (...words: readonly string[]): Kind => ({
  is: (value) => isText(value) && words.includes(value),
  shown: asText,
  takes: `one of ${words.join(", ")}`,
});
const SEEN_BY = new Map([
  ["internal", "internal (everyone signed in can read it)"],
  ["private", "private (the project's members read it)"],
  ["public", "public (ANYONE can read it)"],
]);
const visibility: Kind = {
  ...oneOf(...SEEN_BY.keys()),
  shown: (value) => SEEN_BY.get(asText(value)) ?? "",
};
/** A project by its full path, which GitLab takes wherever it takes its number. */
const project: Kind = {
  is: (value) => isText(value) && isNamedProject(value),
  shown: asText,
  takes: "a project's full path such as group/project, never its number",
};

/** Something the path knows only by number: what it is called now, and where GitLab says so. */
export interface Named {
  /**
   * Its fields in GitLab's answer that make up the name, a blank between them, dotted for one
   * inside another.
   */
  readonly by: readonly string[];
  /** Whether it is a web address, which the line says with what is odd about it. */
  readonly isAddress?: true;
  /** Whether the name is a free text, which the line may cut where that shows. */
  readonly long: boolean;
  /** Whether it is a text and names nothing: what a comment says. */
  readonly isText?: true;
  /** Whether the write makes GitLab read it, as publishing a draft does. */
  readonly read?: true;
  /** The path that answers it, in the entry's own placeholders or the names of its fields. */
  readonly path: string;
  /** What `now` calls it, and the person reads. */
  readonly thing: string;
}

/** What follows, a sentence each: the shared ones have a short form too. */
export type Effects = Phrase | string | readonly (Phrase | string)[];

export interface Entry {
  /** What follows, in GitLab's own documented words, for the person. */
  readonly effect: Effects;
  readonly fields: Readonly<Record<string, Kind>>;
  /** What GitLab takes for a field that is left out, said as if it were given. */
  readonly defaults: Readonly<Record<string, Json>>;
  /** What follows instead when this field is true. */
  readonly forced?: { readonly effect: Effects; readonly field: string };
  readonly method: "DELETE" | "POST" | "PUT";
  readonly named: readonly Named[];
  /** GitLab's page on it, under https://docs.gitlab.com/api/. */
  readonly page: string;
  /** Under /api/v4: `{project}` or `{group}` first, then what else it names. */
  readonly path: string;
  readonly required: readonly string[];
  /** What it does: `{place}`, `{now:<thing>}` and the path's own placeholders filled in. */
  readonly says: string;
  /** The path that answers what is replaced or deleted, handed back as `before`. */
  readonly before: string | undefined;
}

type Rest = Partial<
  Pick<
    Entry,
    "before" | "defaults" | "fields" | "forced" | "named" | "required"
  >
>;
const entry = (
  method: Entry["method"],
  page: string,
  path: string,
  says: string,
  effect: Effects,
  { defaults = {}, fields = {}, named = [], required = [], ...rest }: Rest = {}
): Entry => ({
  // A PUT and a DELETE replace what a GET of the same path answers, where there is one.
  before: method === "POST" ? undefined : path,
  ...rest,
  defaults,
  effect,
  fields,
  method,
  named,
  page,
  path,
  required,
  says,
});

/** The same entry for a project and for a group, which has a page of its own. */
const both = (made: Entry): readonly Entry[] =>
  ["/projects/{project}", "/groups/{group}"].map((place) => ({
    ...made,
    before: made.before === undefined ? undefined : `${place}${made.before}`,
    named: made.named.map((one) => ({ ...one, path: `${place}${one.path}` })),
    page: place.startsWith("/groups")
      ? `group_${made.page.replace("project_", "")}`
      : made.page,
    path: `${place}${made.path}`,
  }));
const inProject = (made: Entry): Entry => ({
  ...made,
  before:
    made.before === undefined ? undefined : `/projects/{project}${made.before}`,
  named: made.named.map((one) => ({
    ...one,
    path: one.path.startsWith("/projects/")
      ? one.path
      : `/projects/{project}${one.path}`,
  })),
  path: `/projects/{project}${made.path}`,
});

export const GONE = "It is gone for good, for everyone";
/** What goes with a comment on a merge request. */
export const FREES_MERGE: Phrase = {
  brief: "GONE FOR GOOD, ITS THREAD FREES THE MERGE",
  full: `${GONE}. An open thread it began no longer holds up the merge`,
};
const called = (thing: string, path: string, ...by: readonly string[]) => ({
  named: [{ by, long: false, path, thing }],
});
const titled = (thing: string, path: string, ...by: readonly string[]) => ({
  named: [{ by, long: true, path, thing }],
});

const format = oneOf("markdown", "rdoc", "asciidoc", "org");
const page = { content: text, format, title };
const label = { color: name, description: text };
const milestone = { description: text, due_date: day, start_date: day };
const board = { hide_backlog_list: flag, hide_closed_list: flag, name };
const badge = { image_url: address, link_url: address, name };

const BADGE: Phrase = {
  brief: "ALL WHO SEE ITS PAGES SEE IT, LOAD ITS IMAGE",
  full: "All who see its page see it, a group's on every project in it, and load its image",
};

const wikis = [
  entry(
    "POST",
    "wikis/",
    "/wikis",
    "Add a page to the wiki of {place}",
    "All who see the wiki read it",
    {
      defaults: { format: "markdown" },
      fields: page,
      required: ["content", "title"],
    }
  ),
  entry(
    "PUT",
    "wikis/",
    "/wikis/{slug}",
    "Change the page {slug} in the wiki of {place}",
    "All who see the wiki read it. A new title moves the pages below it too",
    // Without a format GitLab makes the page Markdown, whatever it was.
    { fields: page, required: ["format"] }
  ),
  entry(
    "DELETE",
    "wikis/",
    "/wikis/{slug}",
    "Delete the page {slug} from the wiki of {place}",
    "Pages below it stay. Only the wiki's Git history still has it"
  ),
];
const labels = [
  entry(
    "POST",
    "labels/",
    "/labels",
    "Add a label to {place}",
    "All there can use it",
    { fields: { ...label, name }, required: ["color", "name"] }
  ),
  entry(
    "PUT",
    "labels/",
    "/labels/{label}",
    "Change the label {label} of {place}",
    "It changes wherever it is used",
    { fields: { ...label, new_name: name } }
  ),
  entry(
    "DELETE",
    "labels/",
    "/labels/{label}",
    "Delete the label {label} of {place}",
    "It is gone for good from everything that has it, with the board lists made from it"
  ),
  entry(
    "POST",
    "labels/",
    "/labels/{label}/subscribe",
    "Follow the label {label} of {place}",
    "GitLab then tells the account what gets it"
  ),
  entry(
    "POST",
    "labels/",
    "/labels/{label}/unsubscribe",
    "Stop following the label {label} of {place}",
    "GitLab no longer tells the account"
  ),
];
const theMilestone = titled("milestone", "/milestones/{milestone_id}", "title");
const milestones = [
  entry(
    "POST",
    "milestones/",
    "/milestones",
    "Add a milestone to {place}",
    "All there can use it",
    { fields: { ...milestone, title }, required: ["title"] }
  ),
  entry(
    "PUT",
    "milestones/",
    "/milestones/{milestone_id}",
    "Change the milestone {now:milestone} ({milestone_id}) of {place}",
    "All there see the change. Epics that take their dates from it move too",
    {
      ...theMilestone,
      fields: {
        ...milestone,
        state_event: oneOf("close", "activate"),
        title,
      },
    }
  ),
  entry(
    "DELETE",
    "milestones/",
    "/milestones/{milestone_id}",
    "Delete the milestone {now:milestone} ({milestone_id}) of {place}",
    "It is gone for good from every issue, merge request, release and board list that has it",
    theMilestone
  ),
];
const theBoard = called("board", "/boards/{board_id}", "name");
const boards = [
  entry(
    "POST",
    "boards/",
    "/boards",
    "Add an issue board to {place}",
    "All there see it",
    { fields: { name }, required: ["name"] }
  ),
  entry(
    "PUT",
    "boards/",
    "/boards/{board_id}",
    "Change the issue board {now:board} ({board_id}) of {place}",
    "All there see the change",
    { ...theBoard, fields: board }
  ),
  entry(
    "DELETE",
    "boards/",
    "/boards/{board_id}",
    "Delete the issue board {now:board} ({board_id}) of {place}",
    `${GONE}; its issues stay`,
    theBoard
  ),
];
const theBadge = {
  named: [
    {
      by: ["link_url"],
      isAddress: true,
      long: false,
      path: "/badges/{badge_id}",
      thing: "badge",
    },
  ],
} as const;
const badges = [
  entry("POST", "project_badges/", "/badges", "Add a badge to {place}", BADGE, {
    fields: badge,
    required: ["image_url", "link_url"],
  }),
  entry(
    "PUT",
    "project_badges/",
    "/badges/{badge_id}",
    "Change the badge to {now:badge} ({badge_id}) of {place}",
    BADGE,
    { ...theBadge, fields: badge }
  ),
  entry(
    "DELETE",
    "project_badges/",
    "/badges/{badge_id}",
    "Delete the badge to {now:badge} ({badge_id}) of {place}",
    "It is gone for good, a group's from every project in it",
    theBadge
  ),
];

const release = {
  description: text,
  milestones: names,
  name,
  released_at: moment,
};
const releases = [
  entry(
    "POST",
    "releases/",
    "/releases",
    "Publish a release of {place}",
    [
      "Tells who follows its releases. Makes a missing tag, and a version in the CI/CD catalog",
      MAY_RUN,
    ],
    {
      fields: { ...release, ref, tag_message: text, tag_name: name },
      required: ["tag_name"],
    }
  ),
  entry(
    "PUT",
    "releases/",
    "/releases/{tag}",
    "Change the release {tag} of {place}",
    "All who see its releases read it",
    { fields: release }
  ),
  entry(
    "DELETE",
    "releases/",
    "/releases/{tag}",
    "Delete the release {tag} of {place}",
    "It is gone for good with its links and evidence, from the CI/CD catalog too; its tag stays"
  ),
  entry(
    "POST",
    "releases/links/",
    "/releases/{tag}/assets/links",
    "Add a link to the release {tag} of {place}",
    "All who see its releases can open it",
    {
      defaults: { link_type: "other" },
      fields: {
        link_type: oneOf("other", "runbook", "image", "package"),
        name,
        url: address,
      },
      required: ["name", "url"],
    }
  ),
  entry(
    "DELETE",
    "releases/links/",
    "/releases/{tag}/assets/links/{link_id}",
    "Take the link {now:link} ({link_id}) off the release {tag} of {place}",
    GONE,
    called("link", "/releases/{tag}/assets/links/{link_id}", "name")
  ),
];
const tags = [
  entry("POST", "tags/", "/repository/tags", "Make a tag in {place}", MAY_RUN, {
    fields: { message: text, ref, tag_name: name },
    required: ["ref", "tag_name"],
  }),
  entry(
    "DELETE",
    "tags/",
    "/repository/tags/{tag}",
    "Delete the tag {tag} of {place}",
    "It is gone for good, for everyone, and its release with it"
  ),
];
const theSnippet = titled("snippet", "/snippets/{snippet_id}", "title");
const snippet = {
  content: text,
  description: text,
  file_name: name,
  title,
  visibility,
};
const SNIPPET = "All who can see it read it";
const snippets = [
  entry(
    "POST",
    "project_snippets/",
    "/snippets",
    "Add a snippet to {place}",
    SNIPPET,
    {
      fields: snippet,
      required: ["content", "file_name", "title", "visibility"],
    }
  ),
  entry(
    "PUT",
    "project_snippets/",
    "/snippets/{snippet_id}",
    "Change the snippet {now:snippet} ({snippet_id}) of {place}",
    SNIPPET,
    { ...theSnippet, fields: snippet }
  ),
  entry(
    "DELETE",
    "project_snippets/",
    "/snippets/{snippet_id}",
    "Delete the snippet {now:snippet} ({snippet_id}) of {place}",
    "It is gone for good, for everyone, with its history and comments",
    theSnippet
  ),
];
const theEnvironment = called(
  "environment",
  "/environments/{environment_id}",
  "name"
);
const environment = { description: text, external_url: address };
const environments = [
  entry(
    "POST",
    "environments/",
    "/environments",
    "Add an environment to {place}",
    "All there see it",
    { fields: { ...environment, name }, required: ["name"] }
  ),
  entry(
    "PUT",
    "environments/",
    "/environments/{environment_id}",
    "Change the environment {now:environment} ({environment_id}) of {place}",
    "All there see the change",
    { ...theEnvironment, fields: environment }
  ),
  entry(
    "DELETE",
    "environments/",
    "/environments/{environment_id}",
    "Delete the environment {now:environment} ({environment_id}) of {place}",
    `${GONE}, with its deployments`,
    theEnvironment
  ),
  entry(
    "POST",
    "environments/",
    "/environments/{environment_id}/stop",
    "Stop the environment {now:environment} ({environment_id}) of {place}",
    [
      {
        brief: "RUNS ITS STOP JOBS, MAY DELETE CLUSTER RESOURCES",
        full: "Its stop jobs run. Cluster resources made for it may be deleted",
      },
      MAY_RUN,
    ],
    {
      ...theEnvironment,
      fields: { force: flag },
      forced: {
        effect: {
          brief: "NO STOP JOBS, THINGS STAY UP, MAY DELETE CLUSTER RESOURCES",
          full: "Its stop jobs do NOT run, so what they would take down stays up. Cluster resources made for it may be deleted",
        },
        field: "force",
      },
    }
  ),
];
const packages = [
  entry(
    "DELETE",
    "packages/",
    "/packages/{package_id}",
    "Delete the package {now:package} ({package_id}) of {place}",
    // https://docs.gitlab.com/user/packages/package_registry/supported_functionality/#deleting-packages
    {
      brief:
        "GONE FOR GOOD WITH FILES, INSTALLS FAIL OR GET A PUBLIC ONE OF THAT NAME",
      full: "It is gone for good with its files; whatever installs it no longer finds it, or gets a public one of that name",
    },
    called("package", "/packages/{package_id}", "name", "version")
  ),
];
const theSchedule = titled(
  "schedule",
  "/pipeline_schedules/{schedule_id}",
  "description"
);
const schedule = {
  active: flag,
  cron: name,
  cron_timezone: name,
  description: text,
  ref: fullRef,
};
const BY_ITSELF = [
  {
    brief: "RUNS ITSELF AS OWNER",
    full: "While active it starts pipelines by itself, as its owner",
  },
  FOLLOWS,
  MAY_START,
];
const schedules = [
  entry(
    "POST",
    "pipeline_schedules/",
    "/pipeline_schedules",
    "Schedule pipelines in {place}",
    BY_ITSELF,
    {
      defaults: { active: true, cron_timezone: "UTC" },
      fields: schedule,
      required: ["cron", "description", "ref"],
    }
  ),
  entry(
    "PUT",
    "pipeline_schedules/",
    "/pipeline_schedules/{schedule_id}",
    "Change the pipeline schedule {now:schedule} ({schedule_id}) of {place}",
    BY_ITSELF,
    { ...theSchedule, fields: schedule }
  ),
  entry(
    "DELETE",
    "pipeline_schedules/",
    "/pipeline_schedules/{schedule_id}",
    "Delete the pipeline schedule {now:schedule} ({schedule_id}) of {place}",
    "It is gone for good with its variables; it starts nothing more",
    theSchedule
  ),
  entry(
    "POST",
    "pipeline_schedules/",
    "/pipeline_schedules/{schedule_id}/play",
    "Run the pipeline schedule {now:schedule} ({schedule_id}) of {place} now, on {now:schedule's branch}",
    [FOLLOWS, MAY_START],
    {
      named: [
        ...theSchedule.named,
        {
          by: ["ref"],
          long: false,
          path: "/pipeline_schedules/{schedule_id}",
          thing: "schedule's branch",
        },
      ],
    }
  ),
];
const thePipeline = called("pipeline", "/pipelines/{pipeline_id}", "ref");
const theJob = called("job", "/jobs/{job_id}", "name");
const pipelines = [
  entry(
    "PUT",
    "pipelines/",
    "/pipelines/{pipeline_id}/metadata",
    "Name the pipeline {pipeline_id} on {now:pipeline} of {place}",
    "All there see it",
    {
      ...thePipeline,
      before: "/pipelines/{pipeline_id}",
      fields: { name },
      required: ["name"],
    }
  ),
  entry(
    "DELETE",
    "pipelines/",
    "/pipelines/{pipeline_id}",
    "Delete the pipeline {pipeline_id} on {now:pipeline} of {place}",
    {
      brief:
        "STOPS IT+THOSE IT STARTED, HALTS A DEPLOY, JOBS+LOGS+ARTIFACTS GONE FOR GOOD",
      full: "If it runs, it and those it started are cancelled, a deploy halfway. It is gone for good with its jobs, logs and artifacts",
    },
    thePipeline
  ),
  entry(
    "POST",
    "jobs/",
    "/jobs/{job_id}/erase",
    "Erase the job {now:job} ({job_id}) of {place}",
    "Its log and artifacts are gone for good, for everyone",
    theJob
  ),
  entry(
    "DELETE",
    "job_artifacts/",
    "/jobs/{job_id}/artifacts",
    "Delete the artifacts of the job {now:job} ({job_id}) of {place}",
    "They are gone for good, for everyone",
    { ...theJob, before: "/jobs/{job_id}" }
  ),
  entry(
    "POST",
    "job_artifacts/",
    "/jobs/{job_id}/artifacts/keep",
    "Keep the artifacts of the job {now:job} ({job_id}) of {place}",
    "They no longer expire",
    theJob
  ),
];
const feature = { active: flag, description: text };
const features = [
  entry(
    "PUT",
    "feature_flags/",
    "/feature_flags/{flag}",
    "Change the feature flag {flag} of {place}",
    "Apps that read it change what they do",
    { fields: feature }
  ),
  entry(
    "DELETE",
    "feature_flags/",
    "/feature_flags/{flag}",
    "Delete the feature flag {flag} of {place}",
    "It is gone for good with its strategies. Apps that read it change what they do"
  ),
];
const itself = [
  entry(
    "POST",
    "project_starring/",
    "/star",
    "Star {place}",
    "Others can see that the account did"
  ),
  entry(
    "POST",
    "project_starring/",
    "/unstar",
    "Take the star off {place}",
    "Its star count changes"
  ),
];

/** What issues and merge requests share: `sign` is how GitLab writes their numbers. */
const onItem = (kind: "issues" | "merge_requests"): readonly Entry[] => {
  const issue = kind === "issues";
  const thing = issue ? "issue" : "merge request";
  const it = `${issue ? "the issue #" : "MR !"}{iid} {now:${thing}} of {place}`;
  const at = `/${kind}/{iid}`;
  const times = `${at}/time_stats`;
  const itemNamed: Named = { by: ["title"], long: true, path: at, thing };
  const note = `${at}/notes/{note_id}`;
  const noteNamed: readonly Named[] = [
    { by: ["body"], isText: true, long: true, path: note, thing: "comment" },
    {
      by: ["author.username"],
      long: false,
      path: note,
      thing: "comment's author",
    },
  ];
  const reaction: Named = {
    by: ["user.username", "name"],
    long: false,
    path: `${at}/award_emoji/{award_id}`,
    thing: "reaction",
  };
  const docs = issue ? "issues/" : "merge_requests/";
  const act = (path: string, says: string, effect: Effects, rest: Rest = {}) =>
    entry("POST", docs, `${at}${path}`, says, effect, {
      ...rest,
      named: [itemNamed],
    });
  return [
    entry(
      "DELETE",
      docs,
      at,
      `Delete ${it}`,
      issue
        ? `${GONE}, with its comments, designs, links and logged time`
        : `${GONE}, with its comments, approvals and pipelines; running ones are cancelled`,
      {
        named: [itemNamed],
      }
    ),
    act(
      "/subscribe",
      `Follow ${it}`,
      "GitLab then tells the account of every change"
    ),
    act(
      "/unsubscribe",
      `Stop following ${it}`,
      "GitLab no longer tells the account"
    ),
    act(
      "/todo",
      `Put ${it} on the account's own to-do list`,
      "Only the account sees that list"
    ),
    act(
      "/time_estimate",
      `Set the time estimate of ${it}`,
      "All who see it see that",
      { before: times, fields: { duration: name }, required: ["duration"] }
    ),
    act(
      "/reset_time_estimate",
      `Set the time estimate of ${it} to none`,
      "All who see it see that",
      { before: times }
    ),
    act(
      "/add_spent_time",
      `Add time spent on ${it}`,
      "All who see it see that",
      { fields: { duration: name }, required: ["duration"] }
    ),
    act(
      "/reset_spent_time",
      `Set the time spent on ${it} to none`,
      "The total is then 0; what each logged stays in its time report",
      { before: times }
    ),
    entry(
      "POST",
      "emoji_reactions/",
      `${at}/award_emoji`,
      `React to ${it}`,
      "All who see it see that. Marks the account's to-dos about it done",
      { fields: { name }, named: [itemNamed], required: ["name"] }
    ),
    entry(
      "DELETE",
      "emoji_reactions/",
      `${at}/award_emoji/{award_id}`,
      `Take the reaction {now:reaction} ({award_id}) off ${it}`,
      "All who see it see that",
      { named: [itemNamed, reaction] }
    ),
    entry(
      "PUT",
      "notes/",
      `${at}/notes/{note_id}`,
      `Change the comment {now:comment} ({note_id}) of {now:comment's author} on ${it}`,
      "All who see it read it",
      {
        fields: { body: comment },
        named: [itemNamed, ...noteNamed],
        required: ["body"],
      }
    ),
    entry(
      "DELETE",
      "notes/",
      `${at}/notes/{note_id}`,
      `Delete the comment {now:comment} ({note_id}) of {now:comment's author} on ${it}`,
      issue ? GONE : FREES_MERGE,
      { named: [itemNamed, ...noteNamed] }
    ),
  ];
};

const theIssue: Named = {
  by: ["title"],
  long: true,
  path: "/issues/{iid}",
  thing: "issue",
};
const theMr: Named = {
  by: ["title"],
  long: true,
  path: "/merge_requests/{iid}",
  thing: "merge request",
};
const theDraft: Named = {
  by: ["note"],
  isText: true,
  long: true,
  path: "/merge_requests/{iid}/draft_notes/{draft_id}",
  thing: "draft",
};
const TELLS: Phrase = { brief: "TELLS FOLLOWERS", full: "Tells followers" };
export const REWRITES: Phrase = {
  brief: "REWRITES BRANCH, CANCELS SET MERGE, MAY UNDO REVIEWS",
  full: "Rewrites its branch, cancels a set merge, maybe reviews",
};
const NO_PIPELINE: Phrase = {
  brief: "NO CI UNLESS FORCED",
  full: "Runs no pipeline unless a policy forces one",
};
export const TRAIN: Phrase = {
  brief: "LEAVES ANY MERGE TRAIN: ITS PIPELINE STOPS, THOSE BEHIND RESTART",
  full: "If in a merge train, it leaves: its pipeline there is cancelled, those behind it start new ones",
};
const MR = "MR !{iid} {now:merge request} of {place}";
const DRAFTS = "draft_notes/";
const more = [
  entry(
    "PUT",
    "issues/",
    "/issues/{iid}",
    "Change the issue #{iid} {now:issue} of {place}",
    "Tells followers",
    {
      fields: {
        discussion_locked: flagThat("only members can comment"),
        weight: count,
      },
      named: [theIssue],
    }
  ),
  entry(
    "POST",
    "issue_links/",
    "/issues/{iid}/links",
    "Link the issue #{iid} {now:issue} of {place} to {now:other issue}",
    "All who see either see that",
    {
      defaults: { link_type: "relates_to" },
      fields: {
        link_type: oneOf("relates_to", "blocks", "is_blocked_by"),
        target_issue_iid: count,
        target_project_id: project,
      },
      named: [
        theIssue,
        {
          by: ["title"],
          long: true,
          path: "/projects/{target_project_id}/issues/{target_issue_iid}",
          thing: "other issue",
        },
      ],
      required: ["target_issue_iid", "target_project_id"],
    }
  ),
  entry(
    "DELETE",
    "issue_links/",
    "/issues/{iid}/links/{link_id}",
    "Take the link ({link_id}) from {now:link's source} to {now:link's target} off the issue #{iid} {now:issue} of {place}",
    "All who see either see that",
    {
      named: [
        theIssue,
        {
          by: ["source_issue.title"],
          long: true,
          path: "/issues/{iid}/links/{link_id}",
          thing: "link's source",
        },
        {
          by: ["target_issue.title"],
          long: true,
          path: "/issues/{iid}/links/{link_id}",
          thing: "link's target",
        },
      ],
    }
  ),
  entry(
    "PUT",
    "merge_requests/",
    "/merge_requests/{iid}",
    `Change ${MR}`,
    "Tells followers",
    {
      fields: {
        allow_collaboration: flagThat("others can push to its branch"),
        discussion_locked: flagThat("only members can comment"),
        remove_source_branch: flag,
        squash: {
          ...flag,
          shown: (value) =>
            `${value === true ? "true" : "false"} (the project's rule goes first)`,
        },
      },
      named: [theMr],
    }
  ),
  entry(
    "PUT",
    "merge_requests/",
    "/merge_requests/{iid}/rebase",
    `Rebase ${MR}`,
    [REWRITES, SECRETS, TELLS, FOLLOWS, MAY_START],
    {
      before: "/merge_requests/{iid}",
      fields: { skip_ci: flag },
      forced: {
        effect: [REWRITES, NO_PIPELINE, FOLLOWS, TELLS],
        field: "skip_ci",
      },
      named: [theMr],
    }
  ),
  entry(
    "POST",
    "merge_requests/",
    "/merge_requests/{iid}/cancel_merge_when_pipeline_succeeds",
    `Stop ${MR} from merging by itself`,
    [TRAIN, MAY_RUN],
    { named: [theMr] }
  ),
  entry(
    "POST",
    "merge_requests/",
    "/merge_requests/{iid}/pipelines",
    `Start a pipeline for ${MR}`,
    [SECRETS, MERGES, MAY_START],
    { named: [theMr] }
  ),
  entry(
    "POST",
    DRAFTS,
    "/merge_requests/{iid}/draft_notes",
    `Write a draft comment on ${MR}`,
    "Only the account sees it until it is published; others may see that its review began",
    { fields: { note: draft }, named: [theMr], required: ["note"] }
  ),
  entry(
    "PUT",
    DRAFTS,
    "/merge_requests/{iid}/draft_notes/{draft_id}",
    `Change the draft {now:draft} ({draft_id}) on ${MR}`,
    "Only the account sees it until it is published",
    { fields: { note: draft }, named: [theMr, theDraft], required: ["note"] }
  ),
  entry(
    "DELETE",
    DRAFTS,
    "/merge_requests/{iid}/draft_notes/{draft_id}",
    `Delete the draft {now:draft} ({draft_id}) on ${MR}`,
    "It is gone for good; only the account saw it",
    { named: [theMr, theDraft] }
  ),
  entry(
    "PUT",
    DRAFTS,
    "/merge_requests/{iid}/draft_notes/{draft_id}/publish",
    `Publish the draft {now:draft} ({draft_id}) on ${MR}`,
    [TELLS, "Resolves or reopens the thread it answers", MERGES, MAY_RUN],
    {
      before: "/merge_requests/{iid}/draft_notes/{draft_id}",
      named: [theMr, { ...theDraft, read: true }],
    }
  ),
];

export const TABLE: readonly Entry[] = [
  ...[...wikis, ...labels, ...milestones, ...boards, ...badges].flatMap(both),
  ...[
    ...releases,
    ...tags,
    ...snippets,
    ...environments,
    ...packages,
    ...schedules,
    ...pipelines,
    ...features,
    ...itself,
    ...onItem("issues"),
    ...onItem("merge_requests"),
    ...more,
  ].map(inProject),
];

/** What the worker has a function of its own for, by what stands under a project. */
export const ELSEWHERE: readonly (readonly [rest: RegExp, id: string])[] = [
  [/^merge_requests$/u, "gitlab::mr::create"],
  [/^merge_requests\/\d+$/u, "gitlab::mr::edit"],
  [/^merge_requests\/\d+\/merge$/u, "gitlab::mr::merge"],
  [/^merge_requests\/\d+\/(?:un)?approve$/u, "gitlab::mr::approve"],
  [/^merge_requests\/\d+\/(?:discussions|notes)$/u, "gitlab::mr::comment"],
  [
    /^merge_requests\/\d+\/draft_notes\/bulk_publish$/u,
    "gitlab::api with PUT and .../draft_notes/{draft_id}/publish for each draft",
  ],
  [/^merge_requests\/\d+\/cancel_auto_merge$/u, "gitlab::mr::stop-auto-merge"],
  [/^merge_requests\/\d+\/discussions\/.+$/u, "gitlab::mr::reply"],
  [/^issues$/u, "gitlab::issue::create"],
  [/^issues\/\d+$/u, "gitlab::issue::edit"],
  [/^issues\/\d+\/(?:discussions|notes)$/u, "gitlab::issue::comment"],
  [/^pipeline$/u, "gitlab::pipeline::run"],
  [/^pipelines\/\d+\/retry$/u, "gitlab::pipeline::retry"],
  [/^pipelines\/\d+\/cancel$/u, "gitlab::pipeline::cancel"],
  [/^jobs\/\d+\/retry$/u, "gitlab::job::retry"],
  [/^jobs\/\d+\/cancel$/u, "gitlab::job::cancel"],
  [/^jobs\/\d+\/play$/u, "gitlab::job::play"],
  [/^repository\/commits$/u, "gitlab::repo::commit"],
  [/^repository\/files\/.+$/u, "gitlab::repo::commit"],
  [/^protected_branches$/u, "gitlab::branch::protect"],
  [
    /^protected_branches\/.+$/u,
    "gitlab::branch::change-protection or gitlab::branch::unprotect",
  ],
  [/^repository\/branches$/u, "gitlab::branch::create"],
  [/^repository\/branches\/.+$/u, "gitlab::branch::delete"],
  [/^uploads$/u, "gitlab::upload::create"],
  [/^access_requests\/\d+\/approve$/u, "gitlab::access-request::approve"],
  [/^access_requests\/\d+$/u, "gitlab::access-request::deny"],
  [/^invitations$/u, "gitlab::invitation::create"],
  [/^invitations\/.+$/u, "gitlab::invitation::delete"],
  [/^archive$/u, "gitlab::project::archive"],
  [/^unarchive$/u, "gitlab::project::unarchive"],
  [/^restore$/u, "gitlab::project::restore"],
  [/^members$/u, "gitlab::member::add"],
  [/^members\/\d+$/u, "gitlab::member::update or gitlab::member::remove"],
  [/^variables$/u, "gitlab::variable::set"],
  [/^variables\/.+$/u, "gitlab::variable::set or gitlab::variable::delete"],
];
