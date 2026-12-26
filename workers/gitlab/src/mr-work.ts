// A merge request that waits to merge by itself taken back, and one put onto its target branch: each once
// where it concerns nobody else (own.ts), and once the person approved exactly this call.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  maybe,
  NotDone,
  rebaseMr,
  rebaseMrAny,
  ServiceRefused,
  stopAutoMerge,
  stopAutoMergeAny,
} from "./contracts.ts";
import { beforehand, sent } from "./ending.ts";
import { heldTo } from "./held.ts";
import { wrote } from "./items/news.ts";
import { branchAt, pushStartsNothing } from "./no-pipeline.ts";
import { alone } from "./one-at-a-time.ts";
import { AT_ONCE, besideDefault, comesFromHere, inOwn } from "./own.ts";
import type { Condition } from "./own.ts";
import { onceRebased, outcomeOf } from "./rebasing.ts";
import { sayingWhy } from "./refusals.ts";
import { below, get, mrAt, projectAt, write } from "./requests.ts";
import type { Which } from "./requests.ts";
import { note } from "./service.ts";

const Auto = Schema.Struct({
  merge_when_pipeline_succeeds: maybe(Schema.Boolean),
  state: Schema.String,
  title: Schema.String,
});
const autoOf = ({ account, iid, project }: Which) =>
  get(account, mrAt(project, iid), Auto);

/** GitLab answers 201 also when it stopped nothing, and says so in `status`; an older one says none. */
const Cancelled = Schema.Struct({ status: maybe(Schema.String) });

const stopping = ({ title_now, ...mr }: typeof stopAutoMerge.input.Type) =>
  Effect.gen(function* stop() {
    const { account, iid, project } = mr;
    yield* note({ iid, project });
    const there = yield* beforehand(
      autoOf(mr).pipe(
        Effect.tap(({ title }) => heldTo("merge request", title === title_now))
      )
    );
    if (there.state === "merged") {
      return { note: "It is merged already.", unchanged: true };
    }
    if (there.merge_when_pipeline_succeeds === false) {
      return {
        note: "It was not set to merge by itself.",
        unchanged: true,
      };
    }
    // GitLab's older endpoint, which every version has; cancel_auto_merge came with 19.5.
    const { status } = yield* sent(
      write(
        account,
        "POST",
        below(mrAt(project, iid), "/cancel_merge_when_pipeline_succeeds"),
        Cancelled
      ).pipe(sayingWhy(mr, { sha: undefined, verb: "stop" }))
    );
    // What it says a moment later goes before that word, where it can be read.
    const now = yield* Effect.option(autoOf(mr));
    if (now._tag === "Some" && now.value.state === "merged") {
      return { note: "It merged before this could stop it.", unchanged: true };
    }
    if (
      now._tag === "Some" &&
      now.value.merge_when_pipeline_succeeds === false
    ) {
      return { unchanged: status === "error" };
    }
    // Still set to, or not said: then only GitLab's own word that it did counts. Where nothing could be read,
    // it took the request and named no error.
    const isStopped =
      status === "success" || (status !== "error" && now._tag === "None");
    return isStopped
      ? { unchanged: false }
      : yield* new ServiceRefused({
          reason:
            "GitLab did not stop it, and does not say why: it may still merge by itself. Look at it with gitlab::mr::view.",
          service: "GitLab",
          status: 409,
        });
  });

const Trains = Schema.Struct({ merge_trains_enabled: maybe(Schema.Boolean) });
/**
 * One that leaves a merge train has those behind it start new pipelines. GitLab says whether a project
 * has them only on the plans that offer them.
 * https://docs.gitlab.com/ci/pipelines/merge_trains/
 */
const noTrain: Condition = ({ account, id }) =>
  get(account, projectAt(id), Trains).pipe(
    Effect.map(({ merge_trains_enabled }) =>
      merge_trains_enabled === true
        ? "it may leave a merge train, whose other merge requests then start new pipelines"
        : undefined
    )
  );

