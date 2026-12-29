/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// "What changed on this site since the last look": the search, its paging and where it goes on.
//
// One JQL query covers the three ways an issue is the person's. Its bound is a number: JQL reads a
// quoted date in the person's own time zone and to the minute, and an unquoted number as
// milliseconds since 1970 (https://support.atlassian.com/jira-software-cloud/docs/jql-fields/). It
// is asked from the start of a minute, so it means the same should Jira round it, and what lies
// before the time that was meant is left out here.
//
// Jira's search is behind its issues by "a few seconds to minutes"
// (https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/), and reconcileIssues
// helps only for issues already known. So a look reads the last ten minutes again, by Jira's clock,
// and leaves out what was seen in them (`seen`).
import { sendingAs } from "atlassian";
import { given } from "connect/service";
import { Effect, Option, Schema } from "effect";

import {
  answeredAt,
  earlierBy,
  ifReadable,
  later,
  minuteOf,
  UtcTime,
} from "./jira-time.ts";
import { service } from "./service.ts";

/** How far before its last answer a look reads again. */
export const OVERLAP_MS = 600_000;
// The issues one search gives. Each can take a request of its own for its comments, so a page is what
// a look can tell of in its time.
export const PAGE = 25;
// How many of a page's last issues say how far it reaches (reachOf).
const LAST_FEW = 5;
const NOT_VALID = 400;

const Seen = Schema.Struct({
  at: Schema.String,
  // What was last told of it, which must not be told again: a status move, a comment, its creation.
  told: Schema.optionalKey(Schema.String),
});

/** Where one site was read to. */
export const Place = Schema.Struct({
  // The site has more than was read: the next look goes on with it at once.
  behind: Schema.optionalKey(Schema.Boolean),
  // Only while a page's times do not lead on (goOn): the page to ask for next, whether this walk from
  // page to page found anything new, and whether it is the second.
  again: Schema.optionalKey(Schema.Boolean),
  found: Schema.optionalKey(Schema.Boolean),
  token: Schema.optionalKey(Schema.String),
  // Only while behind: the site refuses to be asked for watched issues.
  unwatched: Schema.optionalKey(Schema.Boolean),
  // The change time to read on from, itself included.
  from: Schema.String,
  // By issue id: what each recently changed issue was last seen with.
  seen: Schema.Record(Schema.String, Seen),
  // When the site was last read to its end, by Jira's clock, less the overlap.
  since: Schema.String,
});
export type Place = typeof Place.Type;

const Person = Schema.Struct({ accountId: Schema.String });
const Fields = Schema.Struct({
  created: ifReadable(UtcTime),
  creator: ifReadable(Person),
  status: ifReadable(
    Schema.Struct({
      id: Schema.String,
      statusCategory: Schema.Struct({ key: Schema.String }),
    })
  ),
  updated: ifReadable(UtcTime),
});
const FIELDS = Object.keys(Fields.fields);
const issueIn = Schema.decodeUnknownOption(
  Schema.Struct({
    fields: Fields,
    id: Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u)),
    key: ifReadable(Schema.String),
  })
);
const idIn = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String }));

/** An issue that changed. */
export interface Changed {
  /** The key it has now; missing where Jira leaves it out. */
  readonly key?: string | undefined;
  /** Its change time, in UTC. */
  readonly at: string;
  /** How it was last seen, in the last minutes; undefined when it was not. */
  readonly before: typeof Seen.Type | undefined;
  readonly fields: typeof Fields.Type;
  readonly id: string;
}

export interface Look {
  /** Oldest first. */
  readonly changed: readonly Changed[];
  readonly place: Place;
  /** Codes for the look's wide event. */
  readonly said: readonly string[];
  /** The ids of what could not be read: said and passed over, never holding the rest. */
  readonly unreadable: readonly string[];
}

/** The account a request goes as, and the site it goes to. */
export interface At {
  readonly account: string;
  readonly cloudId: string;
  /** The account is an API token. */
  readonly token: boolean;
}

