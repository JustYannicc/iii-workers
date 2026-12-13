// What a person can do in a network's own app that Beeper Desktop's API does not offer. Each
// still answers, with NotSupported saying, for the chat's or account's network, which route does it
// ("needs another route: …") or why nothing can ("not possible: …"), so an agent can tell the
// person where to go. Each is a send: it asks the person's approval first, then answers only the
// hub (`fromHub`), like every function it calls; `refused` is what each answers after both.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { fromHub } from "messages/hub-only";
import { requirePersonApproval } from "person-approval";

import { BeeperAccount, BeeperChat } from "./beeper.ts";
import { json, refuse } from "./client.ts";
import {
  admins,
  block,
  call,
  forward,
  leave,
  location,
  members,
  pin,
  poll,
  profile,
  report,
  story,
  typing,
} from "./contracts.ts";
import { chatPath } from "./shared.ts";
import type { In } from "./shared.ts";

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

/** Beeper cannot do it on any network: refused with the route that can. */
const refusedEverywhere = (
  spec: { readonly id: string },
  route: string = NO_API
) => refuse(operationOf(spec), "another_route", route);

/** Refused for the chat's network. */
const refusedInChat = (
  spec: { readonly id: string },
  chat: string,
  allowing: readonly Network[],
  route?: string
) =>
  chatNetwork(chat).pipe(
    Effect.flatMap((network) =>
      refuseOn(operationOf(spec), network, allowing, route)
    )
  );

/** Refused for the account's network. */
const refusedAsAccount = (
  spec: { readonly id: string },
  account: string,
  allowing: readonly Network[],
  route: (network: string) => string
) =>
  accountNetwork(account).pipe(
    Effect.flatMap((network) =>
      refuseOn(operationOf(spec), network, allowing, route(network))
    )
  );

/** What each write Beeper cannot do answers; unguarded: only after `requirePersonApproval` and `fromHub`. */
export const refused = {
  admins: (input: In<typeof admins>) =>
    refusedInChat(admins, input.chat, [
      "whatsapp",
      "signal",
      "telegram",
      "instagram",
      "discord",
    ]),
  block: () => refusedEverywhere(block),
  call: (input: In<typeof call>) =>
    refusedInChat(
      call,
      input.chat,
      ["whatsapp", "signal", "telegram", "instagram", "x", "discord", "sms"],
      "the network's own app makes calls; Beeper does not carry them"
    ),
  forward: (input: In<typeof forward>) =>
    refusedInChat(
      forward,
      input.chat,
      EVERY.filter((each) => each !== "reddit"),
      "the network's own app forwards a message with its mark; messages::send can send its words, or its file from messages::attachments::get, as a new message"
    ),
  leave: () => refusedEverywhere(leave),
  location: (input: In<typeof location>) =>
    refusedInChat(location, input.chat, [
      "whatsapp",
      "signal",
      "telegram",
      "instagram",
      "sms",
    ]),
  members: () => refusedEverywhere(members),
  pin: (input: In<typeof pin>) =>
    refusedInChat(pin, input.chat, [
      "whatsapp",
      "signal",
      "telegram",
      "discord",
    ]),
  poll: (input: In<typeof poll>) =>
    refusedInChat(poll, input.chat, [
      "whatsapp",
      "signal",
      "telegram",
      "instagram",
      "discord",
    ]),
  profile: (input: In<typeof profile>) =>
    refusedAsAccount(
      profile,
      input.account,
      EVERY.filter((each) => each !== "sms"),
      (network) =>
        kindOf(network) === "linkedin"
          ? "a linkedin worker on the person's signed-in web session; Beeper does not change profiles"
          : "the network's own app or pages; Beeper does not change profiles"
    ),
  report: () =>
    refusedEverywhere(
      report,
      "the network's own app reports a message or a person to its moderators; Beeper Desktop's API has no way to"
    ),
  story: (input: In<typeof story>) =>
    refusedAsAccount(
      story,
      input.account,
      ["telegram", "instagram"],
      () => "the network's own app or API; Beeper does not post stories"
    ),
  typing: () => refusedEverywhere(typing),
};

export const membersLive = implement(members, () =>
  Effect.gen(function* changingMembers() {
    yield* requirePersonApproval(members);
    yield* fromHub("beeper");
    return yield* refused.members();
  })
);
export const leaveLive = implement(leave, () =>
  Effect.gen(function* leaving() {
    yield* requirePersonApproval(leave);
    yield* fromHub("beeper");
    return yield* refused.leave();
  })
);
export const blockLive = implement(block, () =>
  Effect.gen(function* blocking() {
    yield* requirePersonApproval(block);
    yield* fromHub("beeper");
    return yield* refused.block();
  })
);
export const typingLive = implement(typing, () =>
  Effect.gen(function* showingTyping() {
    yield* requirePersonApproval(typing);
    yield* fromHub("beeper");
    return yield* refused.typing();
  })
);
export const reportLive = implement(report, () =>
  Effect.gen(function* reporting() {
    yield* requirePersonApproval(report);
    yield* fromHub("beeper");
    return yield* refused.report();
  })
);
export const pinLive = implement(pin, (input) =>
  Effect.gen(function* pinning() {
    yield* requirePersonApproval(pin);
    yield* fromHub("beeper");
    return yield* refused.pin(input);
  })
);
export const pollLive = implement(poll, (input) =>
  Effect.gen(function* polling() {
    yield* requirePersonApproval(poll);
    yield* fromHub("beeper");
    return yield* refused.poll(input);
  })
);
export const callLive = implement(call, (input) =>
  Effect.gen(function* calling() {
    yield* requirePersonApproval(call);
    yield* fromHub("beeper");
    return yield* refused.call(input);
  })
);
export const locationLive = implement(location, (input) =>
  Effect.gen(function* sharingLocation() {
    yield* requirePersonApproval(location);
    yield* fromHub("beeper");
    return yield* refused.location(input);
  })
);
export const adminsLive = implement(admins, (input) =>
  Effect.gen(function* changingAdmins() {
    yield* requirePersonApproval(admins);
    yield* fromHub("beeper");
    return yield* refused.admins(input);
  })
);
export const forwardLive = implement(forward, (input) =>
  Effect.gen(function* forwarding() {
    yield* requirePersonApproval(forward);
    yield* fromHub("beeper");
    return yield* refused.forward(input);
  })
);
export const profileLive = implement(profile, (input) =>
  Effect.gen(function* changingProfile() {
    yield* requirePersonApproval(profile);
    yield* fromHub("beeper");
    return yield* refused.profile(input);
  })
);
export const storyLive = implement(story, (input) =>
  Effect.gen(function* postingStory() {
    yield* requirePersonApproval(story);
    yield* fromHub("beeper");
    return yield* refused.story(input);
  })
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
