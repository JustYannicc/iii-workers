/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// "What happened to the deployments of this team since the last look": the list, its paging, and
// the deployments that are followed until nothing more can come of them.
//
// Vercel lists deployments by when they were created, newest first, and `since` and `until` go by
// that time alone (https://vercel.com/docs/rest-api/deployments/list-deployments). A build that ends
// an hour later is in no later page, so whatever is not over yet is kept and asked for by its id.
import { given } from "connect/service";
import { Clock, Effect, Result, Schema } from "effect";
import type { refusedPoll } from "iii-effect-adapters/changes";

import {
  reachedBy,
  readRows,
  stepsOf,
  teamIdOf,
  Time,
  Waits,
  waitsFor,
} from "./deployment-steps.ts";
import type { At, Listed } from "./deployment-steps.ts";
import type { DeploymentChanged } from "./event-contracts.ts";
import { vercel } from "./service.ts";

/** How far before its last answer a look reads again, for a deployment that turns up late. */
const OVERLAP_MS = 120_000;
/** Deployments a request lists, and a first look, which reports none of them. */
const PAGE = 50;
const FIRST_PAGE = 100;
/** Between two requests of one look. */
export const PAUSE = "200 millis";
// What is followed: asked for by id, so many at a look, whoever was asked longest ago first. Those
// that only wait to be promoted, which can take weeks, have a share of their own: the newest at each
// look, since one of them is what a person promotes as a rule, and as many of the others in turn.
const MOST_UNFINISHED = 40;
const MOST_UNPROMOTED = 10;
// Those that were in a request that failed are asked for one by one, since one of them can be why.
const MOST_ALONE = 5;
const MOST_FOLLOWED = 500;
// What Vercel keeps by default: https://vercel.com/docs/deployment-retention
const FOLLOWED_FOR_MS = 30 * 24 * 60 * 60 * 1000;
// How long Vercel may leave one out before it counts as deleted. By time and not by looks: they are
// a second apart while another account has much to read.
const MISSING_FOR_MS = 24 * 60 * 60 * 1000;
/** The most changes one team's look finds: three for each listed, two for each followed. */
export const MOST_PER_TEAM =
  3 * PAGE + 2 * (MOST_UNFINISHED + 2 * MOST_UNPROMOTED + MOST_ALONE);

const Known = Schema.Struct({
  // The last request it was in failed: ask for it by itself.
  alone: Schema.optionalKey(Schema.Boolean),
  created: Time,
  id: Schema.String,
  // Since when Vercel leaves it out of its answers, by Vercel's clock.
  missing: Schema.optionalKey(Schema.Finite),
  // How far it had come when it was last told.
  told: Schema.Int,
  // What may still come of it; without, it is kept only as long as the list shows it again.
  waits: Schema.optionalKey(Waits),
});
type Known = typeof Known.Type;

/** Where one team was read to. */
export const Place = Schema.Struct({
  // What was created since is read again: Vercel's time, less the overlap.
  from: Schema.Finite,
  // In the order they were last seen, so those at the front are asked for first.
  known: Schema.Array(Known),
  // More was created since than a page holds: read down to `until` so far, and once `from` is
  // reached, `top` is where to go on from.
  walk: Schema.optionalKey(
    Schema.Struct({ top: Schema.Finite, until: Schema.Finite })
  ),
});
export type Place = typeof Place.Type;

/** What holds for a whole look. */
interface Looking {
  /** Whether a failure is one team's alone. */
  readonly isOfOneTeam: (failure: {
    readonly _tag: string;
    readonly status?: number;
  }) => boolean;
  /** This machine's time after which nothing more is asked. */
  readonly until: number;
}

const Page = Schema.Struct({
  deployments: Schema.Array(Schema.Unknown),
  pagination: Schema.Struct({ next: Schema.NullOr(Schema.Finite) }),
});

/**
 * When Vercel answered, by its own clock (the Date header, which every web server sends). This
 * machine's clock only stands in where a proxy took it off.
 */
const answeredAt = (headers: Readonly<Record<string, string>>) => {
  const date = Date.parse(headers.date ?? "");
  return Number.isNaN(date) ? Clock.currentTimeMillis : Effect.succeed(date);
};

const readPage = (
  at: At,
  query: Readonly<Record<string, number | undefined>>
) =>
  vercel
    .sendWithHeaders({
      account: at.account,
      method: "GET",
      path: "/v7/deployments",
      query: { ...query, teamId: teamIdOf(at) },
    })
    .pipe(
      Effect.flatMap(({ body, headers }) =>
        Effect.gen(function* readAnswer() {
          const { deployments, pagination } = yield* Effect.succeed(body).pipe(
            vercel.as(Page)
          );
          return {
            ...readRows(deployments),
            answered: yield* answeredAt(headers),
            next: pagination.next,
          };
        })
      )
    );

