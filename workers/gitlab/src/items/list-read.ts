// What one account sees of a list: what concerns it in one query, or many projects in one. A GitLab that
// finds it too costly is asked for less: first each list by itself, then without the jobs.
// https://docs.gitlab.com/api/graphql/#limits
import { UnexpectedAnswer } from "connect/service";
import { Effect, Option, Schema } from "effect";
import { timeOf } from "item-pages";
import type { Place, Row, Rows, Who } from "item-pages";
import type { Item, Kind } from "item-pages/format";

import { maybe } from "../contracts.ts";
import type { ListInput } from "../contracts/items.ts";
import { UtcTime } from "../service-time.ts";
import { deskOf } from "./desk.ts";
import { graph } from "./graph.ts";
import { streamsOf, written } from "./list-asked.ts";
import type { Stream } from "./list-asked.ts";
import { IssueNode, listedIssue, MrNode, mrRow } from "./rows.ts";
import { standingOf } from "./shown.ts";
import type { Standing } from "./shown.ts";

export interface Found {
  /** GitLab found the jobs too costly: no row has checks. */
  readonly isLight: boolean;
  /** GitLab failed on a part of it, so what is missing may be there. */
  readonly isPartial: boolean;
  /** The projects GitLab showed nothing of. */
  readonly missing: readonly string[];
  /** How each merge request stands, by its id. */
  readonly standings: ReadonlyMap<string, Standing>;
  readonly streams: readonly Rows[];
  /** Rows that could not be read. */
  readonly unreadable: number;
}

const Rowed = Schema.Struct({
  nodes: maybe(Schema.Array(Schema.Json)),
  pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean }),
});
const List = maybe(Rowed);
const Lists = Schema.Struct({
  all: List,
  assignee: List,
  author: List,
  review: List,
});
const Answer = Schema.Struct({
  ...Lists.fields,
  currentUser: maybe(Lists),
  projects: maybe(
    Schema.Struct({
      nodes: maybe(
        Schema.Array(
          Schema.NullOr(
            Schema.Struct({ ...Lists.fields, fullPath: Schema.String })
          )
        )
      ),
    })
  ),
});

const mrIn = Schema.decodeUnknownOption(MrNode);
const issueIn = Schema.decodeUnknownOption(IssueNode);
const itemIn = (
  who: Who,
  kind: Kind,
  node: Schema.Json,
  standings: Map<string, Standing>
) =>
  kind === "issue"
    ? Option.map(issueIn(node), (issue) => listedIssue(who, issue))
    : Option.map(mrIn(node), (mr) => {
        const row = mrRow(who, mr);
        standings.set(row.id, standingOf(mr));
        return row;
      });

/** What is left to go by of a row that can't be shown. */
const tracesIn = Schema.decodeUnknownOption(
  Schema.Struct({ createdAt: UtcTime, id: Schema.String, updatedAt: UtcTime })
);
const rowIn = (
  input: ListInput,
  item: Item | undefined,
  node: Schema.Json
): Row[] => {
  if (item !== undefined) {
    return [{ at: timeOf(input, item), id: item.id, item }];
  }
  const traces = Option.getOrUndefined(tracesIn(node));
  return traces === undefined
    ? []
    : [
        {
          at:
            input.sort === undefined || input.sort === "updated"
              ? traces.updatedAt
              : traces.createdAt,
          id: traces.id,
          item: undefined,
        },
      ];
};

const allFailed = new UnexpectedAnswer({
  reason: "GitLab failed on every list that was asked for",
  service: "GitLab",
});

