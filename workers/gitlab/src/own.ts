// Whose project it is. An approval gate sees which function is called, not with what, so a function
// that runs without asking looks here first, and refuses whatever may concern somebody else before
// anything is written. GitLab's ids decide, never the path a call gives: a path can be renamed and
// taken by somebody else. What GitLab leaves out, withholds or cuts off counts as somebody else's.
import { AnswerTooLarge } from "connect/service";
import { Effect, Schema } from "effect";

import { maybe, ServiceRefused, UnexpectedAnswer } from "./contracts.ts";
import { issueAt } from "./held.ts";
import { inGit, plainBranch } from "./paths.ts";
import { below, everyPage, fixedAt, get, mrAt, projectAt } from "./requests.ts";
import type { At } from "./requests.ts";
import { API, service } from "./service.ts";
import { settings } from "./settings.ts";
import { mayName } from "./texts.ts";

type Unknown = AnswerTooLarge | ServiceRefused | UnexpectedAnswer;

export const WithId = Schema.Struct({ id: Schema.Int });
const Me = Schema.Struct({ id: Schema.Int, username: Schema.String });

/**
 * The parts of a project that say whose it is, who sees it, and what its pipelines run. Only a fork
 * has the two about one, and the second stays when GitLab withholds which project it is a fork of.
 */
const Place = Schema.Struct({
  ci_config_path: maybe(Schema.String),
  default_branch: maybe(Schema.String),
  forked_from_project: Schema.optionalKey(Schema.Unknown),
  id: Schema.Int,
  mr_default_target_self: Schema.optionalKey(Schema.Unknown),
  namespace: maybe(Schema.Struct({ kind: maybe(Schema.String) })),
  owner: maybe(WithId),
  shared_with_groups: maybe(Schema.Array(Schema.Unknown)),
  visibility: maybe(Schema.String),
});

/** A project of the person's own, and who they are. */
export interface Own {
  /** The account's name, also when the call left it out: the default may be another one a moment later. */
  readonly account: string;
  /** Its number, which every later request names it by: what was looked at is what is changed. */
  readonly id: string;
  readonly me: typeof Me.Type;
  readonly place: typeof Place.Type;
  /** The address of the account's GitLab. */
  readonly site: string | undefined;
}

/** What GitLab says, or undefined when it refuses, says something else or more than fits. */
export const orUnknown = <A, E, R>(self: Effect.Effect<A, E | Unknown, R>) =>
  self.pipe(
    Effect.catchIf(
      (failure): failure is Extract<E | Unknown, Unknown> =>
        failure instanceof ServiceRefused ||
        failure instanceof UnexpectedAnswer ||
        failure instanceof AnswerTooLarge,
      () => Effect.succeed(undefined)
    )
  );

/** The whole list, or undefined when GitLab does not give all of it. */
const wholeList = <A>(
  { account, id }: Own,
  list: string,
  item: Schema.Codec<A, unknown>,
  query?: Parameters<typeof everyPage>[3]
) =>
  everyPage(account, below(projectAt(id), list), item, query).pipe(
    Effect.map(({ items, more }) => (more ? undefined : items)),
    orUnknown
  );

type Asked = ReturnType<typeof get<unknown>>;
/** Something a change needs to run without asking: why it does not hold, or undefined. */
export type Condition = (
  own: Own
) => Effect.Effect<
  string | undefined,
  Effect.Error<Asked>,
  Effect.Services<Asked> | Effect.Services<typeof settings.get>
>;

/**
 * Nobody else has access: no other member, also through a group, and no group invited, whose people
 * an older GitLab leaves out of the members. The person is a member of their own project, so a list
 * without them says too little. It holds nobody who is only invited (THEIRS_ALONE).
 * https://docs.gitlab.com/api/project_members/#list-all-members-of-a-project
 */
const noMember: Condition = (own) =>
  wholeList(own, "/members/all", WithId).pipe(
    Effect.map((members) =>
      own.place.shared_with_groups?.length === 0 &&
      members !== undefined &&
      members.length > 0 &&
      members.every(({ id }) => id === own.me.id)
        ? undefined
        : "somebody else may have access to this project"
    )
  );

/** A list of the project's that has to be empty: `why` says what it may hold. */
const empty =
  (list: string, why: string): Condition =>
  (own) =>
    wholeList(own, list, Schema.Unknown).pipe(
      Effect.map((items) => (items?.length === 0 ? undefined : why))
    );

/**
 * What holds for every function here: the project is the person's alone, and passes nothing on to
 * where others see it. Webhooks of a whole GitLab only its administrator can list.
 * https://docs.gitlab.com/api/invitations/, project_integrations/, project_webhooks/ and
 * remote_mirrors/
 */
const THEIRS_ALONE: readonly Condition[] = [
  noMember,
  empty("/invitations", "somebody may be invited to this project"),
  empty(
    "/integrations",
    "this project may have an integration, which can tell others"
  ),
  empty("/hooks", "this project may have a webhook, which can tell others"),
  empty(
    "/remote_mirrors",
    "this project may have a push mirror, which copies it elsewhere"
  ),
];

