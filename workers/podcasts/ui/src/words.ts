// What the page says, without React: failures, counts and times in a person's words. The worker's
// own messages name functions and settings by id for agents, so the page words each reason itself.
import {
  formatCount,
  formatDuration,
  formatRelativeTime,
  joinDetails,
} from "console-blocks/generated/lib/dashboardblocks/format";

import type {
  EpisodeCard,
  Feed,
  FeedRefused,
  importFeeds,
  search,
} from "../../src/own.contracts.ts";

type Reason = FeedRefused["reason"];
type FeedShown = typeof Feed.Type;

const REASONS = {
  address_missing: "The private address of this podcast is no longer kept.",
  address_unusable: "That is not a web address a podcast can be read from.",
  blocked_address: "That address is on a private network, so it is not read.",
  busy: "The podcast's site asked to be left alone for a while.",
  gone: "The podcast's site says this feed is gone for good.",
  not_a_feed: "What is at that address is not a podcast feed.",
  not_kept: "What the podcast's site sent could not be kept just now.",
  not_found: "There is no feed at that address.",
  nothing_to_play: "This feed has no episode to listen to or watch.",
  refused: "The podcast's site refused to send the feed.",
  same_address:
    "This address leads to a feed you already follow, so iii reads it only once.",
  same_show:
    "This looks like a show you already follow from another address. Choose Follow again to have both.",
  secrets_unavailable: "The private address could not be reached just now.",
  sign_in_refused:
    "The podcast's site did not accept the address or the sign-in.",
  timeout: "The podcast's site took too long to answer.",
  too_large:
    "This feed is larger than iii is set to read. You can raise the limit in the settings.",
  unreachable: "The podcast's site could not be reached.",
} satisfies Record<Reason, string>;

/** What another address puts right; the rest passes by itself or is said in full above. */
const NEEDS_ADDRESS: ReadonlySet<Reason> = new Set([
  "address_missing",
  "address_unusable",
  "gone",
  "not_found",
  "sign_in_refused",
]);

/** Why iii itself stopped following a podcast: it is there twice. */
const TWICE: ReadonlySet<Reason> = new Set(["same_address", "same_show"]);

/** What is said in full by its reason: trying again changes nothing. */
const SETTLED: ReadonlySet<Reason> = new Set([...TWICE, "too_large"]);

/** What a list says when it could not be read and nothing was read before. */
export const UNREAD = "This could not be read just now.";

/**
 * What a podcast's row says is wrong, and what happens next. One no longer followed is not read, so
 * all it says is why iii itself stopped following it.
 */
export const problemWords = ({
  followed,
  problem,
}: Pick<FeedShown, "followed" | "problem">) => {
  if (problem === undefined || (!followed && !TWICE.has(problem.reason))) {
    return;
  }
  const { reason } = problem;
  if (NEEDS_ADDRESS.has(reason)) {
    return `${REASONS[reason]} If you have a new address, open the podcast and choose Change address.`;
  }
  return SETTLED.has(reason)
    ? REASONS[reason]
    : `${REASONS[reason]} iii keeps trying.`;
};

/** A failure as the page's calls give it: a typed one by its tag, with what words need of it. */
interface Failed {
  readonly _tag: string;
  readonly feed_id?: string;
  readonly reason?: string;
  readonly same_address?: boolean;
  readonly title?: string;
}

const isReason = (reason: string | undefined): reason is Reason =>
  reason !== undefined && Object.hasOwn(REASONS, reason);

const PLAIN = new Map([
  [
    "ConsoleNotConnected",
    "The console is not connected right now, so nothing was sent. Try again in a moment.",
  ],
  ["FileUnusable", "That file could not be read as a list of podcasts."],
  ["NoSuchFeed", "This podcast is no longer in your list."],
  [
    "NotThatFeed",
    "This podcast has another name by now, so it was not deleted. Look at the list again.",
  ],
  [
    "PrivateAddress",
    "This address holds a key or a sign-in, or leads to one, so it stays private.",
  ],
]);

/** Whether a podcast was refused only because it looks like one that is followed already. */
export const looksFollowed = (failure: Failed | undefined) =>
  failure?._tag === "AlreadyFollowed" && failure.same_address === false;

/**
 * A failed call in words. `stopped` holds the ids of podcasts no longer followed: one of those is
 * in the list already, but to be followed again rather than added.
 */