/** One query over these lists, and what each of them gave. */
const readOnce = (
  who: Who,
  input: ListInput,
  streams: readonly Stream[],
  paths: readonly string[] | undefined,
  withJobs: boolean
) => {
  const { query, variables } = written(input, streams, paths, withJobs);
  return graph(who, query, variables, Answer).pipe(
    Effect.flatMap(({ data, errors }) => {
      const isFailed = errors.length > 0;
      const standings = new Map<string, Standing>();
      let unreadable = 0;
      let lost = 0;
      const rowsOf = (list: typeof Rowed.Type): Rows => {
        const all = list.nodes ?? [];
        const nodes = all.filter((node) => node !== null);
        // One GitLab kept back is no failure, unless it says that it failed.
        unreadable += isFailed ? all.length - nodes.length : 0;
        return {
          // A page without rows is the end, whatever GitLab says of more.
          more: list.pageInfo.hasNextPage && nodes.length > 0,
          rows: nodes.flatMap((node) => {
            const item = itemIn(who, input.kind, node, standings);
            unreadable += Option.isNone(item) ? 1 : 0;
            return rowIn(input, Option.getOrUndefined(item), node);
          }),
        };
      };
      /** The lists of one holder; what it does not have is lost. */
      const listsOf = (holder: typeof Lists.Type) => {
        const there = streams.flatMap(({ name }): (typeof Rowed.Type)[] => {
          const list = holder[name];
          return list === undefined || list === null ? [] : [list];
        });
        lost += streams.length - there.length;
        return there.map(rowsOf);
      };
      const projects = (data.projects?.nodes ?? []).filter(
        (project) => project !== null
      );
      const own = input.kind === "issue" ? data : (data.currentUser ?? {});
      const found: readonly {
        readonly lists: readonly Rows[];
        readonly path?: string;
      }[] =
        paths === undefined
          ? [{ lists: listsOf(own) }]
          : projects.map((project) => ({
              lists: listsOf(project),
              path: project.fullPath.toLowerCase(),
            }));
      const asked = paths === undefined ? 1 : paths.length;
      if (isFailed && found.every(({ lists }) => lists.length === 0)) {
        return Effect.fail(allFailed);
      }
      // A project whose lists it does not show is one it does not show.
      const shown = new Set(
        found.flatMap(({ lists, path }) =>
          path !== undefined && lists.length > 0 ? [path] : []
        )
      );
      const missing = (paths ?? []).filter(
        (path) => !shown.has(path.toLowerCase())
      );
      return Effect.succeed<Found>({
        isLight: !withJobs && input.kind !== "issue",
        isPartial:
          (isFailed && (lost > 0 || found.length < asked)) ||
          (paths === undefined && lost > 0),
        missing,
        standings,
        streams: found.flatMap(({ lists }) => lists),
        unreadable,
      });
    })
  );
};

/** What a query costs goes by what it is over, so one that was too much says nothing of a smaller one. */
const sizeOf = (
  { source }: Who,
  { kind }: ListInput,
  paths: readonly string[] | undefined
) => `${source} ${kind} ${paths?.length ?? "own"}`;

const LIGHTEST = 2;
const tooCostly = new UnexpectedAnswer({
  reason: "GitLab finds even the smallest list too costly",
  service: "GitLab",
});

/**
 * The list as `who` sees it. What GitLab once found too costly it is not asked again. `isFull` asks for as
 * many rows as GitLab gives at once.
 */
export const listAs = (
  who: Who,
  input: ListInput,
  place: Place | undefined,
  paths: readonly string[] | undefined,
  isFull: boolean
) =>
  Effect.gen(function* askList() {
    const streams = streamsOf(input, who.me, { isFull, paths, place });
    const { lighter } = yield* deskOf;
    const size = sizeOf(who, input, paths);
    const known = lighter.get(size) ?? 0;
    for (let weight = known; weight <= LIGHTEST; weight += 1) {
      const asked =
        weight === 0 ? [streams] : streams.map((stream) => [stream]);
      const answers = yield* Effect.forEach(
        asked,
        (one) => readOnce(who, input, one, paths, weight < LIGHTEST),
        { concurrency: asked.length }
      ).pipe(Effect.catchTag("TooMuch", () => Effect.succeed([])));
      if (answers.length > 0) {
        lighter.set(size, weight);
        return {
          isLight: answers.some(({ isLight }) => isLight),
          isPartial: answers.some(({ isPartial }) => isPartial),
          missing: answers[0]?.missing ?? [],
          standings: new Map(
            answers.flatMap(({ standings }) => [...standings])
          ),
          streams: answers.flatMap(({ streams: rows }) => rows),
          unreadable: answers.reduce((sum, one) => sum + one.unreadable, 0),
        } satisfies Found;
      }
    }
    return yield* tooCostly;
  });
