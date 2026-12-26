// Projects made, put away, brought back and renamed. A new one is always asked for as private: left out,
// GitLab takes what its administrator set, which can be public.
import { given, UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import { isNotNullish } from "effect/Predicate";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  archiveProject,
  archiveProjectAny,
  createInGroup,
  createProject,
  editProject,
  editProjectAny,
  maybe,
  Project,
  ServiceRefused,
  unarchiveProject,
} from "./contracts.ts";
import { heldTo } from "./held.ts";
import { inOwn, orUnknown, wholeAt, wholeList } from "./own.ts";
import type { Condition } from "./own.ts";
import { below, fixedAt, get, projectAt, write } from "./requests.ts";
import { API, note, service } from "./service.ts";
import { orNull } from "./through-groups.ts";

const Made = Schema.Struct({
  ...Project.fields,
  namespace: Schema.Struct({ id: Schema.Int, kind: Schema.String }),
});

interface New {
  readonly account?: string | undefined;
  readonly description?: string | undefined;
  readonly name: string;
  readonly path: string;
}
/** Sends a new project, and fails when GitLab made it other than private or elsewhere than was meant. */
const making = Effect.fnUntraced(function* making(
  { account, description, name, path }: New,
  where: {
    readonly kind: "group" | "user";
    readonly namespace_id: number;
    readonly readme: boolean;
  }
) {
  const { namespace, ...project } = yield* write(
    account,
    "POST",
    fixedAt(`${API}/projects`),
    Made,
    {
      description,
      initialize_with_readme: where.readme,
      name,
      namespace_id: where.namespace_id,
      path,
      visibility: "private",
    }
  );
  yield* note({ project: project.path_with_namespace });
  if (
    project.visibility !== "private" ||
    namespace.id !== where.namespace_id ||
    namespace.kind !== where.kind
  ) {
    return yield* new UnexpectedAnswer({
      reason: `GitLab made the project ${project.path_with_namespace}, but not private or not where it was asked for: look at it before anything else`,
      service: "GitLab",
    });
  }
  return project;
});

const Namespace = Schema.Struct({
  full_path: Schema.String,
  id: Schema.Int,
  kind: Schema.String,
});
const namespaceOf = (account: string | undefined, path: string) =>
  get(
    account,
    { params: { path }, path: `${API}/namespaces/{path}` },
    Namespace
  );

/**
 * The project an address leads to: one that is there, or one that was moved from it, whose old address
 * GitLab leads on until a new project takes it. Null where GitLab has nothing, or nothing it shows.
 */
const leadsTo = (account: string | undefined, address: string) =>
  orNull(
    account,
    projectAt(address),
    Schema.Struct({ path_with_namespace: Schema.String })
  ).pipe(Effect.map((found) => found?.path_with_namespace));

export const createProjectLive = implement(createProject, (input) =>
  Effect.gen(function* create() {
    // By its name from here on: the default account can be another one a moment later.
    const { account } = yield* service.find(input.account);
    const me = yield* get(
      account,
      fixedAt(`${API}/user`),
      Schema.Struct({ id: Schema.Int, username: Schema.String })
    );
    const own = yield* namespaceOf(account, me.username);
    if (own.kind !== "user") {
      return yield* new ServiceRefused({
        reason:
          "GitLab does not name the person's own namespace, and nothing was made.",
        service: "GitLab",
        status: 403,
      });
    }
    const address = `${own.full_path}/${input.path}`;
    const there = yield* leadsTo(account, address);
    if (there !== undefined) {
      return yield* new ServiceRefused({
        reason:
          there.toLowerCase() === address.toLowerCase()
            ? `${address} is a project already, and nothing was made.`
            : `${address} is the old address of ${there}, and nothing was made: a new project there would end for good that links, clones and pushes to it are led on. Take another path.`,
        service: "GitLab",
        status: 409,
      });
    }
    return yield* making(
      { ...input, account },
      { kind: "user", namespace_id: own.id, readme: false }
    );
  })
);

