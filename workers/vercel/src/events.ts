/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Deployments that were created, are over or went to production, as the event
// `vercel::on-deployment-changed`. Vercel's webhooks need an address Vercel can reach, so the worker
// asks instead, while something observes: for each team one page of its list at a look, and what is
// not over yet by its id. account-teams.ts says which teams, team-deployments.ts how one is read on.
import { createHash } from "node:crypto";

import { given } from "connect/service";
import { Clock, Effect, Layer, Result, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";
import { changes, refusedPoll } from "iii-effect-adapters/changes";
import type {
  Poll,
  PollFailed,
  RestartReason,
} from "iii-effect-adapters/changes";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import { isLimit, isWithin, Teams, teamsOf } from "./account-teams.ts";
import { deploymentChanged, onAccountRemoved } from "./event-contracts.ts";
import type { DeploymentChanged } from "./event-contracts.ts";
import { vercel } from "./service.ts";
import { settings } from "./settings.ts";
import { MOST_PER_TEAM, PAUSE, Place, readTeam } from "./team-deployments.ts";

// How long a look goes on asking: no other request is begun after it, and one can take half a
// minute, so a look ends inside its two minutes.
const ASKING_MS = 45_000;
// What one look raises: what is over would hold the cursor, and all of it be asked for again.
const MOST_FOUND = MOST_PER_TEAM + 50;
const MINUTE_MS = 60_000;
const LONGEST_WAIT_MS = 1_800_000;
// The longest wait that is kept: a clock set back, or an odd Retry-After, must not hold it for days.
const MOST_WAIT_MS = 3_600_000;

const TeamRecord = Schema.Struct({
  // When it was last asked, whether or not it answered, by this machine's clock.
  asked: Schema.Finite,
  // Looks in a row that got no answer.
  failures: Schema.optionalKey(Schema.Int),
  place: Schema.optionalKey(Place),
});
type TeamRecord = typeof TeamRecord.Type;

const Cursor = Schema.fromJsonString(
  Schema.Struct({
    // The look before stopped early or is reading a long list: the next one goes on at once.
    goes_on: Schema.optionalKey(Schema.Boolean),
    // By team id, "" for a request that names none.
    records: Schema.Record(Schema.String, TeamRecord),
    // This machine's time before which nothing more is asked: Vercel wanted a wait in the middle of
    // a look, which was kept for what it had read.
    resumes: Schema.optionalKey(Schema.Finite),
    teams: Schema.optionalKey(Teams),
    // Whose it is, as a hash of Vercel's id of the person: a name given to somebody else's account
    // starts afresh.
    whose: Schema.String,
  })
);
type Cursor = typeof Cursor.Type;

const whoseOf = (identity: string) =>
  createHash("sha256").update(identity).digest("hex").slice(0, 16);

/** A team that keeps failing is asked ever less often: after 0, 2, 4 and up to 30 minutes. */
const waitOf = (failures: number) =>
  failures < 2 ? 0 : Math.min(MINUTE_MS * 2 ** (failures - 1), LONGEST_WAIT_MS);

interface Failed {
  readonly _tag: string;
  readonly status?: number;
}
/** Whether a failure is one team's alone. Vercel's limit and a sign-in that ended are not. */
const isOfOneTeam = (failure: Failed) =>
  !isLimit(failure) &&
  [
    "AnswerTooLarge",
    "ServiceRefused",
    "ServiceUnavailable",
    "UnexpectedAnswer",
  ].includes(failure._tag);

/** How long Vercel wants to be left alone: what it says, or a minute, and an hour at most. */
const waitAfter = (failure: Parameters<typeof refusedPoll>[0] & Failed) =>
  isLimit(failure)
    ? Math.min(refusedPoll(failure).retry_after_ms ?? MINUTE_MS, MOST_WAIT_MS)
    : 0;

/** The teams to ask now, the one asked longest ago first. */
const inTurn = (
  ids: readonly string[],
  { goes_on, records }: Pick<Cursor, "goes_on" | "records">,
  { every, now }: { readonly every: number; readonly now: number }
) =>
  ids
    .flatMap((id): readonly { asked: number; id: string }[] => {
      const record = records[id];
      if (record === undefined) {
        return [{ asked: 0, id }];
      }
      const { asked, failures = 0, place } = record;
      const isReadingOn = failures === 0 && place?.walk !== undefined;
      // A look that only goes on from the last one leaves out those whose turn has been.
      const rest = Math.max(waitOf(failures), goes_on === true ? every : 0);
      return isReadingOn || !isWithin(now, asked, rest) ? [{ asked, id }] : [];
    })
    .toSorted((a, b) => a.asked - b.asked)
    .map(({ id }) => id);

/** A look at each team, as far as its time goes; a team that fails holds up no other. */
const lookAtTeams = (
  account: string,
  user: string,
  kept: Pick<Cursor, "goes_on" | "records" | "teams">
) =>
  Effect.gen(function* readTeams() {
    const until = (yield* Clock.currentTimeMillis) + ASKING_MS;
    const { said: listing, teams } = yield* teamsOf(account, kept.teams, until);
    const said = new Set<string>(listing);
    // A team the account left goes with its record.
    const records = new Map(
      teams.ids.flatMap((id): readonly (readonly [string, TeamRecord])[] => {
        const record = kept.records[id];
        return record === undefined ? [] : [[id, record]];
      })
    );
    const { pollSeconds } = yield* settings.get;
    const chosen = inTurn(teams.ids, kept, {
      every: pollSeconds * 1000,
      now: yield* Clock.currentTimeMillis,
    });
    const found: DeploymentChanged[] = [];
    const unreadable: string[] = [];
    const failures: PollFailed[] = [];
    let read = 0;
    let stopped = false;
    let wait = 0;
    for (const team of chosen) {
      if (read + failures.length > 0) {
        yield* Effect.sleep(PAUSE);
        if (
          (yield* Clock.currentTimeMillis) >= until ||
          found.length + MOST_PER_TEAM > MOST_FOUND
        ) {
          said.add("teams_left");
          stopped = true;
          break;
        }
      }
      const before = records.get(team);
      const asked = yield* Clock.currentTimeMillis;
      const answer = yield* readTeam({ account, team }, before?.place, {
        isOfOneTeam,
        until,
        user,
      }).pipe(Effect.result);
      if (Result.isFailure(answer)) {
        const refusal = refusedPoll(answer.failure);
        if (!isOfOneTeam(answer.failure)) {
          if (read === 0) {
            return yield* refusal;
          }
          // What the others answered is told first. This team is the next look's first.
          said.add("stopped_early");
          wait = waitAfter(answer.failure);
          break;
        }
        failures.push(refusal);
        said.add("team_failed");
        records.set(team, {
          ...before,
          asked,
          failures: (before?.failures ?? 0) + 1,
        });
        continue;
      }
      const look = answer.success;
      read += 1;
      found.push(...look.found);
      unreadable.push(...look.unreadable);
      for (const code of look.said) {
        said.add(code);
      }
      records.set(team, { asked, place: look.place });
      if (look.failure !== undefined && !isOfOneTeam(look.failure)) {
        said.add("stopped_early");
        wait = waitAfter(look.failure);
        break;
      }
    }
    const [first] = failures;
    // Any that was not asked is at the next look, before these.
    if (first !== undefined && failures.length === teams.ids.length) {
      return yield* first;
    }
    const reading = [...records.values()].some(
      ({ failures: failing, place }) =>
        failing === undefined && place?.walk !== undefined
    );
    return {
      found,
      goes_on: (stopped || reading) && !said.has("stopped_early"),
      records: Object.fromEntries(records),
      ...given({
        resumes: wait > 0 ? (yield* Clock.currentTimeMillis) + wait : undefined,
      }),
      said: [...said],
      teams,
      unreadable,
    };
  });

const pollDeployments = (stored: string | undefined, account: string) =>
  Effect.gen(function* lookFromCursor() {
    const connected = yield* vercel
      .find(account)
      .pipe(Effect.mapError(refusedPoll));
    const user = connected.identity.id;
    const whose = whoseOf(user);
    const at =
      stored === undefined
        ? undefined
        : yield* Schema.decodeEffect(Cursor)(stored).pipe(
            Effect.orElseSucceed(constUndefined)
          );
    let restarted: RestartReason | undefined;
    if (stored !== undefined && at?.whose !== whose) {
      restarted = at === undefined ? "token_dropped" : "account_changed";
    }
    const wait = (at?.resumes ?? 0) - (yield* Clock.currentTimeMillis);
    if (
      at !== undefined &&
      restarted === undefined &&
      wait > 0 &&
      wait <= MOST_WAIT_MS
    ) {
      return {
        changes: [],
        cursor: yield* Schema.encodeEffect(Cursor)(at).pipe(Effect.orDie),
        owner: ownerOf(connected),
        said: ["still_waiting"],
      } satisfies Poll<DeploymentChanged>;
    }
    const { found, said, unreadable, ...next } = yield* lookAtTeams(
      account,
      user,
      at === undefined || restarted !== undefined ? { records: {} } : at
    );
    (yield* EvlogLogger).set({
      vercel: { account, changed: found.length, teams: next.teams.ids.length },
    });
    return {
      changes: found,
      cursor: yield* Schema.encodeEffect(Cursor)({ ...next, whose }).pipe(
        Effect.orDie
      ),
      more: next.goes_on,
      owner: ownerOf(connected),
      restarted,
      said,
      unreadable,
    } satisfies Poll<DeploymentChanged>;
  });

// Every connected Vercel account, unless the person named some.
const watched = settings.get.pipe(
  Effect.flatMap(({ eventAccounts }) =>
    vercel.connected.pipe(
      Effect.map((accounts) =>
        eventAccounts.length === 0
          ? accounts
          : accounts.filter((account) => eventAccounts.includes(account))
      )
    )
  )
);

export const deploymentEvents = changes({
  attempts: settings.get.pipe(Effect.map(({ eventAttempts }) => eventAttempts)),
  dueLimit: settings.get.pipe(Effect.map(({ dueLimit }) => dueLimit)),
  event: deploymentChanged,
  every: settings.get.pipe(
    Effect.map(({ pollSeconds }) => `${pollSeconds} seconds` as const)
  ),
  keys: watched,
  poll: pollDeployments,
  raisesPerLook: Effect.succeed(MOST_FOUND),
});

/** What is kept about an account goes when the person removes it on Connections. */
export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [deploymentEvents.kept],
  service: vercel.service,
});

/** The event, its poll and what clears up behind it. */
export const events = Layer.mergeAll(deploymentEvents.layer, forgetting);