// Vercel takes several ids as `ids` repeated, up to 100, and connect takes one value for each name
// of a query, so the names are in the path: one path for each number of them.
const ONE_ID = "/v7/deployments?ids={a}";
interface PathByCount {
  readonly [count: number]: string;
}
const BY_COUNT: PathByCount = {
  1: ONE_ID,
  2: "/v7/deployments?ids={a}&ids={b}",
  3: "/v7/deployments?ids={a}&ids={b}&ids={c}",
  4: "/v7/deployments?ids={a}&ids={b}&ids={c}&ids={d}",
  5: "/v7/deployments?ids={a}&ids={b}&ids={c}&ids={d}&ids={e}",
  6: "/v7/deployments?ids={a}&ids={b}&ids={c}&ids={d}&ids={e}&ids={f}",
  7: "/v7/deployments?ids={a}&ids={b}&ids={c}&ids={d}&ids={e}&ids={f}&ids={g}",
  8: "/v7/deployments?ids={a}&ids={b}&ids={c}&ids={d}&ids={e}&ids={f}&ids={g}&ids={h}",
  9: "/v7/deployments?ids={a}&ids={b}&ids={c}&ids={d}&ids={e}&ids={f}&ids={g}&ids={h}&ids={i}",
  10: "/v7/deployments?ids={a}&ids={b}&ids={c}&ids={d}&ids={e}&ids={f}&ids={g}&ids={h}&ids={i}&ids={j}",
};
const NAMES = "abcdefghij";

const readByIds = (at: At, ids: readonly string[]) =>
  vercel
    .send({
      account: at.account,
      method: "GET",
      params: Object.fromEntries(
        ids.map((id, index) => [NAMES.charAt(index), id])
      ),
      path: BY_COUNT[ids.length] ?? ONE_ID,
      query: { limit: ids.length, teamId: teamIdOf(at) },
    })
    .pipe(
      vercel.as(Page),
      Effect.map(({ deployments }) => readRows(deployments))
    );

/** Where to read on below a page, or none when it reached the place or was the last. */
const below = (
  page: { readonly next: number | null; readonly read: readonly Listed[] },
  { from, until }: { readonly from: number; readonly until: number }
) => {
  if (page.next === null) {
    return;
  }
  const last = Math.min(...page.read.map(({ created }) => created), until);
  // The last one's own time once more, since others can share it; then on below it. A page with
  // nothing readable on it goes on where Vercel says.
  const again = Math.floor(last) + 1;
  const lower = again < until ? again : Math.floor(last);
  const next = page.read.length === 0 ? page.next : lower;
  return next < until && next > from ? next : undefined;
};

/** Those followed that the list did not show, whoever was asked longest ago first, by request. */
const toAsk = (known: Iterable<Known>, shown: ReadonlySet<string>) => {
  const left = [...known].filter(({ id }) => !shown.has(id));
  const together = left.filter(({ alone }) => alone !== true);
  const staged = together.filter(({ waits }) => waits === "promotion");
  const newest = staged
    .toSorted((a, b) => b.created - a.created)
    .slice(0, MOST_UNPROMOTED);
  const ids = [
    ...together
      .filter(({ waits }) => waits === "end")
      .slice(0, MOST_UNFINISHED),
    ...newest,
    ...staged.filter((one) => !newest.includes(one)).slice(0, MOST_UNPROMOTED),
  ].map(({ id }) => id);
  return [
    ...Array.from({ length: Math.ceil(ids.length / NAMES.length) }, (_, n) =>
      ids.slice(n * NAMES.length, (n + 1) * NAMES.length)
    ),
    ...left
      .filter(({ alone, waits }) => alone === true && waits !== undefined)
      .slice(0, MOST_ALONE)
      .map(({ id }) => [id]),
  ];
};

/** What a look knows of a team's deployments, and the changes it finds. */
const tracking = (at: At, place: Place | undefined, user: string) => {
  const known = new Map(place?.known.map((one) => [one.id, one]));
  const found: { created: number; steps: readonly DeploymentChanged[] }[] = [];
  // To the end: seen last.
  const put = (one: Known) => {
    known.delete(one.id);
    known.set(one.id, one);
  };
  return {
    found: () =>
      found
        .toSorted((a, b) => a.created - b.created)
        .flatMap(({ steps }) => steps),
    known,
    /** Asked for and not given: gone, once that has been so for a day. */
    miss: (id: string, now: number) => {
      const one = known.get(id);
      if (one === undefined) {
        return;
      }
      const { alone: _, missing = now, ...rest } = one;
      if (now - missing >= MISSING_FOR_MS) {
        known.delete(id);
      } else {
        put({ ...rest, missing });
      }
    },
    /** Asked for in a request that failed: the others go first next time. */
    setAside: (id: string, isAlone: boolean) => {
      const one = known.get(id);
      if (one !== undefined) {
        put(isAlone ? { ...one, alone: true } : one);
      }
    },
    take: (one: Listed) => {
      const { created, uid } = one;
      const reached = reachedBy(one);
      // What a first look finds is known as far as it has come, and not told.
      const told = place === undefined ? reached : (known.get(uid)?.told ?? 0);
      found.push({ created, steps: stepsOf(at, one, { told, user }) });
      put({
        created,
        id: uid,
        told: Math.max(told, reached),
        ...given({ waits: waitsFor(one) }),
      });
    },
  };
};
type Tracking = ReturnType<typeof tracking>;

