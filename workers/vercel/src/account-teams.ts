/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Which lists of deployments an account has: one for each of its teams. A personal account is a team
// too since 2024 (https://vercel.com/docs/accounts#default-team); where it is not, a request that
// names no team is about it. The list is read again every ten minutes, not at every look.
import { given } from "connect/service";
import { Clock, Effect, Option, Result, Schema } from "effect";
import { PollFailed, refusedPoll } from "iii-effect-adapters/changes";

import { vercel } from "./service.ts";
import { PAUSE } from "./team-deployments.ts";

const LISTED_FOR_MS = 600_000;
const PAGE = 100;
const MOST_PAGES = 5;
const NOT_ALLOWED = 403;
const TOO_MANY = 429;
/** The list of a request that names no team. */
const UNNAMED = "";

/** The teams as they were last listed, and when, by this machine's clock. */
export const Teams = Schema.Struct({
  at: Schema.Finite,
  ids: Schema.Array(Schema.String),
});
export type Teams = typeof Teams.Type;

const TeamsPage = Schema.Struct({
  pagination: Schema.Struct({ next: Schema.NullOr(Schema.Finite) }),
  teams: Schema.Array(Schema.Unknown),
});
const teamIn = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.String.check(Schema.isPattern(/^team_[A-Za-z0-9_-]{1,100}$/u)),
  })
);
const Whose = Schema.Struct({
  user: Schema.Struct({ defaultTeamId: Schema.NullOr(Schema.String) }),
});

/** Whether Vercel wants fewer requests of this account, whichever team they are about. */
export const isLimit = (failure: {
  readonly _tag: string;
  readonly status?: number;
}) => failure._tag === "ServiceRefused" && failure.status === TOO_MANY;

/** Whether some time ago was within the last `ms`. A clock that was set back makes it not so. */
export const isWithin = (now: number, before: number, ms: number) =>
  now >= before && now - before < ms;

const readTeams = (account: string, until: number) =>
  Effect.gen(function* readPages() {
    const ids: string[] = [];
    let next: number | null | undefined;
    for (let pages = 0; pages < MOST_PAGES && next !== null; pages += 1) {
      if (pages > 0) {
        yield* Effect.sleep(PAUSE);
        if ((yield* Clock.currentTimeMillis) >= until) {
          return { all: false, ids };
        }
      }
      const page = yield* vercel
        .send({
          account,
          method: "GET",
          path: "/v2/teams",
          query: { limit: PAGE, until: next },
        })
        .pipe(vercel.as(TeamsPage));
      ids.push(
        ...page.teams
          .flatMap((team) => Option.toArray(teamIn(team)))
          .map(({ id }) => id)
      );
      ({ next } = page.pagination);
    }
    return { all: next === null, ids };
  });

const failed = (failure: {
  readonly _tag: string;
  readonly message: string;
  readonly retry_after?: number | undefined;
}) =>
  new PollFailed({
    reason: `the account's teams could not be listed (${failure._tag})`,
    ...given({ retry_after_ms: refusedPoll(failure).retry_after_ms }),
  });

/**
 * Whether a request that names no team is about something none of the teams is; undefined when
 * Vercel would not say. Its limit alone is a failure, and only while no teams are known.
 */
const hasMore = (
  account: string,
  ids: readonly string[],
  kept: Teams | undefined
) =>
  vercel.send({ account, method: "GET", path: "/v2/user" }).pipe(
    vercel.as(Whose),
    Effect.map(
      ({ user }) =>
        user.defaultTeamId === null || !ids.includes(user.defaultTeamId)
    ),
    Effect.catchIf(
      (failure) => kept !== undefined || !isLimit(failure),
      () => Effect.undefined
    ),
    Effect.mapError(failed)
  );

/** The teams of a listing, with the request that names none where it is about something else. */
const listed = (
  { all, at, ids }: Teams & { readonly all: boolean },
  more: boolean | undefined,
  kept: Teams | undefined
) => {
  // Not known now: as it was, and at first only where there is no team at all, since it would be the
  // default team's list a second time.
  const isMore = more ?? kept?.ids.includes(UNNAMED) ?? ids.length === 0;
  const now = isMore ? [...ids, UNNAMED] : ids;
  return {
    said: [
      ...(all ? [] : ["teams_beyond"]),
      ...(more === undefined ? ["default_team_unknown"] : []),
    ],
    teams: {
      // Asked again at the next look, or a personal account would start late.
      at: more === undefined && kept === undefined ? 0 : at,
      // Not read to its end: what was there before stays.
      ids: all ? now : [...new Set([...now, ...(kept?.ids ?? [])])],
    },
  };
};

/** The account's teams, listed again when it is time. A listing that fails keeps the last one. */
export const teamsOf = (
  account: string,
  kept: Teams | undefined,
  until: number
) =>
  Effect.gen(function* listTeams() {
    const at = yield* Clock.currentTimeMillis;
    if (kept !== undefined && isWithin(at, kept.at, LISTED_FOR_MS)) {
      return { said: [], teams: kept };
    }
    const answer = yield* readTeams(account, until).pipe(Effect.result);
    if (Result.isFailure(answer)) {
      const { failure } = answer;
      if (
        isLimit(failure) ||
        failure._tag === "AccountNotFound" ||
        failure._tag === "SignInRequired"
      ) {
        return yield* failed(failure);
      }
      if (kept !== undefined) {
        return { said: ["teams_not_listed"], teams: { ...kept, at } };
      }
      // A token of one team alone may not be allowed to list them: its requests name none.
      return failure._tag === "ServiceRefused" && failure.status === NOT_ALLOWED
        ? { said: ["teams_not_listed"], teams: { at, ids: [UNNAMED] } }
        : yield* failed(failure);
    }
    const { all, ids } = answer.success;
    yield* Effect.sleep(PAUSE);
    return listed({ all, at, ids }, yield* hasMore(account, ids, kept), kept);
  });
