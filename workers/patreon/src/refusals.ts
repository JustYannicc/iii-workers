// What a patron can do in Patreon that this worker does not do, why, and the route it takes; and
// the handlers that refuse with it. Patreon's API gives a patron's sign-in their memberships and
// nothing else: posts, the Library, where playback stopped, comments, messages, chats,
// notifications, search, and every purchase or change are on patreon.com's own pages, which the
// signed-in web sessions route reads as the person.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { NotOffered, NotPossible } from "watching/backend";

import { service } from "./service.ts";

/** Why a capability is not offered, and the route it takes. */
export interface Elsewhere {
  readonly capability: string;
  readonly reason: string;
  readonly route: string;
}

/** Why Patreon itself has no way to do something. */
export interface Impossible {
  readonly capability: string;
  readonly reason: string;
}

/**
 * The signed-in web sessions route, which reads what patreon.com's own pages read as the person.
 * Routes read after "It needs", as NotOffered's message puts them.
 */
export const WEB =
  "the signed-in web sessions route, reading patreon.com's own pages as the person";

/** That route on one page. */
const on = (page: string) => `${WEB}, on ${page}`;

/**
 * What a write in the person's name takes, beyond its route: it spends their money, ends what they
 * paid for, or reaches another person, so it goes ahead only on that person's allow of exactly its
 * arguments in approval-gate (person-approval). A hold, a standing rule or a permissive mode is
 * not one.
 */
export const APPROVED =
  "a person's allow of exactly these arguments in approval-gate, shown in words (what, which account, and how much where its arguments say), used once and refused if anything changed since (a held call, a standing rule or a permissive mode is not one)";

const approved = (page: string) => `${on(page)}, and ${APPROVED}`;

export const POSTS: Elsewhere = {
  capability: "reading the posts of the creators the person supports",
  reason:
    "Patreon's API serves a campaign's posts only to the campaign's owner; for a patron's sign-in it answers with none.",
  route: `${WEB}, whose pages read /api/posts?filter[campaign_id]=…`,
};

const LIBRARY =
  "Patreon keeps the Library (Saved posts, Recently played, Recently viewed) in its app and on its site; its API has no endpoint for them.";
const RESUME =
  "Patreon's app picks up where the person stopped in a video or audio post; its API has no endpoint for that position.";
const MONEY =
  "Patreon's API lets an app read a patron's memberships, not buy, pay or change anything; that happens on patreon.com's own checkout and payment pages, with the person's saved payment method and, for some cards, a bank's confirmation only the person can give.";
const TALK =
  "Patreon's API has no endpoint for a patron's comments, messages or community chats.";
const ACCOUNT =
  "Patreon's API has no endpoint for a patron's own settings: notifications, payment methods, who they block.";
const PATRON =
  "Patreon's API gives a patron's sign-in their identity and memberships, nothing more.";