export const createInGroupLive = implement(
  createInGroup,
  ({ group, leads_to_now, readme, ...input }) =>
    Effect.gen(function* create() {
      yield* requirePersonApproval(createInGroup);
      const { account } = yield* service.find(input.account);
      const found = yield* namespaceOf(account, group);
      yield* heldTo(
        "group",
        found.kind === "group" &&
          found.full_path.toLowerCase() === group.toLowerCase()
      );
      const there = yield* leadsTo(account, `${found.full_path}/${input.path}`);
      yield* heldTo("project", there === leads_to_now, "other_state");
      return yield* making(
        { ...input, account },
        { kind: "group", namespace_id: found.id, readme }
      );
    })
);

const Site = Schema.Struct({ deployments: Schema.Array(Schema.Unknown) });
/**
 * It has no website and no domain for one: both go when it is archived, and do not come back with it.
 * GitLab has nothing there where a project has no websites at all, but also where they are switched off in
 * the project, which may keep one. Whatever it withholds counts as one.
 */
const noWebsite: Condition = ({ account, id }) =>
  Effect.gen(function* look() {
    const at = below(projectAt(id), "/pages");
    const { pages_access_level } = yield* get(
      account,
      projectAt(id),
      Schema.Struct({ pages_access_level: maybe(Schema.String) })
    );
    const site = yield* orNull(account, at, Site);
    const domains = yield* orNull(
      account,
      below(at, "/domains"),
      Schema.Array(Schema.Unknown)
    );
    const isOff = site === null && pages_access_level === "disabled";
    return (
      (isOff ? 1 : (site?.deployments.length ?? 0)) + (domains?.length ?? 0)
    );
  }).pipe(
    orUnknown,
    Effect.map((sites) =>
      sites === 0
        ? undefined
        : "it may have a website or a domain for one, which would go for good"
    )
  );

/** It has no forks, those the account may not see among them: GitLab may end the links to them for good. */
const noForks: Condition = ({ place }) =>
  Effect.succeed(
    place.forks_count === 0
      ? undefined
      : "it may have forks, and GitLab may end its links to them for good"
  );

const Between = Schema.Struct({
  source_project_id: Schema.NullOr(Schema.Int),
  target_project_id: Schema.Int,
});
/**
 * No open merge request between it and another project: archiving closes those, and GitLab tells who is in
 * them. One can be there without a fork of its own, from a fork of a fork that is gone. GitLab lists those
 * into it by the project, and those out of it only among the person's: nobody else is in the project.
 * https://gitlab.com/gitlab-org/gitlab/-/blob/master/app/services/projects/close_fork_merge_requests_service.rb
 */
const noForkMrs: Condition = (own) =>
  Effect.all(
    [
      wholeList(own, "/merge_requests", Between, { state: "opened" }),
      wholeAt(own.account, fixedAt(`${API}/merge_requests`), Between, {
        scope: "created_by_me",
        state: "opened",
      }),
    ],
    { concurrency: 2 }
  ).pipe(
    Effect.map(([into, theirs]) => {
      const id = Number(own.id);
      return into?.every((mr) => mr.source_project_id === id) === true &&
        theirs?.every(
          (mr) => mr.source_project_id !== id || mr.target_project_id === id
        ) === true
        ? undefined
        : "it may have an open merge request from or to another project, which would close and tell who is in it";
    })
  );

const Archived = Schema.Struct({ archived: Schema.Boolean });

const archiving = ({ account, project }: typeof archiveProject.input.Type) =>
  Effect.gen(function* archive() {
    yield* note({ project });
    return yield* write(
      account,
      "POST",
      below(projectAt(project), "/archive"),
      Archived
    );
  });