export const stopAutoMergeLive = implement(stopAutoMerge, (input) =>
  beforehand(inOwn(stopAutoMergeAny, input, noTrain)).pipe(
    Effect.flatMap(stopping),
    alone(input),
    beforehand
  )
);
export const stopAutoMergeAnyLive = implement(stopAutoMergeAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(stopAutoMergeAny);
    return yield* stopping(input).pipe(alone(input), beforehand);
  })
);

const Standing = Schema.Struct({
  detailed_merge_status: maybe(Schema.String),
  diverged_commits_count: maybe(Schema.Int),
  merge_error: maybe(Schema.String),
  rebase_in_progress: maybe(Schema.Boolean),
  sha: maybe(Schema.String),
  state: Schema.String,
  title: Schema.String,
});
const standingOf = ({ account, iid, project }: Which) =>
  get(account, mrAt(project, iid), Standing, {
    include_diverged_commits_count: true,
    include_rebase_in_progress: true,
  });
const Accepted = Schema.Struct({ rebase_in_progress: maybe(Schema.Boolean) });

const rebasing = ({ sha, title_now, ...mr }: typeof rebaseMr.input.Type) =>
  Effect.gen(function* rebase() {
    const { account, iid, project } = mr;
    yield* note({ iid, project, seen: sha });
    const there = yield* beforehand(
      standingOf(mr).pipe(
        Effect.tap(({ title }) => heldTo("merge request", title === title_now))
      )
    );
    if (there.state !== "opened") {
      return yield* new ServiceRefused({
        reason: `Only an open merge request can be rebased, and this one is ${there.state}. Nothing was done.`,
        service: "GitLab",
        status: 409,
      });
    }
    if (there.rebase_in_progress === true) {
      return {
        note: "GitLab is rebasing it already. Read it again in a moment.",
        rebasing: true,
        unchanged: true,
      };
    }
    if (there.sha !== sha) {
      return yield* new NotDone({
        code: "head_moved",
        reason: `its head is now ${there.sha ?? "another one"}, not ${sha}, and nothing was done. Read what came since.`,
      });
    }
    if (there.diverged_commits_count === 0) {
      return {
        note: "Its branch already has all of its target branch.",
        rebasing: false,
        sha,
        unchanged: true,
      };
    }
    // GitLab takes no head for this one: what is pushed from here on is rebased with it.
    yield* sent(
      write(
        account,
        "PUT",
        below(mrAt(project, iid), "/rebase"),
        Accepted
      ).pipe(sayingWhy(mr, { sha: undefined, verb: "rebase" }))
    );
    const after = yield* onceRebased(standingOf(mr), there);
    // Told when it began, and now that it is over: only then there is another head to read.
    yield* wrote(account, mrAt(project, iid));
    return yield* outcomeOf(there, after);
  });

const Branches = Schema.Struct({
  source_branch: Schema.String,
  target_branch: Schema.String,
});
/** Its push to its own branch, with what the target has in it, starts nothing, and that is not the default one. */
const pushesQuietly =
  (iid: number): Condition =>
  (own) =>
    get(own.account, mrAt(own.id, iid), Branches).pipe(
      Effect.flatMap(({ source_branch, target_branch }) =>
        Effect.all(
          [
            besideDefault(
              source_branch,
              "it may rewrite the default branch, or GitLab does not say which that is"
            ),
            ...pushStartsNothing(
              source_branch,
              branchAt(source_branch),
              branchAt(target_branch)
            ),
          ].map((condition) => condition(own)),
          { concurrency: AT_ONCE }
        )
      ),
      Effect.map((whys) => whys.find((why) => why !== undefined))
    );

export const rebaseMrLive = implement(rebaseMr, (input) =>
  beforehand(
    inOwn(
      rebaseMrAny,
      input,
      comesFromHere(input.iid),
      pushesQuietly(input.iid)
    )
  ).pipe(Effect.flatMap(rebasing), alone(input), beforehand)
);
export const rebaseMrAnyLive = implement(rebaseMrAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(rebaseMrAny);
    return yield* rebasing(input).pipe(alone(input), beforehand);
  })
);