export const REFUSALS = {
  addToList: {
    capability: "saving a post for later",
    reason: LIBRARY,
    route: WEB,
  },
  buy: {
    capability: "buying from a creator's shop",
    reason: MONEY,
    route: approved("the creator's shop and Patreon's checkout"),
  },
  block: {
    capability: "blocking or unblocking someone",
    reason: ACCOUNT,
    route: approved("the other person's profile page"),
  },
  blocks: {
    capability: "reading whom the person blocked",
    reason: ACCOUNT,
    route: on("the privacy settings page"),
  },
  cancel: {
    capability: "ending a membership, paid or free",
    reason:
      "Patreon's API lets an app read a patron's memberships, not end them; a person ends one in their membership settings.",
    route: approved("the membership settings page"),
  },
  changeTier: {
    capability: "changing a membership's tier or amount",
    reason: MONEY,
    route: approved("Patreon's checkout for the campaign"),
  },
  chat: {
    capability: "posting in a creator's community chat",
    reason: TALK,
    route: approved("the chat's page"),
  },
  chats: {
    capability: "reading a creator's community chats",
    reason: TALK,
    route: WEB,
  },
  comment: {
    capability: "commenting under a post",
    reason: TALK,
    route: approved("the post's page"),
  },
  commentChange: {
    capability: "editing or deleting the person's own comment",
    reason: TALK,
    route: approved("the post's page"),
  },
  comments: {
    capability: "reading the comments under a post",
    reason: TALK,
    route: WEB,
  },
  creators: {
    capability: "finding creators",
    reason: PATRON,
    route: on("Patreon's search"),
  },
  gift: {
    capability: "giving someone a membership",
    reason: MONEY,
    route: approved("the creator's gift checkout"),
  },
  history: {
    capability: "the posts the person played (the Library's Recently played)",
    reason: LIBRARY,
    route: WEB,
  },
  join: {
    capability: "joining a creator",
    reason: MONEY,
    route: approved("Patreon's checkout for the campaign"),
  },
  like: {
    capability: "liking a post or a comment, or taking the like back",
    reason: TALK,
    route: approved("the post's page"),
  },
  listItems: {
    capability: "the posts on a Library list",
    reason: LIBRARY,
    route: WEB,
  },
  lists: {
    capability: "the person's Library lists: Saved posts and Recently played",
    reason: LIBRARY,
    route: WEB,
  },
  message: {
    capability: "sending a creator a direct message",
    reason: TALK,
    route: approved("the conversation's page"),
  },
  messages: {
    capability: "reading the person's direct messages",
    reason: TALK,
    route: WEB,
  },
  notificationSettings: {
    capability: "the person's notification settings",
    reason: ACCOUNT,
    route: on("the notification settings page"),
  },
  notifications: {
    capability: "reading the person's notifications",
    reason: PATRON,
    route: on("the notifications page"),
  },
  pay: {
    capability: "paying what a membership owes",
    reason: MONEY,
    route: approved("the membership's payment page"),
  },
  paymentMethod: {
    capability: "choosing which saved payment method pays",
    reason: ACCOUNT,
    route: approved("the payment methods page"),
  },
  paymentMethods: {
    capability: "reading the person's saved payment methods",
    reason: ACCOUNT,
    route: on("the payment methods page"),
  },
  progress: {
    capability: "where the person stopped in a post",
    reason: RESUME,
    route: WEB,
  },
  purchases: {
    capability: "reading what the person bought in creators' shops",
    reason: PATRON,
    route: on("the purchases page"),
  },
  releases: POSTS,
  removeFromList: {
    capability: "taking a post off Saved posts",
    reason: LIBRARY,
    route: WEB,
  },
  setProgress: {
    capability: "moving where the person stands in a post",
    reason: RESUME,
    route: WEB,
  },
} satisfies Record<string, Elsewhere>;

export const WATCHED: Impossible = {
  capability: "marking a post watched or not watched",
  reason:
    "Patreon has no watched mark for a post, in its app or on its site: it keeps only where playback stopped.",
};

/** The failure a refusing handler ends with: NotOffered, naming the route that does it. */
export const refused = (contract: { readonly id: string }, why: Elsewhere) =>
  Effect.gen(function* refusing() {
    const log = yield* EvlogLogger;
    log.set({ refused: { function: contract.id, why: "another route" } });
    return yield* new NotOffered({ ...why, service: service.id });
  });

/** A handler that fails with NotOffered for why it is done elsewhere, saying so on the wide event. */
export const refuse = <I, O, E>(
  contract: FunctionSpec<I, O, E | NotOffered>,
  why: Elsewhere
) => implement(contract, () => refused(contract, why));

/** A handler that fails with NotPossible: Patreon itself has no way. */
export const impossible = <I, O, E>(
  contract: FunctionSpec<I, O, E | NotPossible>,
  why: Impossible
) =>
  implement(contract, () =>
    Effect.gen(function* refusing() {
      const log = yield* EvlogLogger;
      log.set({ refused: { function: contract.id, why: "not possible" } });
      return yield* new NotPossible({ ...why, service: service.id });
    })
  );