export const failureWords = (
  failure: Failed | undefined,
  stopped: ReadonlySet<string> = new Set()
) => {
  if (failure?._tag === "FeedRefused" && isReason(failure.reason)) {
    return REASONS[failure.reason];
  }
  if (failure?._tag === "AlreadyFollowed" && failure.same_address === false) {
    return `This looks like ${failure.title}, which you already follow from another address.`;
  }
  if (failure?._tag === "AlreadyFollowed") {
    return stopped.has(failure.feed_id ?? "")
      ? `You stopped following ${failure.title}. Follow it again from your list.`
      : `${failure.title} is already in your list.`;
  }
  if (failure?._tag === "DirectoryUnavailable") {
    if (failure.reason === "not_a_name") {
      return "That looks like an address, so it was not sent to Apple. Search by the podcast's name.";
    }
    return failure.reason === "busy"
      ? "Apple's podcast directory is busy. Try again in a minute."
      : "Apple's podcast directory did not answer. Try again in a moment.";
  }
  return (
    PLAIN.get(failure?._tag ?? "") ??
    "That did not work. Try again in a moment."
  );
};

/** Why an import failed: here "not a feed" is about the file, not an address. */
export const importFailureWords = (failure: Failed | undefined) => {
  if (failure?.reason === "too_large") {
    return "That file is too large. A list of podcasts is at most 5 MB.";
  }
  return failure?.reason === "not_a_feed"
    ? "That file is not a list of podcasts. Export your subscriptions as OPML from the other app and pick that file."
    : failureWords(failure);
};

/** What an import did, a sentence each. */
export const importWords = ({
  added,
  already,
  stopped,
  unusable,
}: typeof importFeeds.output.Type) => [
  `${formatCount(added)} added.${added === 0 ? "" : " Their episodes appear within minutes."}`,
  `${formatCount(already)} already in your list.`,
  ...(stopped === 0
    ? []
    : [
        `${formatCount(stopped)} kept and not followed, under Show unfollowed.`,
      ]),
  `${formatCount(unusable)} could not be used.`,
];

const episodesWords = (count: number) =>
  count === 1 ? "1 episode" : `${formatCount(count)} episodes`;

/** What a directory search could not show. */
export const searchNotice = ({
  left_out: omitted,
  more,
  podcasts,
}: typeof search.output.Type) => {
  if (podcasts.length === 0 && omitted === 0) {
    return "Nothing found. Try other words, or add it by its address.";
  }
  return joinDetails(
    omitted > 0 &&
      `${formatCount(omitted)} ${omitted === 1 ? "match" : "matches"} without a feed address or title`,
    more && "There may be more matches. Try a more specific name."
  );
};

/** The line under a podcast the search found. */
export const foundWords = ({
  author,
  episodes,
}: (typeof search.output.Type)["podcasts"][number]) =>
  joinDetails(author, episodes !== undefined && episodesWords(episodes));

/** What looking for new episodes found. */
export const checkedWords = (found: number) =>
  found === 0
    ? "Nothing new."
    : `${formatCount(found)} new ${found === 1 ? "episode" : "episodes"}.`;

const ago = (time: string, now: Date) =>
  formatRelativeTime(time, now, {
    style: "long",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

/** The line under a podcast's title: who makes it, how much there is and how new it is. */
export const feedWords = (feed: FeedShown, now: Date) =>
  feed.followed &&
  feed.episodes === 0 &&
  feed.checked_at === undefined &&
  feed.problem === undefined
    ? joinDetails(
        feed.author,
        "Not read yet, its episodes appear within minutes"
      )
    : joinDetails(
        feed.author,
        episodesWords(feed.episodes),
        feed.latest_at !== undefined && `newest ${ago(feed.latest_at, now)}`
      );

const KINDS = new Map([
  ["bonus", "Bonus"],
  ["trailer", "Trailer"],
]);

/** The line under an episode's title: when it came out, how long it runs, which one it is. */
export const episodeWords = (
  {
    duration_seconds: seconds,
    number,
    published_at: published,
    season,
    type,
  }: typeof EpisodeCard.Type,
  now: Date
) =>
  joinDetails(
    published !== undefined && ago(published, now),
    seconds !== undefined &&
      seconds >= 60 &&
      formatDuration(seconds * 1000, { smallest: "minute" }),
    season !== undefined && `Season ${season}`,
    number !== undefined && `Episode ${number}`,
    KINDS.get(type ?? "")
  );