export const archiveProjectLive = implement(archiveProject, (input) =>
  inOwn(archiveProjectAny, input, noWebsite, noForks, noForkMrs).pipe(
    Effect.flatMap(archiving)
  )
);
export const archiveProjectAnyLive = implement(archiveProjectAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(archiveProjectAny);
    return yield* archiving(input);
  })
);

export const unarchiveProjectLive = implement(
  unarchiveProject,
  ({ account, project }) =>
    Effect.gen(function* unarchive() {
      yield* requirePersonApproval(unarchiveProject);
      yield* note({ project });
      return yield* write(
        account,
        "POST",
        below(projectAt(project), "/unarchive"),
        Archived
      );
    })
);

const Named = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  name: Schema.String,
  topics: maybe(Schema.Array(Schema.String)),
});
const isSame = (one: string, other: string) =>
  one.toLowerCase() === other.toLowerCase();
const lacks = (topics: readonly string[], topic: string) =>
  !topics.some((one) => isSame(one, topic));
/** Whether two lists hold the same topics, in whatever order. */
const areSame = (one: readonly string[], other: readonly string[]) =>
  one.length === other.length && one.every((topic) => !lacks(other, topic));

/** The most topics GitLab is asked about, one by one. */
const ASKED = 20;
/**
 * Those of the topics that are put on a project which GitLab would make, for anybody to read. One it does
 * not say anything about counts as new, and so do all when there are too many to ask.
 */
const madeOf = (
  account: string | undefined,
  topics: readonly string[],
  topics_now: readonly string[]
) => {
  const added = topics.filter((topic) => lacks(topics_now, topic));
  return added.length > ASKED
    ? Effect.succeed(added)
    : Effect.filter(
        added,
        (topic) =>
          get(
            account,
            fixedAt(`${API}/topics`),
            Schema.Array(Schema.Struct({ name: Schema.String })),
            { per_page: 100, search: topic }
          ).pipe(
            orUnknown,
            Effect.map(
              (found) => found?.some(({ name }) => isSame(name, topic)) !== true
            )
          ),
        { concurrency: 3 }
      );
};
/** It makes no topic: what is on a GitLab once stays there, for anybody to read. */
const makesNone =
  ({
    new_topics = [],
    topics = [],
    topics_now = [],
  }: typeof editProject.input.Type): Condition =>
  ({ account }) =>
    madeOf(account, topics, topics_now).pipe(
      Effect.map((made) =>
        made.length + new_topics.length === 0
          ? undefined
          : "it may make a topic this GitLab does not have yet, whose name anybody can read for good, signed in or not"
      )
    );

const editing = ({
  account,
  description,
  name,
  name_now,
  new_topics = [],
  project,
  topics,
  topics_now = [],
}: typeof editProject.input.Type) =>
  Effect.gen(function* edit() {
    yield* note({ project });
    const before = yield* get(account, projectAt(project), Named);
    yield* heldTo("project", before.name === name_now);
    if (topics !== undefined) {
      // Left out is not none.
      if (!isNotNullish(before.topics)) {
        return yield* new UnexpectedAnswer({
          reason: `GitLab does not say which topics ${before.name} has, so nobody can tell which would fall out. Nothing was changed: leave topics out, or a person sets them in GitLab`,
          service: "GitLab",
        });
      }
      yield* heldTo("topic", areSame(before.topics, topics_now));
      const made = yield* madeOf(account, topics, topics_now);
      yield* heldTo("topic", areSame(made, new_topics));
    }
    const after = yield* write(account, "PUT", projectAt(project), Project, {
      description,
      name,
      topics,
    });
    return {
      ...after,
      before: {
        description: before.description,
        name: before.name,
        ...given({ topics: before.topics ?? undefined }),
      },
    };
  });
export const editProjectLive = implement(editProject, (input) =>
  inOwn(editProjectAny, input, makesNone(input)).pipe(Effect.flatMap(editing))
);
export const editProjectAnyLive = implement(editProjectAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(editProjectAny);
    return yield* editing(input);
  })
);
