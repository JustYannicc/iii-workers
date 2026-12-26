// A project marked for deletion, and brought back. GitLab keeps a marked one for days, and in the versions
// this runs on deletes none at once unless it is told to in so many words, which nothing here does.
import { given, UnexpectedAnswer } from "connect/service";
import { Effect, Option, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  deleteProject,
  NotOffered,
  Project,
  restoreProject,
  ServiceRefused,
} from "./contracts.ts";
import { heldTo } from "./held.ts";
import { orUnknown } from "./own.ts";
import {
  below,
  change,
  fixedAt,
  get,
  projectAt,
  reworded,
  write,
} from "./requests.ts";
import { API, note, service } from "./service.ts";

/**
 * The first version whose every delete only marks a project, and gives back all it takes until then. From
 * 18.1 on it only marks (lib/api/projects.rb, `delete_project`), but up to 18.2 that archives it too, which
 * ends its website, domains and links to forks for good (app/services/projects/update_service.rb).
 */
const MARKS_SINCE = { major: 18, minor: 3 };
const VERSION = /^(?<major>\d+)\.(?<minor>\d+)\./u;
const onlyMarks = (version: string) => {
  const { major, minor } = VERSION.exec(version)?.groups ?? {};
  const since = Number(major) - MARKS_SINCE.major;
  return since > 0 || (since === 0 && Number(minor) >= MARKS_SINCE.minor);
};

/** Refuses on a GitLab that may delete a project at once, or does not say which version it is. */
const isKept = (account: string) =>
  get(
    account,
    fixedAt(`${API}/metadata`),
    Schema.Struct({ version: Schema.String })
  ).pipe(
    orUnknown,
    Effect.flatMap((found) =>
      found !== undefined && onlyMarks(found.version)
        ? Effect.void
        : Effect.fail(
            new NotOffered({
              capability: "Deleting a project of this GitLab",
              reason:
                "a GitLab before 18.3 may delete it at once, or end its website and its links to forks for good, and this one is older or does not say its version. Nothing was deleted.",
              route:
                "a person deletes it in GitLab: Settings, General, Advanced.",
            })
          )
    )
  );

/** The day a project was marked for deletion, or undefined for one that is not. */
const markedOn = (one: typeof Project.Type | undefined) =>
  one?.marked_for_deletion_on ?? undefined;

/** The project of exactly this address: GitLab leads an old one on to wherever its project went. */
const isThere = Effect.fnUntraced(function* isThere(
  account: string,
  address: string
) {
  const found = yield* get(account, projectAt(address), Project);
  yield* heldTo(
    "project",
    found.path_with_namespace.toLowerCase() === address.toLowerCase()
  );
  return found;
});

const nothingDone = (reason: string) =>
  new ServiceRefused({ reason, service: "GitLab", status: 409 });

const NOT_DELETED =
  "GitLab did not mark it for deletion. It does not where its container images keep it from being renamed (a person deletes their tags first), where it holds a group's security policies, or where it is being deleted already.";
const NOT_SHOWN =
  "GitLab took the call, but does not show the project as marked. A group above it may be marked for deletion: then it goes with that group, and comes back with it. Look at it in GitLab.";
const NOT_ASKED =
  "GitLab took the call, and could not be asked whether the project is marked now: look with gitlab::repo::view before anything else.";

export const deleteProjectLive = implement(
  deleteProject,
  ({ name_now, project, ...input }) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deleteProject);
      yield* note({ project });
      // By its name from here on: the default account can be another one a moment later.
      const { account } = yield* service.find(input.account);
      yield* isKept(account);
      const found = yield* isThere(account, project);
      yield* heldTo("project", found.name === name_now);
      const since = markedOn(found);
      if (since !== undefined) {
        return yield* nothingDone(
          `${project} is marked for deletion already, since ${since}. Nothing was changed.`
        );
      }
      // By its number: the address can be another project's a moment later, and is after this.
      const at = projectAt(String(found.id));
      yield* change({ account, method: "DELETE", ...at }).pipe(
        Effect.catchTag("ServiceRefused", (refused) =>
          Effect.fail(
            refused.status === 400 ? reworded(refused, NOT_DELETED) : refused
          )
        )
      );
      // It went out, so whatever keeps the look from answering is said, and is no failure of the call.
      const after = Option.getOrUndefined(
        yield* get(account, at, Project).pipe(Effect.option)
      );
      const marked_on = markedOn(after);
      const notMarked = after === undefined ? NOT_ASKED : NOT_SHOWN;
      return {
        address_now: after?.path_with_namespace ?? project,
        marked: marked_on !== undefined,
        ...given({
          marked_on,
          why_not: marked_on === undefined ? notMarked : undefined,
        }),
      };
    })
);

export const restoreProjectLive = implement(
  restoreProject,
  ({ project, ...input }) =>
    Effect.gen(function* restore() {
      yield* requirePersonApproval(restoreProject);
      yield* note({ project });
      const { account } = yield* service.find(input.account);
      const found = yield* isThere(account, project);
      if (markedOn(found) === undefined) {
        return yield* nothingDone(
          `${project} is not marked for deletion itself. If a group above it is, a person brings that group back in GitLab. Nothing was changed.`
        );
      }
      const back = yield* write(
        account,
        "POST",
        below(projectAt(String(found.id)), "/restore"),
        Project
      );
      if (markedOn(back) !== undefined) {
        return yield* new UnexpectedAnswer({
          reason: `GitLab still shows ${back.path_with_namespace} as marked for deletion: look at it before anything else`,
          service: "GitLab",
        });
      }
      return back;
    })
);