/**
 * The project has no CI/CD variables: a pipeline runs the project's own files with them, so whoever
 * changes a file gets at them. A project in a personal namespace has no group to inherit any from;
 * those of a whole GitLab only its administrator can list.
 * https://docs.gitlab.com/api/project_level_variables/#list-project-variables
 */
export const noVariables: Condition = (own) =>
  wholeList(own, "/variables", Schema.Struct({ key: Schema.String })).pipe(
    Effect.map((variables) =>
      variables?.length === 0
        ? undefined
        : "this project may have CI/CD variables, which a pipeline of the change could read"
    )
  );

/**
 * Whoever runs the worker says that this GitLab has no CI/CD variables of its own: every project's
 * pipelines read those too, and only an administrator can list them. So whatever starts a pipeline,
 * or lets one go on, needs their word, given for the very address of the account.
 * https://docs.gitlab.com/ci/variables/#for-an-instance
 */
export const instanceChecked: Condition = ({ site }) =>
  settings.get.pipe(
    Effect.map(({ gitlabsWithoutInstanceVariables }) =>
      site !== undefined && gitlabsWithoutInstanceVariables.includes(site)
        ? undefined
        : "a pipeline this starts or lets go on may read CI/CD variables of the whole GitLab, which only its administrator can see, and the setting gitlabsWithoutInstanceVariables does not name this GitLab as one without any"
    )
  );

/**
 * No schedule runs on the branch: its next pipeline would run what is there then, with variables of
 * the schedule's own. One that is off counts too, since it can be turned on.
 * https://docs.gitlab.com/api/pipeline_schedules/#list-all-pipeline-schedules
 */
export const noSchedule =
  (branch: string): Condition =>
  (own) =>
    wholeList(
      own,
      "/pipeline_schedules",
      Schema.Struct({ ref: Schema.String })
    ).pipe(
      Effect.map((schedules) =>
        schedules?.every(({ ref }) => plainBranch(ref) !== branch) === true
          ? undefined
          : "a pipeline schedule may run on this branch, with variables of its own"
      )
    );

/** A path as Git has it, and every folder above it: `a`, `a/b` and `a/b/c`. */
const beginningsOf = (path: string) => {
  const parts = inGit(path).split("/");
  return parts.map((_, at) => parts.slice(0, at + 1).join("/"));
};

/**
 * No file says what a pipeline runs: neither the project's CI/CD configuration nor any YAML file.
 * GitLab refuses an include whose name does not end in .yml or .yaml, however deep it stands and
 * whether it is named, matched by a pattern or a component's (lib/gitlab/ci/config/external/file/
 * base.rb), so every one counts and none has to be followed. The configuration itself may have any
 * name, and one of another project stands before an @, which a file's own name may hold too.
 * A path below such a file counts as well: it takes the file's place.
 * https://docs.gitlab.com/ci/yaml/#include
 */
export const noPipelineFile =
  (
    actions: readonly {
      readonly file_path: string;
      readonly previous_path?: string | undefined;
    }[]
  ): Condition =>
  ({ place }) => {
    const configured = place.ci_config_path ?? "";
    const named = new Set(
      [configured, configured.replace(/@.*$/u, "")].map(inGit)
    );
    const says = (path: string) =>
      /\.ya?ml$/iu.test(path) || (path !== "" && named.has(path));
    return Effect.succeed(
      place.ci_config_path !== undefined &&
        !actions
          .flatMap(({ file_path, previous_path = "" }) =>
            [file_path, previous_path].flatMap(beginningsOf)
          )
          .some(says)
        ? undefined
        : "the commit may change what a pipeline runs (any YAML file counts, and a path below one)"
    );
  };

/**
 * It names nobody: nothing in a text that may be a name, and nobody but the person assigned or asked
 * for a review.
 */
export const namesNobody =
  (
    texts: readonly (string | undefined)[],
    ...people: readonly (readonly string[] | undefined)[]
  ): Condition =>
  ({ me }) =>
    Effect.succeed(
      !texts.some(mayName) &&
        people
          .flatMap((names) => names ?? [])
          .every((name) => name.toLowerCase() === me.username.toLowerCase())
        ? undefined
        : "it may name somebody, whom GitLab tells (an @, a character written as its number or name, or a % and two characters, as in a link's %20)"
    );

const People = maybe(Schema.Array(WithId));
/**
 * Nobody else is taken off the issue or merge request, who would be told: whoever a call puts there
 * instead is the person alone (namesNobody).
 */
export const takesNobodyOff =
  (
    at: (project: string) => At,
    given: {
      readonly assignees?: readonly string[] | undefined;
      readonly reviewers?: readonly string[] | undefined;
    }
  ): Condition =>
  ({ account, id, me }) => {
    const changed = (["assignees", "reviewers"] as const).filter(
      (people) => given[people] !== undefined
    );
    return changed.length === 0
      ? Effect.succeed(undefined)
      : get(
          account,
          at(id),
          Schema.Struct({ assignees: People, reviewers: People })
        ).pipe(
          Effect.map((there) =>
            changed.every(
              (people) =>
                there[people]?.every((one) => one.id === me.id) === true
            )
              ? undefined
              : "it may take somebody else off, whom GitLab tells"
          )
        );
  };

