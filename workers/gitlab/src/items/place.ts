// What of a project decides what can be done in it: how it merges, and whether it is the person's alone,
// where the functions that run without asking do so (own.ts). Everywhere else each change needs their
// approval, which a page cannot ask for.
import { Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";

import { commentMrAny, maybe, ServiceRefused } from "../contracts.ts";
import { ownAt } from "../own.ts";
import type { Own } from "../own.ts";
import { get, projectAt } from "../requests.ts";
import { keeping } from "./kept.ts";
import { asPage } from "./problems.ts";
import type { Who } from "./problems.ts";

const AGE = 300_000;
const REFUSED = 403;

const Project = Schema.Struct({
  archived: maybe(Schema.Boolean),
  default_branch: maybe(Schema.String),
  merge_method: maybe(Schema.String),
  namespace: maybe(Schema.Struct({ kind: maybe(Schema.String) })),
  path_with_namespace: Schema.String,
  squash_option: maybe(Schema.String),
  visibility: maybe(Schema.String),
});

interface Facts {
  readonly default_branch: string | undefined;
  readonly isArchived: boolean;
  /** Merges without a merge commit. */
  readonly isFastForward: boolean;
  /** Private in somebody's own namespace: whether nobody else is in it is another question. */
  readonly mayBeOwn: boolean;
  readonly path: string;
  readonly squash_option: string | undefined;
}
export interface Place extends Facts {
  /** The project as the person's own, with nobody else in it; missing for any other. */
  readonly own: Own | undefined;
}

const facts = keeping<Facts>();
const owns = keeping<{ readonly own: Own | undefined }>();

const factsAt = (who: Who, scope: string) =>
  facts(
    who,
    scope.toLowerCase(),
    { age: AGE },
    get(who.account, projectAt(scope), Project).pipe(
      Effect.map((project) => ({
        default_branch: project.default_branch ?? undefined,
        isArchived: project.archived === true,
        isFastForward: project.merge_method === "ff",
        mayBeOwn:
          project.visibility === "private" &&
          project.namespace?.kind === "user",
        path: project.path_with_namespace,
        squash_option: project.squash_option ?? undefined,
      })),
      asPage(who, { place: scope, what: scope })
    )
  );

/** The closer look, which its functions take too. */
const ownOf = (who: Who, project: string) =>
  owns(
    who,
    project.toLowerCase(),
    { age: AGE },
    ownAt(commentMrAny, { account: who.account, project }).pipe(
      Effect.map((own) => ({ own })),
      Effect.catchIf(
        (failure) =>
          failure instanceof ServiceRefused && failure.status === REFUSED,
        () => Effect.succeed({ own: undefined })
      ),
      asPage(who, { place: project, what: project })
    )
  ).pipe(
    Effect.map(({ value }) => value.own),
    // Not known now is not theirs now: the next read looks again.
    Effect.orElseSucceed(constUndefined)
  );

export const placeAt = (who: Who, scope: string) =>
  Effect.gen(function* readPlace() {
    const { value } = yield* factsAt(who, scope);
    const own = value.mayBeOwn ? yield* ownOf(who, value.path) : undefined;
    return { ...value, own } satisfies Place;
  });
