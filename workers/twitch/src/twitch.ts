// The requests every function shares: who the account is at Twitch, the channels it follows,
// who of them is live, a channel's videos. Each is one or a few requests through connect.
import { SignInRequired } from "connect/contracts";
import { Effect, Schema } from "effect";
import { ownerOf } from "removed-accounts";

import { WrongChannel } from "./contracts-social.ts";
import { send } from "./helix.ts";
import { liveCursor } from "./live-cursor.ts";
import { service } from "./service.ts";
import {
  FollowedAnswer,
  Page,
  StreamAnswer,
  toStream,
  toVideo,
  UserSubscriptionAnswer,
  VideoAnswer,
} from "./shapes.ts";
import type { Stream, VideoType } from "./shapes.ts";

/** The scope every request about followed channels and who of them is live needs. */
export const FOLLOWS_SCOPE = "user:read:follows";

/** The scope Twitch wants before it says whether the person pays for a channel. */
export const SUBSCRIPTIONS_SCOPE = "user:read:subscriptions";

/**
 * Twitch lists the live streams of only the first this many channels a person followed; past
 * it, a channel missing from the live list may be live all the same.
 */
export const MOST_LIVE_LISTED = 2000;

/**
 * Fails before asking Twitch when the sign-in lacks a scope: Twitch answers a missing scope with
 * 401, which connect reads as a sign-in that ended, signing the account out. Signing in again asks
 * for every scope the worker needs.
 */
export const requireScope = (
  who: {
    readonly account: string;
    readonly scopes: readonly string[];
    readonly signInUrl: string;
  },
  scope: string
) =>
  who.scopes.includes(scope)
    ? Effect.void
    : Effect.fail(
        new SignInRequired({
          account: who.account,
          reason: `the sign-in did not grant ${scope}, which this needs; signing in again asks for it.`,
          service: "twitch",
          sign_in_url: who.signInUrl,
        })
      );

/** Helix pages hold at most this many. */
export const MOST_PER_PAGE = 100;

/**
 * How many pages of live streams are read. Twitch lists the live streams of a person's first
 * 2,000 followed channels at most, so 20 pages of 100 hold every one it gives.
 */
const MOST_LIVE_PAGES = 20;

/**
 * Who the account is at Twitch, from connect, without asking Twitch: the account's name, the
 * Twitch user id every request about the person takes, and the scopes it granted.
 */
export const whoIs = (account: string | undefined) =>
  service.find(account).pipe(
    Effect.map((found) => ({
      account: found.account,
      owner: ownerOf(found),
      scopes: found.scopes,
      signInUrl: found.sign_in_url,
      userId: found.identity.id,
    }))
  );

const get = <A>(
  account: string | undefined,
  path: string,
  query: Readonly<Record<string, string | number | boolean | undefined>>,
  decode: Parameters<typeof service.as<A>>[0]
) => send({ account, method: "GET", path, query }).pipe(service.as(decode));

/** A Helix cursor, or null on the last page. */
export const nextOf = (pagination: { readonly cursor?: string } | undefined) =>
  pagination?.cursor === undefined || pagination.cursor === ""
    ? null
    : pagination.cursor;

/** One page of the channels a person follows, the most recently followed first. */
export const followedPage = (
  account: string | undefined,
  userId: string,
  first: number,
  after: string | undefined
) =>
  get(
    account,
    "/helix/channels/followed",
    { after, first: Math.min(first, MOST_PER_PAGE), user_id: userId },
    Page(FollowedAnswer)
  ).pipe(
    Effect.map((page) => ({
      channels: page.data,
      next: nextOf(page.pagination),
      total: page.total,
    }))
  );

/** Up to `most` followed channels, page after page; the cursor after them, or null. */
export const followedChannels = (
  account: string | undefined,
  userId: string,
  most: number,
  after?: string
) =>
  Effect.gen(function* following() {
    const channels: FollowedAnswer[] = [];
    let cursor: string | undefined = after;
    let next: string | null = null;
    let got = 0;
    let total: number | undefined;
    do {
      const page = yield* followedPage(
        account,
        userId,
        most - channels.length,
        cursor
      );
      channels.push(...page.channels);
      got = page.channels.length;
      ({ total } = page);
      ({ next } = page);
      cursor = next ?? undefined;
      // An empty page ends it, whatever cursor it carries.
    } while (next !== null && got > 0 && channels.length < most);
    return {
      channels: channels.slice(0, most),
      next: got === 0 ? null : next,
      total,
    };
  });

