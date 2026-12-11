// What a person can do in Twitch's own app that this worker cannot do through Helix, and why:
// NotOffered names the route that does it; NotPossible says Twitch itself has no such thing.
// Every refusing function fails with one of these before it sends anything.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";
import { NotOffered, NotPossible } from "watching/backend";

/** The person's own twitch.tv session, as the site itself makes the request. */
export const WEB_SESSION =
  "the signed-in web sessions route: the person's own twitch.tv session, making the request Twitch's site makes to its GraphQL endpoint (gql.twitch.tv).";

/** Twitch pushing events into a WebSocket the person's token subscribes from. */
export const EVENTSUB =
  "EventSub over a WebSocket held open for the person: the socket carries no token, and each account subscribes through connect::request (POST /helix/eventsub/subscriptions with the socket's session id), and needs the user:read:chat and user:read:whispers scopes, which every account grants by signing in again.";

/** A capability, why Helix lacks it, and the route that does it. */
export interface Gap {
  readonly capability: string;
  readonly reason: string;
  readonly route: string;
}

/** Something Twitch itself does not have. */
export interface Absent {
  readonly capability: string;
  readonly reason: string;
}

/** Fails with NotOffered, naming the route, and says so on the wide event. */
export const notOffered = (gap: Gap) =>
  Effect.gen(function* refusing() {
    const log = yield* EvlogLogger;
    log.set({ twitch: { refused: gap.capability } });
    return yield* new NotOffered({ ...gap, service: "twitch" });
  });

/** Fails with NotPossible, saying why, and says so on the wide event. */
export const notPossible = (absent: Absent) =>
  Effect.gen(function* refusing() {
    const log = yield* EvlogLogger;
    log.set({ twitch: { not_possible: absent.capability } });
    return yield* new NotPossible({ ...absent, service: "twitch" });
  });

/** What the rules are told of a write: that it is one, and the account it acts for when named. */
interface WriteFacts {
  account?: string;
  effect: "write";
}

/** What a function that sends or spends for the person tells the rules: a write, as the account. */
export const asWrite = {
  facts: (input: { readonly account?: string | undefined }) => {
    const facts: WriteFacts = { effect: "write" };
    if (input.account !== undefined) {
      facts.account = input.account;
    }
    return facts;
  },
};
