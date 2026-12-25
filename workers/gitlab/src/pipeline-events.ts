/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Pipelines the account started that finished, as the event `gitlab::on-pipeline-finished`. GitLab
// lists them across projects since 19.3 (GET /pipelines), newest first and by creation alone, so a
// look reads the newest hundred, one request, and compares: which of them ended since the last one.
// https://docs.gitlab.com/api/pipelines/#list-pipelines
import { Effect, Option, Schema } from "effect";
import { changes, PollFailed, refusedPoll } from "iii-effect-adapters/changes";

import { pipelineFinished } from "./contracts/events.ts";
import type { PipelineFinished } from "./contracts/events.ts";
import { pollFrom, shared } from "./event-poll.ts";
import type { Who } from "./event-poll.ts";
import {
  BETWEEN_REQUESTS,
  OVERLAP_MS,
  answeredAt,
  earlierBy,
  ifReadable,
  UtcTime,
} from "./service-time.ts";
import { API, service } from "./service.ts";

const NEWEST = 100;
// After an absence: how many pages one look reads back to where the last one was.
const MOST_PAGES = 3;
const NOT_FOUND = 404;
const HALF_AN_HOUR_MS = 1_800_000;
const UNFINISHED = "";

const ENDED: ReadonlyMap<string, PipelineFinished["kind"]> = new Map([
  ["canceled", "canceled"],
  ["failed", "failed"],
  ["success", "succeeded"],
]);

const Place = Schema.Struct({
  // The newest pipelines, each with when it finished, or "" while it has not.
  known: Schema.Record(Schema.String, Schema.String),
  // When GitLab answered the last look, less the overlap.
  since: Schema.String,
});
type Place = typeof Place.Type;

const Pipeline = Schema.Struct({
  // Since GitLab 19.4; before, updated_at stands in for it.
  finished_at: ifReadable(UtcTime),
  id: Schema.Int,
  merge_request: ifReadable(
    Schema.Struct({ iid: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)) })
  ),
  project_id: Schema.Int,
  status: Schema.String,
  updated_at: ifReadable(UtcTime),
});
const pipelineIn = Schema.decodeUnknownOption(Pipeline);
type Pipeline = typeof Pipeline.Type;

const idIn = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.Int }));

const NEXT = /<(?<url>[^>]+)>\s*;\s*rel="?next"?/u;
// check-public: allow-next-line a placeholder base for relative links, never fetched
const BASE = "https://gitlab.example.com";

/** The cursor of the next page, which this list gives in its Link header alone. */
const nextIn = (link: string | undefined) => {
  const url = NEXT.exec(link ?? "")?.groups?.url;
  return url !== undefined && URL.canParse(url, BASE)
    ? (new URL(url, BASE).searchParams.get("cursor") ?? undefined)
    : undefined;
};

const readPage = (account: string, cursor: string | undefined) =>
  service
    .sendWithHeaders({
      account,
      method: "GET",
      path: `${API}/pipelines`,
      query: { cursor, per_page: NEWEST },
    })
    .pipe(
      Effect.flatMap(({ body, headers }) =>
        Effect.gen(function* readRows() {
          return {
            answered: yield* answeredAt(headers),
            next: nextIn(headers.link),
            rows: yield* Effect.succeed(body).pipe(
              service.as(Schema.Array(Schema.Unknown))
            ),
          };
        })
      ),
      Effect.mapError((failure) =>
        failure._tag === "ServiceRefused" && failure.status === NOT_FOUND
          ? new PollFailed({
              reason:
                "this GitLab has no list of an account's pipelines, which came with GitLab 19.3",
              retry_after_ms: HALF_AN_HOUR_MS,
            })
          : refusedPoll(failure)
      )
    );

/** When a pipeline that is over finished, "" for one that is not or that never ran (skipped). */
const finishOf = (pipeline: Pipeline) =>
  ENDED.has(pipeline.status)
    ? (pipeline.finished_at ?? pipeline.updated_at ?? UNFINISHED)
    : UNFINISHED;

/** Whether this end is one the last look did not know. */
const isNew = (pipeline: Pipeline, finished: string, place: Place) => {
  const last = place.known[pipeline.id];
  if (last === undefined) {
    // Not among the newest then: started since, or in view again, as after another was deleted.
    return finished >= place.since;
  }
  // Without a finish time of GitLab's, a later updated_at need not be another end. The first finish
  // time after an upgrade to 19.4 is no later than the updated_at that stood in for it.
  return (
    last === UNFINISHED ||
    (last < finished && pipeline.finished_at !== undefined)
  );
};

const eventOf = (
  account: string,
  pipeline: Pipeline,
  at: string
): readonly PipelineFinished[] => {
  const kind = ENDED.get(pipeline.status);
  if (kind === undefined) {
    return [];
  }
  const finished: PipelineFinished = {
    account,
    at,
    event_id: `${account}/pipeline-${pipeline.id}/${at}`,
    kind,
    pipeline_id: pipeline.id,
    project: String(pipeline.project_id),
  };
  return [
    pipeline.merge_request === undefined
      ? finished
      : { ...finished, merge_request_iid: pipeline.merge_request.iid },
  ];
};

const lookAtPipelines = ({ account }: Who, place: Place | undefined) =>
  Effect.gen(function* readNewest() {
    const known = Object.keys(place?.known ?? {}).map(Number);
    const newestKnown = Math.max(0, ...known);
    const first = yield* readPage(account, undefined);
    let { next } = first;
    let lowest = Number.POSITIVE_INFINITY;
    const pipelines = new Map<number, Pipeline>();
    const unreadable: string[] = [];
    const take = (page: readonly unknown[]) => {
      for (const raw of page) {
        const pipeline = Option.getOrUndefined(pipelineIn(raw));
        if (pipeline === undefined) {
          const id = Option.getOrUndefined(idIn(raw))?.id;
          unreadable.push(`pipeline/${id ?? "unknown"}`);
        } else {
          pipelines.set(pipeline.id, pipeline);
          lowest = Math.min(lowest, pipeline.id);
        }
      }
    };
    take(first.rows);
    // More were started since the last look than a page holds: back to where it was, within bounds.
    const gap = () =>
      place !== undefined && next !== undefined && lowest > newestKnown;
    for (let pages = 1; pages < MOST_PAGES && gap(); pages += 1) {
      yield* Effect.sleep(BETWEEN_REQUESTS);
      const page = yield* readPage(account, next);
      ({ next } = page);
      take(page.rows);
    }
    const found = [...pipelines.values()]
      .map((pipeline) => ({ finished: finishOf(pipeline), pipeline }))
      .toSorted((a, b) => b.pipeline.id - a.pipeline.id);
    return {
      changes:
        place === undefined
          ? []
          : found
              .filter(
                ({ finished, pipeline }) =>
                  finished !== UNFINISHED && isNew(pipeline, finished, place)
              )
              .toSorted((a, b) => (a.finished < b.finished ? -1 : 1))
              .flatMap(({ finished, pipeline }) =>
                eventOf(account, pipeline, finished)
              ),
      place: {
        known: Object.fromEntries(
          found
            .slice(0, NEWEST)
            .map(({ finished, pipeline }) => [pipeline.id, finished])
        ),
        since: earlierBy(first.answered, OVERLAP_MS),
      },
      said: gap() ? ["beyond_newest"] : undefined,
      unreadable,
    };
  });

export const pipelineEvents = changes({
  ...shared,
  event: pipelineFinished,
  poll: pollFrom(Place, lookAtPipelines),
});

/** Which pipelines were known of each account, which goes when the person removes it. */
export const pipelinesKept = pipelineEvents.kept;
