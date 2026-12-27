import { Effect, Option, Schema } from "effect";
import { isBefore, limitOf, timeOf } from "item-pages";
import type { Place, Row, Rows } from "item-pages";
import { ItemsFailed } from "item-pages/format";

import type { ListInput } from "../contracts/items.ts";
import { service } from "../service.ts";
import { API } from "../site.ts";
import { at } from "./accounts.ts";
import type { Source } from "./accounts.ts";
// What one account sees of a list on one site: one search, whatever the question.
import { scopeOf } from "./address.ts";
import { inProjects, isKey, jqlOf, keysIn } from "./jql.ts";
import { isNotValid, validOf } from "./not-valid.ts";
import { issueIn, ROW_FIELDS, rowOf, tracesIn } from "./rows.ts";

/** Jira gives no more issues with their fields at once. */
const MOST = 100;
/** How often a page is asked for more where all it got was given already, as after a bulk change. */
const PAGES = 10;

export interface Found extends Rows {
  /** Too many of one minute: what comes after them can't be reached. */
  readonly isStuck: boolean;
  /** The projects this account is not shown. */
  readonly missing: readonly string[];
  /** Rows that could not be read. */
  readonly unreadable: number;
}

const Answer = Schema.Struct({
  isLast: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  issues: Schema.Array(Schema.Json),
  nextPageToken: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const NOTHING = { isStuck: false, more: false, rows: [], unreadable: 0 };

/** The rows of one search, page after page until one has something new to show. */
const rowsOf = (
  who: Source,
  input: ListInput,
  jql: string,
  place: Place | undefined
) =>
  Effect.gen(function* search() {
    const { send } = yield* at(who);
    const seen = new Set(place?.seen);
    const isNew = ({ at: time, id }: Row) =>
      !seen.has(id) &&
      (place === undefined || !isBefore(input, time, place.at));
    const maxResults = Math.min(MOST, limitOf(input) + seen.size);
    /** An issue as a row; one that can't be shown keeps its place in the order where its time is there. */
    const rowIn = (raw: Schema.Json): readonly Row[] => {
      const issue = issueIn(raw);
      if (issue !== undefined) {
        const item = rowOf(who, issue);
        return [{ at: timeOf(input, item), id: item.id, item }];
      }
      const traces = Option.getOrUndefined(tracesIn(raw));
      if (traces === undefined) {
        return [];
      }
      const { created, updated } = traces.fields;
      const isByChange = input.sort === undefined || input.sort === "updated";
      return [
        { at: isByChange ? updated : created, id: traces.id, item: undefined },
      ];
    };
    let unreadable = 0;
    let token: string | undefined;
    for (let turn = 0; turn < PAGES; turn += 1) {
      const page: typeof Answer.Type = yield* send({
        body: {
          fields: ROW_FIELDS,
          jql,
          maxResults,
          ...(token !== undefined && { nextPageToken: token }),
        },
        method: "POST",
        path: `${API}/search/jql`,
        reads: true,
      }).pipe(service.as(Answer));
      const rows = page.issues.flatMap(rowIn);
      const shown = rows.filter(({ item }) => item !== undefined);
      unreadable += page.issues.length - shown.length;
      const next =
        page.isLast === true ? undefined : (page.nextPageToken ?? undefined);
      const more = next !== undefined && next !== token;
      if (!more || rows.some((row) => row.item !== undefined && isNew(row))) {
        // The search orders by what its index holds, which can be behind the time an issue shows.
        const inOrder = rows.toSorted((a, b) => {
          if (a.at === b.at) {
            return 0;
          }
          return isBefore(input, a.at, b.at) ? -1 : 1;
        });
        return { isStuck: false, more, rows: inOrder, unreadable };
      }
      token = next;
    }
    return { ...NOTHING, isStuck: true, unreadable };
  });

const notTaken = ({ account, source }: Source) =>
  new ItemsFailed({
    account,
    code: "invalid",
    said: "Jira does not take this question: a person, a label or a saved filter in it may not be there for this account.",
    source,
  });

/** The list as `who` sees it: over these projects, one saved filter, or what concerns the account. */
export const listAs = (
  who: Source,
  input: ListInput,
  place: Place | undefined,
  scopes: readonly string[] | undefined,
  view: string | undefined
) => {
  const ask = (
    projects: readonly string[] | undefined,
    keys: readonly string[] | undefined
  ) =>
    rowsOf(
      who,
      input,
      jqlOf(input, { keys, place, scopes: projects, view }),
      place
    );
  // An issue of a project that is not asked for here is none of this site's business.
  const keys = keysIn(input, scopes)?.filter(
    (key) => scopes === undefined || scopes.includes(scopeOf(key))
  );
  if (keys?.length === 0) {
    return Effect.succeed<Found>({ ...NOTHING, missing: [] });
  }
  return ask(scopes, keys).pipe(
    Effect.map((rows): Found => ({ ...rows, missing: [] })),
    Effect.catchIf(isNotValid, () =>
      Effect.gen(function* withoutUnknown() {
        const projects = scopes ?? [];
        const issues = keys ?? [];
        const valid = yield* validOf(who, [
          ...projects.map((scope) => inProjects([scope])),
          ...issues.map(isKey),
        ]);
        if (valid.every(Boolean)) {
          return yield* notTaken(who);
        }
        const there = projects.filter((_, index) => valid[index] === true);
        const missing = projects.filter((_, index) => valid[index] !== true);
        const found = issues.filter(
          (_, index) => valid[projects.length + index] === true
        );
        const isEmpty =
          (scopes !== undefined && there.length === 0) ||
          (keys !== undefined && found.length === 0);
        const rows = isEmpty
          ? NOTHING
          : yield* ask(scopes && there, keys && found).pipe(
              Effect.catchIf(isNotValid, () => Effect.fail(notTaken(who)))
            );
        return { ...rows, missing } satisfies Found;
      })
    )
  );
};