/** A partial page is read again. A stream already given can move to another page as viewers change. */
export const livePage = (
  account: string,
  userId: string,
  most: number,
  resume?: { readonly after: string | null; readonly seen: readonly string[] }
) =>
  Effect.gen(function* live() {
    const streams: Stream[] = [];
    const seen = new Set(resume?.seen);
    let after = resume?.after ?? null;
    const asked = new Set([after]);
    for (let page = 0; page < MOST_LIVE_PAGES; page += 1) {
      const answer = yield* get(
        account,
        "/helix/streams/followed",
        { after: after ?? undefined, first: MOST_PER_PAGE, user_id: userId },
        Page(StreamAnswer)
      );
      for (const stream of answer.data) {
        if (seen.has(stream.id)) {
          continue;
        }
        if (streams.length === most) {
          return { next_cursor: liveCursor(account, after, seen), streams };
        }
        seen.add(stream.id);
        streams.push(toStream(stream));
      }
      const next = nextOf(answer.pagination);
      // An empty page, or a cursor this read already asked for, leads nowhere.
      after = answer.data.length === 0 || asked.has(next) ? null : next;
      asked.add(after);
      // A short page with something new ends this read, but Twitch can still give a way to go on.
      if (
        after === null ||
        (answer.data.length < MOST_PER_PAGE && streams.length > 0) ||
        streams.length === most
      ) {
        break;
      }
    }
    // Only a read that gave something new can be gone on from, so the list always ends.
    return {
      next_cursor:
        after === null || streams.length === 0
          ? null
          : liveCursor(account, after, seen),
      streams,
    };
  });

/** A walk or a subscription check reads up to the usual twenty pages in one call. */
export const liveStreams = (account: string, userId: string) =>
  livePage(account, userId, Number.POSITIVE_INFINITY).pipe(
    Effect.map(({ streams }) => streams)
  );

/** One page of a channel's videos, newest first. */
export const channelVideos = (
  account: string | undefined,
  channelId: string,
  options: {
    readonly type?: VideoType | undefined;
    readonly first: number;
    readonly after?: string | undefined;
  }
) =>
  get(
    account,
    "/helix/videos",
    {
      after: options.after,
      first: Math.min(options.first, MOST_PER_PAGE),
      sort: "time",
      type: options.type ?? "all",
      user_id: channelId,
    },
    Page(VideoAnswer)
  ).pipe(
    Effect.map((page) => ({
      // The last page may still carry a cursor, to a page that is empty; only Twitch knows.
      next: page.data.length === 0 ? null : nextOf(page.pagination),
      videos: page.data.map(toVideo),
    }))
  );

const TIERS = new Map([
  ["1000", "Tier 1"],
  ["2000", "Tier 2"],
  ["3000", "Tier 3"],
]);

/** What Twitch says of the person paying for one channel. */
export type Paid =
  | { readonly subscribed: true; readonly tier: string; readonly gift: boolean }
  | { readonly subscribed: false }
  // Twitch keeps some subscription products out of its API and says 403.
  | { readonly subscribed: "unknown"; readonly reason: string };

/** Whether the person pays for a channel: 404 is no, 403 is a product Twitch does not show. */
export const paidFor = (
  account: string | undefined,
  userId: string,
  channelId: string
) =>
  get(
    account,
    "/helix/subscriptions/user",
    { broadcaster_id: channelId, user_id: userId },
    Page(UserSubscriptionAnswer)
  ).pipe(
    Effect.map((page): Paid => {
      const [first] = page.data;
      return first === undefined
        ? { subscribed: false }
        : {
            gift: first.is_gift,
            subscribed: true,
            tier: TIERS.get(first.tier) ?? first.tier,
          };
    }),
    Effect.catchTag("ServiceRefused", (refused) => {
      if (refused.status === 404) {
        return Effect.succeed<Paid>({ subscribed: false });
      }
      if (refused.status === 403) {
        // Twitch says why only in words, which are not passed on.
        return Effect.succeed<Paid>({
          reason: "Twitch does not show this subscription through its API",
          subscribed: "unknown",
        });
      }
      return Effect.fail(refused);
    })
  );

const UserAnswer = Schema.Struct({
  display_name: Schema.String,
  id: Schema.String,
  login: Schema.String,
});

/**
 * Refuses unless `login` names the channel of `channelId` (GET /helix/users needs no scope): the
 * person approved a call naming the login, and what is sent goes to the id.
 */
export const requireChannel = (
  account: string,
  channelId: string,
  login: string
) =>
  get(account, "/helix/users", { id: channelId }, Page(UserAnswer)).pipe(
    Effect.flatMap((page) => {
      const [user] = page.data;
      if (user?.login.toLowerCase() === login) {
        return Effect.void;
      }
      return Effect.fail(
        new WrongChannel({
          channel_id: channelId,
          channel_login: login,
          reason:
            user === undefined
              ? "Twitch knows no channel with that id."
              : `that id is twitch.tv/${user.login}.`,
        })
      );
    })
  );