/**
 * The commit goes to another branch than the default one: what gets there without a merge is what a
 * merge asks for, and only there does a message such as `Closes #4` close an issue.
 */
export const besideDefault =
  (branch: string): Condition =>
  ({ place }) =>
    Effect.succeed(
      (place.default_branch ?? branch) === branch
        ? "the commit may go straight to the default branch"
        : undefined
    );

/**
 * The person opened the issue. One that came in by mail is the support bot's, and GitLab mails
 * whoever sent it, who needs no access to the project.
 * https://docs.gitlab.com/user/project/service_desk/external_participants/
 */
export const theirIssue =
  (iid: number): Condition =>
  ({ account, id, me }) =>
    get(
      account,
      issueAt(id, iid),
      Schema.Struct({ author: maybe(WithId) })
    ).pipe(
      Effect.map(({ author }) =>
        author?.id === me.id
          ? undefined
          : "somebody else opened this issue, whom GitLab may tell"
      )
    );

/** The call does not ask for something a person decides in every project; `why` says what. */
export const leavesOut =
  (asked: boolean, why: string): Condition =>
  () =>
    Effect.succeed(asked ? why : undefined);

const Mr = Schema.Struct({
  merge_when_pipeline_succeeds: maybe(Schema.Boolean),
  source_project_id: maybe(Schema.Int),
});
/**
 * No merge request among these is set to merge by itself, or may be. One that is merges, and may
 * deploy, once its last check passes: an approval, a thread resolved, a draft made ready, a job that
 * passes when run again, or one cancelled that may fail, which GitLab counts as passed.
 * https://docs.gitlab.com/user/project/merge_requests/auto_merge/
 */
export const noneMerges = (mrs: readonly (typeof Mr.Type)[] | undefined) =>
  mrs?.every((mr) => mr.merge_when_pipeline_succeeds === false) === true
    ? undefined
    : "a merge request may be set to merge by itself, which this could set off";

export const mrThere = ({ account, id }: Own, iid: number) =>
  get(account, mrAt(id, iid), Mr);

/** The merge request does not merge by itself. */
export const mergesNothing =
  (iid: number): Condition =>
  (own) =>
    mrThere(own, iid).pipe(Effect.map((mr) => noneMerges([mr])));

/**
 * No open one of the project does. A push has GitLab look again at every one from or into its branch,
 * and a pipeline does not say which of them wait for it.
 */
export const nothingMerges: Condition = (own) =>
  wholeList(own, "/merge_requests", Mr, { state: "opened" }).pipe(
    Effect.map(noneMerges)
  );

/** Nothing was done, and why; `instead` is the function that asks first. */
const refuse = (instead: { readonly id: string }, why: string) =>
  new ServiceRefused({
    reason: `${why}, and nothing was done: use ${instead.id} with the same input, which needs the person's approval`,
    service: "GitLab",
    status: 403,
  });

/** How many looks go to GitLab side by side. */
export const AT_ONCE = 6;

/**
 * The input with the project's number in place of its path, and the account by its name, when the
 * project is the person's own and every condition holds. Fails otherwise, naming `instead`, the function that asks first. Their own
 * is private, in their namespace, with nobody else in it or
 * invited, passes nothing on, and is no fork: from one, a commit, a merge
 * request or a pipeline can reach the project it was forked from. GitLab names an owner only for a
 * project in a personal namespace.
 * https://docs.gitlab.com/api/projects/#retrieve-a-project
 */
export const inOwn = <
  I extends {
    readonly account?: string | undefined;
    readonly project: string;
  },
>(
  instead: { readonly id: string },
  input: I,
  ...conditions: readonly Condition[]
) =>
  Effect.gen(function* look() {
    const { account, site } = yield* service.find(input.account);
    const [place, me] = yield* Effect.all(
      [
        get(account, projectAt(input.project), Place),
        get(account, fixedAt(`${API}/user`), Me),
      ],
      { concurrency: 2 }
    );
    if (
      place.visibility !== "private" ||
      place.namespace?.kind !== "user" ||
      place.owner?.id !== me.id
    ) {
      return yield* refuse(
        instead,
        "this is not a private project in the person's own namespace"
      );
    }
    if (
      place.forked_from_project !== undefined ||
      place.mr_default_target_self !== undefined
    ) {
      return yield* refuse(
        instead,
        "this project is a fork, so it may reach the one it was forked from"
      );
    }
    const own: Own = { account, id: String(place.id), me, place, site };
    // Side by side, and judged in their order: a refusal comes before a later one's failure.
    const answers = yield* Effect.all(
      [...THEIRS_ALONE, ...conditions].map((condition) =>
        Effect.result(condition(own))
      ),
      { concurrency: AT_ONCE }
    );
    for (const answer of answers) {
      const why = yield* Effect.fromResult(answer);
      if (why !== undefined) {
        return yield* refuse(instead, why);
      }
    }
    return { ...input, account, project: own.id };
  });