interface Following {
  readonly failure?: Parameters<typeof refusedPoll>[0] & {
    readonly _tag: string;
    readonly status?: number;
  };
  readonly said: readonly string[];
  readonly unreadable: readonly string[];
}

/**
 * Asks for those followed that the list did not show. A request that fails costs only those in it,
 * unless `isOfOneTeam` says that no other would be answered either.
 */
const follow = (
  at: At,
  { known, miss, setAside, take }: Tracking,
  {
    answered,
    isOfOneTeam,
    shown,
    until,
  }: Looking & {
    readonly answered: number;
    readonly shown: readonly Listed[];
  }
): Effect.Effect<
  Following,
  never,
  Effect.Services<ReturnType<typeof readByIds>>
> =>
  Effect.gen(function* askByIds() {
    const unreadable: string[] = [];
    const said = new Set<string>();
    let isTakenApart = false;
    for (const ids of toAsk(
      known.values(),
      new Set(shown.map(({ uid }) => uid))
    )) {
      yield* Effect.sleep(PAUSE);
      if ((yield* Clock.currentTimeMillis) >= until) {
        said.add("follow_later");
        break;
      }
      const answer = yield* readByIds(at, ids).pipe(Effect.result);
      if (Result.isFailure(answer)) {
        const { failure } = answer;
        said.add("follow_failed");
        if (!isOfOneTeam(failure)) {
          return { failure, said: [...said], unreadable };
        }
        // One request a look is taken apart: when several fail, it is seldom one deployment's doing.
        for (const id of ids) {
          setAside(id, !isTakenApart);
        }
        isTakenApart = true;
        continue;
      }
      const { read, unreadable: odd } = answer.success;
      unreadable.push(...odd);
      const byId = new Map(read.map((one) => [one.uid, one]));
      for (const id of ids) {
        const one = byId.get(id);
        if (one === undefined) {
          miss(id, answered);
        } else {
          take(one);
        }
      }
    }
    return { said: [...said], unreadable };
  });

/** What is worth keeping: what the next page or look reads again, and what is still followed. */
const keep = (
  known: Iterable<Known>,
  {
    answered,
    next,
    top,
  }: {
    readonly answered: number;
    readonly next: number | undefined;
    readonly top: number;
  }
) => {
  const isFollowed = ({ created, waits }: Known) =>
    waits !== undefined && answered - created <= FOLLOWED_FOR_MS;
  const all = [...known];
  const followed = all
    .filter(isFollowed)
    .toSorted((a, b) => b.created - a.created);
  const kept = new Set(followed.slice(0, MOST_FOLLOWED).map(({ id }) => id));
  return {
    known: all.flatMap((one): readonly Known[] => {
      if (kept.has(one.id)) {
        return [one];
      }
      const isReadAgain =
        one.created >= top || (next !== undefined && one.created < next);
      const { waits: _, ...rest } = one;
      return isReadAgain ? [rest] : [];
    }),
    tooMany: followed.length > MOST_FOLLOWED,
  };
};

/**
 * One team's changes since its place: a page of its list, and what is followed. Without a place,
 * where now is: nothing is told, and what is under way is followed from here.
 */
export const readTeam = (
  at: At,
  place: Place | undefined,
  { user, ...looking }: Looking & { readonly user: string }
) =>
  Effect.gen(function* readSince() {
    const track = tracking(at, place, user);
    const from = place?.from ?? 0;
    const walk = place?.walk;
    const page = yield* readPage(
      at,
      place === undefined
        ? { limit: FIRST_PAGE }
        : { limit: PAGE, since: from - 1, until: walk?.until }
    );
    // One from before the place that is not known is old, whatever the list was asked for.
    const read = page.read.filter(
      ({ created, uid }) => created >= from || track.known.has(uid)
    );
    for (const one of read) {
      track.take(one);
    }
    const top = walk?.top ?? Math.max(from, page.answered - OVERLAP_MS);
    const next =
      place === undefined
        ? undefined
        : below(
            { next: page.next, read },
            { from, until: walk?.until ?? Number.POSITIVE_INFINITY }
          );
    // Catching up page by page asks for none again: that waits until the list is read.
    const followed: Following =
      walk === undefined
        ? yield* follow(at, track, {
            ...looking,
            answered: page.answered,
            shown: read,
          })
        : { said: [], unreadable: [] };
    const { known, tooMany } = keep(track.known.values(), {
      answered: page.answered,
      next,
      top,
    });
    return {
      failure: followed.failure,
      found: track.found(),
      place: {
        from: next === undefined ? top : from,
        known,
        ...given({
          walk: next === undefined ? undefined : { top, until: next },
        }),
      } satisfies Place,
      said: [...followed.said, ...(tooMany ? ["too_many_unfinished"] : [])],
      unreadable: [...page.unreadable, ...followed.unreadable],
    };
  });
