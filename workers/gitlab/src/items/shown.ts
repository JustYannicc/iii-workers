// The merge requests on the lists somebody has open. A list is looked at by what was updated since, and a
// pipeline that finishes, or is run again, moves no merge request's time; nor does one say so that is no
// longer the account's. So the rows that were given out are asked how they stand: one light question for
// each account, however many projects they are in.
import { Clock, Effect, Option, Schema } from "effect";
import { asksLists, wants } from "item-pages/change";
import type { ChangeArgs } from "item-pages/change";
import type { Item } from "item-pages/format";

import { BETWEEN_REQUESTS } from "../service-time.ts";
import type { Account } from "./accounts.ts";
import { deskOf } from "./desk.ts";
import { graph } from "./graph.ts";
import { asPage } from "./problems.ts";
import { mergeState, MrNode, STATUS } from "./rows.ts";

/** Rows that are asked for, those given out last: what GitLab gives of a list at once. */
const MOST = 100;
/** Rows that are remembered. */
const REMEMBERED = 400;
/** After this long without a look nobody has the list any more that a row was on, in milliseconds. */
const FORGOTTEN = 300_000;

/** How a row stands, as far as a look by its time may miss it. */
export interface Standing {
  /** Missing while GitLab works it out: every one of a project is, whenever its branch moved. */
  readonly merge: string | undefined;
  /** Missing where the list was too costly with its jobs: nothing is known then, not that there is none. */
  readonly pipeline: string | undefined;
  readonly state: string;
  readonly updated: string;
}
export interface Shown {
  /** When it was last given out, or looked at. */
  readonly at: number;
  readonly host: string;
  readonly iid: string;
  readonly scope: string;
  /** A page shows that GitLab is still working out whether it can be merged. */
  readonly showsUnsettled: boolean;
  readonly source: string;
  /** Missing once pages were told that it changed: how it stands then is what the next look finds. */
  readonly standing: Standing | undefined;
}

const LightNode = MrNode.mapFields(
  ({
    conflicts,
    detailedMergeStatus,
    headPipeline,
    iid,
    state,
    updatedAt,
  }) => ({
    conflicts,
    detailedMergeStatus,
    headPipeline,
    iid,
    state,
    updatedAt,
  })
);
export const standingOf = (mr: typeof LightNode.Type): Standing => {
  const merge = mergeState(mr);
  return {
    merge: merge === "unknown" ? undefined : merge,
    pipeline:
      mr.headPipeline === undefined
        ? undefined
        : (mr.headPipeline?.status ?? "none"),
    state: mr.state,
    updated: mr.updatedAt,
  };
};
/** What is not known of one of them says nothing. */
const differs = (a: string | undefined, b: string | undefined) =>
  a !== undefined && b !== undefined && a !== b;
const isOther = (a: Standing, b: Standing) =>
  a.state !== b.state ||
  a.updated !== b.updated ||
  differs(a.pipeline, b.pipeline) ||
  differs(a.merge, b.merge);

/** Remembers the rows a page is given. One that is known keeps how it stood: the look tells what is new. */
export const show = (
  items: readonly Item[],
  sourceOf: (item: Item) => string | undefined,
  standings: ReadonlyMap<string, Standing>
) =>
  Effect.gen(function* remember() {
    const { shown } = yield* deskOf;
    const at = yield* Clock.currentTimeMillis;
    for (const item of items) {
      const { host, id, key: iid, scope } = item;
      const standing = standings.get(id);
      const source = sourceOf(item);
      if (source !== undefined && standing?.state === "opened") {
        const last = shown.get(id);
        const known =
          last === undefined || at - last.at > FORGOTTEN ? undefined : last;
        shown.delete(id);
        shown.set(id, {
          at,
          host,
          iid,
          scope,
          // Another window may show it still, though this one does not.
          showsUnsettled:
            standing.merge === undefined || known?.showsUnsettled === true,
          source,
          standing: known?.standing ?? standing,
        });
      }
    }
    for (const old of [...shown.keys()].slice(0, shown.size - REMEMBERED)) {
      shown.delete(old);
    }
  });

