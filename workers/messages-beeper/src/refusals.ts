// What a person can do in a network's own app that Beeper Desktop's API does not offer. Each
// still answers, with NotSupported saying, for the chat's or account's network, whether another
// route could do it or the network does not allow it, so an agent learns why.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { BeeperAccount, BeeperChat } from "./beeper.ts";
import { json, refuse } from "./client.ts";
import * as c from "./contracts.ts";
import { chatPath } from "./shared.ts";

/** Networks by a word their name holds, as Beeper names them. */
type Network =
  | "whatsapp"
  | "signal"
  | "telegram"
  | "instagram"
  | "discord"
  | "linkedin"
  | "reddit"
  | "sms"
  | "x";
const WORDS: readonly (readonly [string, Network])[] = [
  ["whatsapp", "whatsapp"],
  ["signal", "signal"],
  ["telegram", "telegram"],
  ["instagram", "instagram"],
  ["discord", "discord"],
  ["linkedin", "linkedin"],
  ["reddit", "reddit"],
  ["google messages", "sms"],
  ["sms", "sms"],
  ["twitter", "x"],
];
const kindOf = (network: string): Network | undefined => {
  const lower = network.toLowerCase();
  return lower === "x"
    ? "x"
    : WORDS.find(([word]) => lower.includes(word))?.[1];
};

const NO_API =
  "Beeper Desktop's API has no way to do it; the network allows it, so another route can";

/** Refuses for the network: another route where it allows the thing, else not possible. */
const refuseOn = (
  operation: string,
  network: string,
  allowing: readonly Network[],
  route: string = NO_API
) => {
  const kind = kindOf(network);
  return kind !== undefined && allowing.includes(kind)
    ? refuse(operation, "another_route", route)
    : refuse(operation, "not_possible", `${network} has no such thing`);
};

const chatNetwork = (chat: string) =>
  json(
    { method: "GET", path: chatPath(chat), query: { maxParticipantCount: 1 } },
    BeeperChat
  ).pipe(Effect.map((found) => found.network));
const accountNetwork = (account: string) =>
  json(
    { method: "GET", path: "/v1/accounts" },
    Schema.Array(BeeperAccount)
  ).pipe(
    Effect.map(
      (all) =>
        all.find((each) => each.accountID === account)?.network ?? account
    )
  );

const EVERY: readonly Network[] = [
  "whatsapp",
  "signal",
  "telegram",
  "instagram",
  "discord",
  "linkedin",
  "reddit",
  "sms",
  "x",
];

export const membersLive = implement(c.members, () =>
  refuse("chats::members", "another_route", NO_API)
);
export const leaveLive = implement(c.leave, () =>
  refuse("chats::leave", "another_route", NO_API)
);
export const blockLive = implement(c.block, () =>
  refuse("people::block", "another_route", NO_API)
);
export const typingLive = implement(c.typing, () =>
  refuse("typing", "another_route", NO_API)
);
export const pinLive = implement(c.pin, (input) =>
  chatNetwork(input.chat).pipe(
    Effect.flatMap((network) =>
      refuseOn("pin", network, ["whatsapp", "signal", "telegram", "discord"])
    )
  )
);
export const pollLive = implement(c.poll, (input) =>
  chatNetwork(input.chat).pipe(
    Effect.flatMap((network) =>
      refuseOn("polls::create", network, [
        "whatsapp",
        "signal",
        "telegram",
        "instagram",
        "discord",
      ])
    )
  )
);
export const profileLive = implement(c.profile, (input) =>
  accountNetwork(input.account).pipe(
    Effect.flatMap((network) =>
      refuseOn(
        "profile::update",
        network,
        EVERY.filter((each) => each !== "sms"),
        kindOf(network) === "linkedin"
          ? "Beeper does not change profiles; LinkedIn's own pages can, through the person's signed-in web session"
          : "Beeper does not change profiles; the network's own app or pages can"
      )
    )
  )
);
export const storyLive = implement(c.story, (input) =>
  accountNetwork(input.account).pipe(
    Effect.flatMap((network) =>
      refuseOn(
        "stories::post",
        network,
        ["telegram", "instagram"],
        "Beeper does not post stories; the network's own API or pages can"
      )
    )
  )
);
export const callLive = implement(c.call, () =>
  refuse(
    "calls::start",
    "not_possible",
    "calls are not carried by Beeper; they ring only in the network's own app"
  )
);

export const refusals = [
  membersLive,
  leaveLive,
  blockLive,
  typingLive,
  pinLive,
  pollLive,
  profileLive,
  callLive,
  storyLive,
] as const;