const Found = Schema.Struct({
  isLast: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  issues: Schema.Array(Schema.Unknown),
  nextPageToken: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const MINE = ["reporter", "assignee"];
const mineOr = (unwatched: boolean) =>
  [...MINE, ...(unwatched ? [] : ["watcher"])]
    .map((field) => `${field} = currentUser()`)
    .join(" OR ");
/** Which issues a look is for: those a caller names in JQL, else the person's. */
const whichOf = (only: string | undefined, unwatched: boolean) =>
  `(${only ?? mineOr(unwatched)})`;

/**
 * How far a page reaches. The search orders by what its index holds, while an issue changed this
 * moment may already show its new time: going on from that one's would skip all that lies between.
 * The earliest of the last few seldom does (goOn has the rest).
 */
const reachOf = (read: readonly { readonly at: string }[]) =>
  read
    .slice(-LAST_FEW)
    .map(({ at }) => at)
    .toSorted()
    .at(0);

/** One page of the site's issues of the person's, each issue read by itself. */
const readPage = (
  { account, cloudId, token: isToken }: At,
  asked: {
    readonly from?: string;
    readonly only?: string | undefined;
    readonly token?: string | undefined;
    readonly unwatched: boolean;
  }
) =>
  Effect.gen(function* readOne() {
    const { from, only, token, unwatched } = asked;
    const jql =
      from === undefined
        ? `${whichOf(only, unwatched)} ORDER BY updated DESC`
        : `${whichOf(only, unwatched)} AND updated >= ${minuteOf(from)} ORDER BY updated ASC, key ASC`;
    const { body, headers } = yield* sendingAs(
      service,
      isToken
    ).sendWithHeaders({
      account,
      body: given({
        fields: FIELDS,
        jql,
        maxResults: PAGE,
        nextPageToken: token,
      }),
      method: "POST",
      params: { cloudId },
      path: "/ex/jira/{cloudId}/rest/api/3/search/jql",
      reads: true,
    });
    const page = yield* Effect.succeed(body).pipe(service.as(Found));
    const read: Omit<Changed, "before">[] = [];
    const unreadable: string[] = [];
    for (const raw of page.issues) {
      const issue = Option.getOrUndefined(issueIn(raw));
      const at = issue?.fields.updated;
      if (issue === undefined || at === undefined) {
        unreadable.push(Option.getOrUndefined(idIn(raw))?.id ?? "unknown");
      } else {
        read.push({ at, fields: issue.fields, id: issue.id, key: issue.key });
      }
    }
    return {
      answered: yield* answeredAt(headers),
      last: reachOf(read),
      next:
        page.isLast === true ? undefined : (page.nextPageToken ?? undefined),
      read,
      unreadable,
    };
  });
type Page = Effect.Success<ReturnType<typeof readPage>>;

/** Whether Jira called the request itself wrong, rather than being unable to answer. */
const isNotValid = (failure: {
  readonly _tag: string;
  readonly status?: number;
}) => failure._tag === "ServiceRefused" && failure.status === NOT_VALID;

/**
 * A first page, and without the watched issues when Jira refuses the query: a site can have watching
 * turned off, and what is reported or assigned there still counts.
 */
const readFirst = (at: At, only?: string, from?: string, unwatched = false) => {
  const asked = { only, ...(from !== undefined && { from }) };
  const read = (without: boolean) =>
    readPage(at, { ...asked, unwatched: without }).pipe(
      Effect.map((page) => ({ page, unwatched: without }))
    );
  // One that names its issues itself never asked for the watched ones.
  return unwatched || only !== undefined
    ? read(unwatched)
    : read(false).pipe(Effect.catchIf(isNotValid, () => read(true)));
};

const saidOf = (unwatched: boolean) => (unwatched ? ["watched_left_out"] : []);

/** Where the site is now: nothing is reported for what is there already. */
const startNow = (at: At, only: string | undefined) =>
  Effect.gen(function* readWhereNowIs() {
    const { page, unwatched } = yield* readFirst(at, only);
    const window = earlierBy(page.answered, OVERLAP_MS);
    // A full page that does not reach back so far: only what it showed is known.
    const from =
      page.next === undefined || page.last === undefined
        ? window
        : later(window, page.last);
    return {
      changed: [],
      place: {
        from,
        seen: Object.fromEntries(
          page.read
            .filter((issue) => issue.at >= from)
            .map((issue) => [issue.id, { at: issue.at }])
        ),
        since: from,
      },
      said: saidOf(unwatched),
      unreadable: page.unreadable,
    } satisfies Look;
  });

/** Where to go on after a page. */
const goOn = (
  { again = false, found, from, since, token }: Place,
  page: Page,
  fresh: boolean
): Pick<Place, "again" | "behind" | "found" | "from" | "token"> => {
  const foundAny = fresh || found === true;
  // After an absence, a page with more behind it that reaches the last minutes can be one of issues
  // changed just now and shown so at their old places: its time would skip all that lies between.
  // Without one, what it skipped is read again at the next tick, as all of the last minutes is.
  const recent = earlierBy(page.answered, OVERLAP_MS);
  const skips =
    since < earlierBy(recent, OVERLAP_MS) &&
    page.last !== undefined &&
    page.last >= recent;
  const passed =
    page.last !== undefined && minuteOf(page.last) > minuteOf(from) && !skips;
  if (page.next !== undefined && !passed) {
    // That, or a whole page of one minute, as after a bulk change: only the page's token leads on.
    return { again, behind: true, found: foundAny, from, token: page.next };
  }
  if (token !== undefined && foundAny && !again) {
    // One of them changing meanwhile could move the others past the walk: from the first page again,
    // once. On a busy site every walk finds something new, and none would be the last.
    return { again: true, behind: true, from };
  }
  return page.next === undefined || page.last === undefined
    ? { from: later(since, recent) }
    : { behind: true, from: page.last };
};

/** What the page shows that was not seen like this before, oldest first. */
const freshIn = ({ from, seen }: Place, page: Page): readonly Changed[] => {
  const newest = new Map<string, Changed>();
  for (const issue of page.read) {
    const before = seen[issue.id];
    // Not older than meant, nor than it was seen: the search can be behind what it said before.
    if (issue.at >= from && (before === undefined || before.at < issue.at)) {
      newest.set(issue.id, { ...issue, before });
    }
  }
  return [...newest.values()].toSorted((a, b) => (a.at < b.at ? -1 : 1));
};

/**
 * What changed on the site since `place`, and where to go on. Without a place: where now is, and
 * nothing changed. One page a look, and by the change time rather than by page wherever that leads
 * on, so an issue that changes meanwhile moves no other out of sight. `only` is JQL for other issues
 * than the person's.
 */
export const changedSince = (at: At, place: Place | undefined, only?: string) =>
  Effect.gen(function* lookAtSite() {
    if (place === undefined) {
      return yield* startNow(at, only);
    }
    const { from, seen, since, token } = place;
    const read =
      token === undefined
        ? yield* readFirst(at, only, from, place.unwatched)
        : yield* readPage(at, {
            from,
            only,
            token,
            unwatched: place.unwatched === true,
          }).pipe(
            Effect.map((page) => ({
              page,
              unwatched: place.unwatched === true,
            })),
            // Jira keeps a token for seven days. The walk begins again, at the next tick and not at
            // once, so a site that takes no token is not asked without end.
            Effect.catchIf(isNotValid, () => Effect.undefined)
          );
    if (read === undefined) {
      return {
        changed: [],
        place: { from, seen, since },
        said: ["page_token_dropped"],
        unreadable: [],
      } satisfies Look;
    }
    const { page, unwatched } = read;
    const changed = freshIn(place, page);
    const leadsNowhere = token !== undefined && page.next === token;
    // Again at the next tick, and said: a page that names itself as the next would be asked for ever.
    const next: ReturnType<typeof goOn> = leadsNowhere
      ? { from }
      : goOn(place, page, changed.length > 0);
    const known: Place["seen"] = {
      ...seen,
      ...Object.fromEntries(
        changed.map((issue) => [issue.id, { at: issue.at }])
      ),
    };
    // Kept a little longer than read again: a site that caught up goes back by the overlap. Until it
    // did, what was told is kept too, since an issue not seen is measured by `since`.
    const isNow = new Set(changed.map(({ id }) => id));
    const oldest = earlierBy(next.from, OVERLAP_MS);
    return {
      changed,
      place: {
        ...next,
        unwatched: next.behind === true && unwatched,
        seen: Object.fromEntries(
          Object.entries(known).filter(
            ([id, last]) =>
              last.at >= oldest ||
              (next.behind === true &&
                (last.told !== undefined || isNow.has(id)))
          )
        ),
        since: next.behind === true || leadsNowhere ? since : next.from,
      },
      said: [
        ...saidOf(unwatched),
        ...(leadsNowhere ? ["page_leads_nowhere"] : []),
      ],
      unreadable: page.unreadable,
    } satisfies Look;
  });