/** The rows on lists that are observed, by the account they were read with. */
export interface Rows {
  readonly host: string;
  readonly ids: readonly string[];
  readonly key: string;
  /** The projects they are in. */
  readonly scopes: readonly string[];
  readonly who: Account;
}
export const rowsBy = (
  all: readonly Account[],
  observers: readonly ChangeArgs[],
  shown: ReadonlyMap<string, Shown>
): readonly Rows[] =>
  all.flatMap((who) => {
    const ids = [...shown].flatMap(([id, { host, scope, source }]) => {
      const about = { items: [id], places: [{ host, scope }] };
      const isSeen = observers.some(
        ({ ids: _, ...lists }, index) =>
          asksLists(observers[index] ?? {}) && wants(lists, about)
      );
      return source === who.source && isSeen ? [id] : [];
    });
    if (ids.length === 0 || who.failure !== undefined) {
      return [];
    }
    const last = ids.slice(-MOST);
    return [
      {
        host: who.host,
        ids: last,
        key: `rows:${who.source}`,
        scopes: [...new Set(last.flatMap((id) => shown.get(id)?.scope ?? []))],
        who,
      },
    ];
  });

const nodeIn = Schema.decodeUnknownOption(LightNode);
const Answer = Schema.Record(
  Schema.String,
  Schema.NullOr(
    Schema.Struct({
      mergeRequests: Schema.NullOr(
        Schema.Struct({ nodes: Schema.NullOr(Schema.Array(Schema.Json)) })
      ),
    })
  )
);

type Asked = readonly [scope: string, iids: readonly string[]];
const askFor = (who: Account, projects: readonly Asked[]) => {
  const variables: Record<string, Schema.Json> = {};
  for (const [at, [scope, iids]] of projects.entries()) {
    variables[`p${at}`] = scope;
    variables[`i${at}`] = iids;
  }
  return graph(
    who,
    (part) =>
      `query(${projects.map((_, at) => `$p${at}: ID!, $i${at}: [String!]`).join(", ")}) { ${projects
        .map(
          ([, iids], at) =>
            `p${at}: project(fullPath: $p${at}) { mergeRequests(iids: $i${at}, first: ${iids.length}) { nodes { iid state updatedAt conflicts ${part(STATUS)} headPipeline { status } } } }`
        )
        .join("\n")} }`,
    variables,
    Answer
  ).pipe(
    Effect.map(({ data }) =>
      projects.flatMap(([scope], at) =>
        (data[`p${at}`]?.mergeRequests?.nodes ?? []).flatMap((raw) =>
          Option.match(nodeIn(raw), {
            onNone: () => [],
            onSome: (mr) => [{ mr, scope }],
          })
        )
      )
    )
  );
};

/**
 * Those of the rows that stand otherwise than when they were given out, or last looked at. Also those a page
 * shows as not known yet, once it is known whether they can be merged: that it is as before it can't tell.
 */
export const lookAtRows = ({ ids, who }: Rows) =>
  Effect.gen(function* lookOnce() {
    const { shown } = yield* deskOf;
    const rows = ids.flatMap((id) => {
      const one = shown.get(id);
      return one === undefined ? [] : [{ ...one, id }];
    });
    const projects = [...Map.groupBy(rows, ({ scope }) => scope)].map(
      ([scope, all]): Asked => [scope, all.map(({ iid }) => iid)]
    );
    const found = yield* askFor(who, projects).pipe(
      // Many projects can cost more than this GitLab lets a question cost.
      Effect.catchTag("TooMuch", () =>
        Effect.all(
          projects.map((one) =>
            Effect.sleep(BETWEEN_REQUESTS).pipe(
              Effect.andThen(askFor(who, [one]))
            )
          )
        ).pipe(Effect.map((parts) => parts.flat()))
      ),
      asPage(who, { what: `the lists of ${who.host}` })
    );
    const at = yield* Clock.currentTimeMillis;
    const now = new Map(
      found.map(({ mr, scope }) => [`${scope} ${mr.iid}`, standingOf(mr)])
    );
    return rows.flatMap(({ id, ...row }) => {
      const standing = now.get(`${row.scope} ${row.iid}`);
      if (standing === undefined) {
        return [];
      }
      const isKnown = standing.merge !== undefined;
      // A page may have been given it while GitLab was asked.
      const showsUnsettled =
        shown.get(id)?.showsUnsettled ?? row.showsUnsettled;
      if (standing.state === "opened") {
        shown.set(id, {
          ...row,
          at,
          showsUnsettled: showsUnsettled && !isKnown,
          standing: {
            ...standing,
            merge: standing.merge ?? row.standing?.merge,
          },
        });
      } else {
        shown.delete(id);
      }
      const isNews =
        (showsUnsettled && isKnown) ||
        (row.standing !== undefined && isOther(row.standing, standing));
      return isNews ? [{ id, scope: row.scope }] : [];
    });
  });
