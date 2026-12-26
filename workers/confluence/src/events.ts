/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Pages and blog posts that got a new version, as the events `confluence::on-page-changed` and
// `confluence::on-blogpost-changed`. Atlassian offers webhooks to installed apps, not to a person's
// sign-in, so the worker asks instead, for each event while something observes it. An account can
// reach several sites, each with its own ids, clock and limits: a look asks each for the newest of its
// list. changed-content.ts says how a list is read on.
import { createHash } from "node:crypto";

import { SiteLookup, sitesLayer } from "atlassian";
import { given } from "connect/service";
import { Clock, Effect, Layer, Result, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";
import { changes, PollFailed, refusedPoll } from "iii-effect-adapters/changes";
import type { Poll, RestartReason } from "iii-effect-adapters/changes";
import type { FunctionSpec } from "iii-effect/contract";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import { changedSince, PAUSE, Place } from "./changed-content.ts";
import { isLimit, isOfOneSite } from "./content-list.ts";
import type { Content, Failed } from "./content-list.ts";
import {
  blogPostChanged,
  onAccountRemoved,
  pageChanged,
} from "./event-contracts.ts";
import type { PageChanged } from "./event-contracts.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { preferredSite } from "./site.ts";

// How long a look goes on asking: another site is not begun after it, since a look that ran out of its
// two minutes would ask the same again for ever. What begins just before can still take two requests
// of half a minute each.
const ASKING_MS = 45_000;
// How much one look finds before it asks no other site: what it found is kept until it was sent.
const MOST_FOUND = 250;
// How much of that one look sends.
const MOST_SENT = 50;
// How many sites may answer with their limit before a look asks no other: Atlassian has limits of a
// site, and one the app's accounts and sites share.
const MOST_LIMITS = 2;
// How long a site waits after a 429 that does not say.
const WAIT_MS = 60_000;
// The longest wait that is kept: a clock set back, or an odd Retry-After, must not hold it for days.
const MOST_WAIT_MS = 3_600_000;

// A site gone from the account's list is read on where it stood if it is back within this.
const KEPT_MS = 86_400_000;

const Site = Schema.Struct({
  // This machine's time when it was last asked, whether or not it answered.
  asked: Schema.Int,
  // Its list has a rest to read, and answered the last time.
  behind: Schema.optionalKey(Schema.Boolean),
  // This machine's time since when it is missing from the account's sites.
  gone: Schema.optionalKey(Schema.Int),
  // Where its list was read to, once it answered.
  place: Schema.optionalKey(Place),
  // This machine's time before which it is not asked: it answered with its limit.
  resumes: Schema.optionalKey(Schema.Int),
});
type Site = typeof Site.Type;

/** A change that was found and is still to be sent: ids and times, and whether the account did it. */
const Found = Schema.Struct({
  at: Schema.String,
  by_account: Schema.optionalKey(Schema.Boolean),
  created: Schema.Boolean,
  id: Schema.String,
  site: Schema.String,
  space_id: Schema.optionalKey(Schema.String),
  version: Schema.Int,
});
type Found = typeof Found.Type;
// A look asks Confluence and keeps here what it found, or sends what is kept and asks nothing. So one
// whose changes did not all go out is followed by one that sends the very same, whatever Confluence
// shows by then and whichever site's turn it is, and changes() counts the tries of each to the end.
const Cursor = Schema.fromJsonString(
  Schema.Struct({
    found: Schema.Array(Found),
    // By cloud id.
    sites: Schema.Record(Schema.String, Site),
    // Whose it is, as a hash of Atlassian's id of the person: a name given to somebody else's
    // account starts afresh.
    whose: Schema.String,
  })
);
type Sites = Readonly<Record<string, Site>>;

const whoseOf = (identity: string) =>
  createHash("sha256").update(identity).digest("hex").slice(0, 16);

/** What both events say of a change; each adds the id under its own name. */
type Shared = Omit<PageChanged, "page_id">;

/** A failure in words of the worker's own, Atlassian's could name the site, and a wait with an end. */
const failedWith = (reason: string, { retry_after }: Failed) =>
  new PollFailed({
    reason,
    ...given({
      retry_after_ms:
        retry_after === undefined
          ? undefined
          : Math.min(retry_after * 1000, MOST_WAIT_MS),
    }),
  });

const failedAt = (failure: Failed) =>
  failedWith(
    `a Confluence site did not answer (${failure._tag}${failure.status === undefined ? "" : ` ${failure.status}`})`,
    failure
  );

/** When a site was last asked; one asked in the future, before a clock was set back, never was. */
const askedAt = (site: Site | undefined, now: number) => {
  const asked = site?.asked ?? 0;
  return asked > now ? 0 : asked;
};

/** The sites the account reaches, the one asked longest ago first. */
const sitesOf = (account: string, sites: Sites, now: number) =>
  Effect.gen(function* listSites() {
    const lookup = yield* SiteLookup;
    const listed = yield* lookup
      .list(account, yield* preferredSite)
      .pipe(
        Effect.mapError((failure) =>
          failedWith(
            `the account's Confluence sites could not be listed (${failure._tag})`,
            failure
          )
        )
      );
    if (listed.length === 0) {
      return yield* new PollFailed({
        reason:
          "this account reaches no Confluence site: the person has no access to one, or it is an API token and no default site is set",
      });
    }
    return listed
      .map(({ id }) => id)
      .toSorted((a, b) => askedAt(sites[a], now) - askedAt(sites[b], now));
  });

/** How long the site still waits, in milliseconds. */
const waitOf = (site: Site | undefined, now: number) => {
  const left = (site?.resumes ?? 0) - now;
  return left > 0 && left <= MOST_WAIT_MS ? left : 0;
};

/** The sites as kept, those that are gone marked so, and none that was gone for long. */
const stillKept = (
  kept: Sites,
  listed: readonly string[],
  now: number
): Sites =>
  Object.fromEntries(
    Object.entries(kept).flatMap(([id, { gone, ...site }]) => {
      if (gone !== undefined && now - gone >= KEPT_MS) {
        return [];
      }
      return [
        [
          id,
          listed.includes(id)
            ? site
            : { ...site, behind: false, gone: gone ?? now },
        ],
      ];
    })
  );

/**
 * The sites to ask now. While some have more to read, those, and the others when their own time has
 * come: one that takes long to read makes no other wait, and is asked every second alone.
 */
const chosenOf = (
  listed: readonly string[],
  kept: Sites,
  { every, now }: { readonly every: number; readonly now: number }
) => {
  const open = listed.filter((id) => waitOf(kept[id], now) === 0);
  return open.some((id) => kept[id]?.behind === true)
    ? open.filter(
        (id) =>
          kept[id]?.behind === true || now - askedAt(kept[id], now) >= every
      )
    : open;
};

/** The site after it failed: the same place, not read on before its next turn. */
const afterFailure = (
  site: Site | undefined,
  failure: Failed,
  { asked, now }: { readonly asked: number; readonly now: number }
): Site => {
  const wait =
    failure.retry_after === undefined ? WAIT_MS : failure.retry_after * 1000;
  return {
    asked,
    ...given({
      place: site?.place,
      resumes: isLimit(failure)
        ? now + Math.min(Math.max(wait, WAIT_MS), MOST_WAIT_MS)
        : undefined,
    }),
  };
};

/** One look at each site, as far as its time goes; one that fails or waits holds up no other. */
const lookAtSites = (
  { account, user }: { readonly account: string; readonly user: string },
  content: Content,
  stored: Sites
) =>
  Effect.gen(function* readSites() {
    const now = yield* Clock.currentTimeMillis;
    const until = now + ASKING_MS;
    const { poll_seconds } = yield* settings.get;
    const listed = yield* sitesOf(account, stored, now);
    const kept = stillKept(stored, listed, now);
    const chosen = chosenOf(listed, kept, {
      every: poll_seconds * 1000,
      now,
    });
    if (chosen.length === 0) {
      return yield* new PollFailed({
        reason: "Confluence asked for a wait at each of the account's sites",
        retry_after_ms: Math.min(...listed.map((id) => waitOf(kept[id], now))),
      });
    }
    const sites = new Map(Object.entries(kept));
    const found: Found[] = [];
    const said = new Set<string>();
    const unreadable: string[] = [];
    const failures: PollFailed[] = [];
    let limits = 0;
    for (const [index, cloudId] of chosen.entries()) {
      const asked = yield* Clock.currentTimeMillis;
      if (index > 0) {
        if (
          asked >= until ||
          limits >= MOST_LIMITS ||
          found.length >= MOST_FOUND
        ) {
          said.add("sites_left");
          break;
        }
        yield* Effect.sleep(PAUSE);
      }
      const answer = yield* changedSince(
        { account, cloudId, content },
        kept[cloudId]?.place
      ).pipe(Effect.result);
      if (Result.isFailure(answer)) {
        const failed: Failed = answer.failure;
        if (!isOfOneSite(failed)) {
          return yield* failedWith(failed.message, failed);
        }
        failures.push(failedAt(failed));
        limits += isLimit(failed) ? 1 : 0;
        said.add(isLimit(failed) ? "site_limited" : "site_failed");
        sites.set(
          cloudId,
          afterFailure(kept[cloudId], failed, {
            asked,
            now: yield* Clock.currentTimeMillis,
          })
        );
        continue;
      }
      const look = answer.success;
      found.push(
        ...look.changed.map(({ at, by, created, id, space, version }) => ({
          at,
          created,
          id,
          site: cloudId,
          version,
          ...given({
            by_account: by === undefined ? undefined : by === user,
            space_id: space,
          }),
        }))
      );
      unreadable.push(...look.unreadable.map((id) => `${cloudId}/${id}`));
      for (const code of look.said) {
        said.add(code);
      }
      sites.set(cloudId, { asked, behind: look.more, place: look.place });
    }
    const [first] = failures;
    // Nothing to keep: the look fails, and the account waits. With a site that has its own wait, that
    // wait is kept instead.
    if (
      first !== undefined &&
      failures.length === listed.length &&
      (limits === 0 || listed.length === 1)
    ) {
      return yield* first;
    }
    return {
      found,
      said: [...said],
      sites: Object.fromEntries(sites),
      unreadable,
    };
  });

const pollContent = <C extends Shared>(
  content: Content,
  eventOf: (shared: Shared, id: string) => C
) =>
  Effect.fn(`confluence.changed-${content}`)(function* pollFromCursor(
    stored: string | undefined,
    account: string
  ) {
    const connected = yield* service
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
    const kept = restarted === undefined ? at : undefined;
    const isSending = kept !== undefined && kept.found.length > 0;
    const look = isSending
      ? { found: kept.found, said: [], sites: kept.sites, unreadable: [] }
      : yield* lookAtSites({ account, user }, content, kept?.sites ?? {});
    const sending = isSending ? look.found.slice(0, MOST_SENT) : [];
    const found = look.found.slice(sending.length);
    (yield* EvlogLogger).set({
      confluence: {
        account,
        found: isSending ? 0 : found.length,
        sites: Object.keys(look.sites).length,
      },
    });
    return {
      changes: sending.map(({ created, id, ...shared }) =>
        eventOf(
          {
            ...shared,
            account,
            // By the time: Confluence numbers versions anew when one is deleted.
            event_id: `${account}/${shared.site}/${id}/${shared.at}`,
            kind: created ? "created" : "changed",
          },
          id
        )
      ),
      cursor: yield* Schema.encodeEffect(Cursor)({
        found,
        sites: look.sites,
        whose,
      }).pipe(Effect.orDie),
      more:
        found.length > 0 ||
        Object.values(look.sites).some(({ behind }) => behind === true),
      owner: ownerOf(connected),
      restarted,
      said: look.said,
      unreadable: look.unreadable,
    } satisfies Poll<C>;
  });

// Every connected account with Confluence on, unless the person named some.
const watched = settings.get.pipe(
  Effect.flatMap(({ event_accounts }) =>
    service.connected.pipe(
      Effect.map((accounts) =>
        event_accounts.length === 0
          ? accounts
          : accounts.filter((account) => event_accounts.includes(account))
      )
    )
  )
);

/** An event of its own look: only the list somebody observes is asked for. */
const eventsOf = <C extends Shared>(
  event: FunctionSpec<C, C, never>,
  content: Content,
  eventOf: (shared: Shared, id: string) => C
) =>
  changes({
    attempts: settings.get.pipe(
      Effect.map(({ event_attempts }) => event_attempts)
    ),
    dueLimit: settings.get.pipe(Effect.map(({ due_limit }) => due_limit)),
    event,
    every: settings.get.pipe(
      Effect.map(({ poll_seconds }) => `${poll_seconds} seconds` as const)
    ),
    keys: watched,
    poll: pollContent(content, eventOf),
    raisesPerLook: Effect.succeed(MOST_SENT),
  });

export const pageEvents = eventsOf(pageChanged, "page", (shared, page_id) => ({
  ...shared,
  page_id,
}));
export const blogPostEvents = eventsOf(
  blogPostChanged,
  "blogpost",
  (shared, blogpost_id) => ({ ...shared, blogpost_id })
);

/** What is kept about an account goes when the person removes it on Connections. */
const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [pageEvents.kept, blogPostEvents.kept],
  service: service.service,
});

/** The events, their polls and what clears up behind them, on a site lookup. */
export const events = Layer.mergeAll(
  pageEvents.layer,
  blogPostEvents.layer,
  forgetting
).pipe(Layer.provide(sitesLayer(service, "confluence")));
