// What a person can do in a network's own app that Beeper Desktop's API does not offer. Each
// still answers, with NotSupported saying, for the chat's or account's network, which route does it
// ("needs another route: …") or why nothing can ("not possible: …"), so an agent can tell the
// person where to go.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import type { BackendFailure } from "messages/backend";

import { BeeperAccount, BeeperChat } from "./beeper.ts";
import { json, refuse } from "./client.ts";
import * as c from "./contracts.ts";
import { chatPath } from "./shared.ts";

/** Networks by a word their name holds, as Beeper names them. */
const EVERY = [
  "whatsapp",
  "signal",
  "telegram",
  "instagram",
  "discord",
  "linkedin",
  "reddit",
  "sms",
  "x",
] as const;
type Network = (typeof EVERY)[number];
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
  "the network's own app does it; Beeper Desktop's API has no way to";

/** The operation a backend function is, as the hub names it: its id after `messages-beeper::`. */
const operationOf = (spec: { readonly id: string }) =>
  spec.id.slice(spec.id.indexOf("::") + 2);

/** Refuses for the network: the route that does it where the network allows it, else not possible. */
const refuseOn = (
  operation: string,
  network: string,
  allowing: readonly Network[],
  route: string = NO_API
) => {
  const kind = kindOf(network);
  return kind !== undefined && allowing.includes(kind)
    ? refuse(operation, "another_route", route, network)
    : refuse(operation, "not_possible", "it has no such thing", network);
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

/** A function Beeper cannot do on any network: refused with the route that can. */
const refusedEverywhere = <I, O>(
  spec: FunctionSpec<I, O, typeof BackendFailure.Type>,
  route: string = NO_API
) => implement(spec, () => refuse(operationOf(spec), "another_route", route));

/** A function in a chat, refused for the chat's network. */
const refusedInChat = <I extends { readonly chat: string }, O>(
  spec: FunctionSpec<I, O, typeof BackendFailure.Type>,
  allowing: readonly Network[],
  route?: string
) =>
  implement(spec, (input: I) =>
    chatNetwork(input.chat).pipe(
      Effect.flatMap((network) =>
        refuseOn(operationOf(spec), network, allowing, route)
      )
    )
  );

/** A function as an account, refused for the account's network. */
const refusedAsAccount = <I extends { readonly account: string }, O>(
  spec: FunctionSpec<I, O, typeof BackendFailure.Type>,
  allowing: readonly Network[],
  route: (network: string) => string
) =>
  implement(spec, (input: I) =>
    accountNetwork(input.account).pipe(
      Effect.flatMap((network) =>
        refuseOn(operationOf(spec), network, allowing, route(network))
      )
    )
  );

export const membersLive = refusedEverywhere(c.members);
export const leaveLive = refusedEverywhere(c.leave);
export const blockLive = refusedEverywhere(c.block);
export const typingLive = refusedEverywhere(c.typing);
export const reportLive = refusedEverywhere(
  c.report,
  "the network's own app reports a message or a person to its moderators; Beeper Desktop's API has no way to"
);
export const pinLive = refusedInChat(c.pin, [
  "whatsapp",
  "signal",
  "telegram",
  "discord",
]);
export const pollLive = refusedInChat(c.poll, [
  "whatsapp",
  "signal",
  "telegram",
  "instagram",
  "discord",
]);
export const callLive = refusedInChat(
  c.call,
  ["whatsapp", "signal", "telegram", "instagram", "x", "discord", "sms"],
  "the network's own app makes calls; Beeper does not carry them"
);
export const locationLive = refusedInChat(c.location, [
  "whatsapp",
  "signal",
  "telegram",
  "instagram",
  "sms",
]);
export const adminsLive = refusedInChat(c.admins, [
  "whatsapp",
  "signal",
  "telegram",
  "instagram",
  "discord",
]);
export const forwardLive = refusedInChat(
  c.forward,
  EVERY.filter((each) => each !== "reddit"),
  "the network's own app forwards a message with its mark; messages::send can send its words, or its file from messages::attachments::get, as a new message"
);
export const profileLive = refusedAsAccount(
  c.profile,
  EVERY.filter((each) => each !== "sms"),
  (network) =>
    kindOf(network) === "linkedin"
      ? "a linkedin worker on the person's signed-in web session; Beeper does not change profiles"
      : "the network's own app or pages; Beeper does not change profiles"
);
export const storyLive = refusedAsAccount(
  c.story,
  ["telegram", "instagram"],
  () => "the network's own app or API; Beeper does not post stories"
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
  locationLive,
  adminsLive,
  reportLive,
  forwardLive,
] as const;
