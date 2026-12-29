/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Issues of the person's that changed, as the event `jira::on-issue-changed`. Jira's webhooks need
// an address Jira can reach, so the worker asks instead, while something observes. An account can
// reach several sites, each a Jira of its own with its own ids and clock: a look asks each for one
// page. changed-issues.ts says how a site is read on, issue-kinds.ts what happened to an issue.
import { createHash } from "node:crypto";

import {
  connectedNames,
  findAccount,
  isTokenAccount,
  SiteLookup,
  sitesLayer,
} from "atlassian";
import { given } from "connect/service";
import { Clock, Effect, Layer, Result, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";
import { changes, PollFailed, refusedPoll } from "iii-effect-adapters/changes";
import type { Poll, RestartReason } from "iii-effect-adapters/changes";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import { changedSince, PAGE, Place } from "./changed-issues.ts";
import type { At } from "./changed-issues.ts";
import { issueChanged, onAccountRemoved } from "./contracts/events.ts";
import type { IssueChanged } from "./contracts/events.ts";
import { happenedTo, isLimit, PAUSE } from "./issue-kinds.ts";
import { issueWatching } from "./issue-watch.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

// How long a look goes on asking. Another site is not begun after it and no moves or comments asked
// for, since a look that ran out of its two minutes would ask the same again for ever: what begins
// just before can still take two searches of half a minute each.
const ASKING_MS = 45_000;
// What one look raises: what is over would hold the cursor, and all of it be asked for again.
const MOST_FOUND = 100;

const Cursor = Schema.fromJsonString(
  Schema.Struct({
    // By cloud id: when each site was last asked, whether or not it answered, and where it was read
    // to, once it did.
    sites: Schema.Record(
      Schema.String,
      Schema.Struct({ asked: Schema.Int, place: Schema.optionalKey(Place) })
    ),
    // Whose it is, as a hash of Atlassian's id of the person: a name given to somebody else's
    // account starts afresh.
    whose: Schema.String,
  })
);
type Sites = (typeof Cursor.Type)["sites"];

const whoseOf = (identity: string) =>
  createHash("sha256").update(identity).digest("hex").slice(0, 16);

/** One site's changes since its place, as events. */
const lookAtSite = (
  at: At,
  place: Place | undefined,
  { until, user }: { readonly until: number; readonly user: string }
) =>
  Effect.gen(function* readSite() {
    const look = yield* changedSince(at, place);
    const happened = yield* happenedTo(at, look.changed, {
      since: place?.since ?? "",
      until,
      user,
    });
    const seen = { ...look.place.seen };
    const found = happened.map(({ act, issue, told }): IssueChanged => {
      // What was told last stays known through changes that tell nothing new.
      const last = act ?? issue.before?.told;
      if (last !== undefined && seen[issue.id] !== undefined) {
        seen[issue.id] = { at: issue.at, told: last };
      }
      return {
        account: at.account,
        at: issue.at,
        event_id: `${at.account}/${at.cloudId}/${issue.id}/${issue.at}`,
        issue_id: issue.id,
        site: at.cloudId,
        ...told,
      };
    });
    return { ...look, found, place: { ...look.place, seen } };
  });

/** The sites the account reaches, the one asked longest ago first. */
const sitesOf = (account: string, sites: Sites) =>
  Effect.gen(function* listSites() {
    const lookup = yield* SiteLookup;
    const listed = yield* lookup.list(account).pipe(
      // Not its own words: they can name the site.
      Effect.mapError((failure) => {
        const { retry_after_ms } = refusedPoll(failure);
        return new PollFailed({
          reason: `the account's Jira sites could not be listed (${failure._tag})`,
          ...given({ retry_after_ms }),
        });
      })
    );
    if (listed.length === 0) {
      return yield* new PollFailed({
        reason:
          "this account reaches no Jira site: the person has no access to one",
      });
    }
    return listed
      .map(({ id }) => ({ asked: sites[id]?.asked ?? 0, id }))
      .toSorted((a, b) => a.asked - b.asked)
      .map(({ id }) => id);
  });

/** Whether a failure is one site's alone. Jira's limit and a sign-in that ended are not. */
const isOfOneSite = (failure: {
  readonly _tag: string;
  readonly status?: number;
}) =>
  !isLimit(failure) &&
  [
    "AnswerTooLarge",
    "ServiceRefused",
    "ServiceUnavailable",
    "UnexpectedAnswer",
  ].includes(failure._tag);

/** One page of each site, as far as the look's time goes; a site that fails holds up no other. */
const lookAtSites = (
  {
    account,
    token,
    user,
  }: Pick<At, "account" | "token"> & { readonly user: string },
  kept: Sites
) =>
  Effect.gen(function* readSites() {
    const until = (yield* Clock.currentTimeMillis) + ASKING_MS;
    const sites = new Map(Object.entries(kept));
    const found: IssueChanged[] = [];
    const said = new Set<string>();
    const unreadable: string[] = [];
    const failures: PollFailed[] = [];
    const listed = yield* sitesOf(account, kept);
    // While some have more to read, only those: catching up asks nothing of the others.
    const behind = listed.filter((id) => kept[id]?.place?.behind === true);
    const chosen = behind.length === 0 ? listed : behind;
    let read = 0;
    for (const cloudId of chosen) {
      const asked = yield* Clock.currentTimeMillis;
      if (read + failures.length > 0) {
        if (asked >= until || found.length + PAGE > MOST_FOUND) {
          said.add("sites_left");
          break;
        }
        yield* Effect.sleep(PAUSE);
      }
      const place = kept[cloudId]?.place;
      const answer = yield* lookAtSite({ account, cloudId, token }, place, {
        until,
        user,
      }).pipe(Effect.result);
      if (Result.isFailure(answer)) {
        const failed = refusedPoll(answer.failure);
        if (!isOfOneSite(answer.failure)) {
          return yield* failed;
        }
        failures.push(failed);
        said.add("site_failed");
        // Not behind any more, though it goes on from the same place: a site that fails is asked at
        // the next tick, along with the others.
        sites.set(
          cloudId,
          place === undefined
            ? { asked }
            : { asked, place: { ...place, behind: false } }
        );
        continue;
      }
      const look = answer.success;
      read += 1;
      found.push(...look.found);
      unreadable.push(...look.unreadable.map((id) => `${cloudId}/${id}`));
      for (const code of look.said) {
        said.add(code);
      }
      sites.set(cloudId, { asked, place: look.place });
    }
    const [first] = failures;
    // Any that was not asked is at the next tick, before these.
    if (first !== undefined && failures.length === listed.length) {
      return yield* first;
    }
    return {
      found,
      listed,
      said: [...said],
      sites: Object.fromEntries(sites),
      unreadable,
    };
  });

const pollIssues = (stored: string | undefined, account: string) =>
  Effect.gen(function* lookFromCursor() {
    const connected = yield* findAccount(service)(account).pipe(
      Effect.mapError(refusedPoll)
    );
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
    const { found, listed, said, sites, unreadable } = yield* lookAtSites(
      { account, token: isTokenAccount(connected), user },
      restarted === undefined ? (at?.sites ?? {}) : {}
    );
    (yield* EvlogLogger).set({
      jira: { account, changed: found.length, sites: listed.length },
    });
    return {
      changes: found,
      cursor: yield* Schema.encodeEffect(Cursor)({ sites, whose }).pipe(
        Effect.orDie
      ),
      more: listed.some((id) => sites[id]?.place?.behind === true),
      owner: ownerOf(connected),
      restarted,
      said,
      unreadable,
    } satisfies Poll<IssueChanged>;
  });

// Every connected account with Jira on, unless the person named some.
const watched = settings.get.pipe(
  Effect.flatMap(({ event_accounts }) =>
    connectedNames(service).pipe(
      Effect.map((accounts) =>
        event_accounts.length === 0
          ? accounts
          : accounts.filter((account) => event_accounts.includes(account))
      )
    )
  )
);

export const issueEvents = changes({
  attempts: settings.get.pipe(
    Effect.map(({ event_attempts }) => event_attempts)
  ),
  dueLimit: settings.get.pipe(Effect.map(({ due_limit }) => due_limit)),
  event: issueChanged,
  every: settings.get.pipe(
    Effect.map(({ poll_seconds }) => `${poll_seconds} seconds` as const)
  ),
  keys: watched,
  poll: pollIssues,
  raisesPerLook: Effect.succeed(MOST_FOUND),
});

/** What is kept about an account goes when the person removes it on Connections. */
const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [issueEvents.kept, issueWatching.kept],
  service: service.service,
});

/** The event, its poll and what clears up behind it, on a site lookup. */
export const events = Layer.mergeAll(issueEvents.layer, forgetting).pipe(
  Layer.provide(sitesLayer(service, "jira"))
);
