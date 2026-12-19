// What a person can do in a network's own app that this backend does not carry through Matrix.
// Each still answers, with NotSupported saying for the chat's or account's network which route
// does it ("needs another route: …") or, where the network has no such thing, "not possible: …",
// so an agent can tell the person where to go. Each answers only the hub (`fromHub`) first.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { operationOf } from "messages/backend";
import { fromHub } from "messages/hub-only";

import {
  admins,
  arrange,
  block,
  call,
  create,
  forward,
  leave,
  location,
  markUnread,
  members,
  pin,
  poll,
  profile,
  report,
  start,
  story,
  typing,
  update,
} from "./contracts.ts";
import { networkOf } from "./networks/index.ts";
import type { Operation } from "./networks/network.ts";
import { keptAccount, onePortal, refuse } from "./shared.ts";

const ROUTE = "the network's own app does it; this backend does not carry it";

/** The route for the network where its own app does it, else not possible. */
const refuseOn = (
  spec: { readonly id: string },
  network: string,
  operation: Operation
) => {
  const known = networkOf(network);
  return known.has.has(operation)
    ? refuse(operationOf(spec), "another_route", ROUTE, known.label)
    : refuse(
        operationOf(spec),
        "not_possible",
        "it has no such thing",
        known.label
      );
};

/** A refusal for a chat's network, found from the chat's bridge info. */
const forChat = (
  spec: { readonly id: string },
  chat: string,
  operation: Operation
) =>
  Effect.flatMap(onePortal(chat), (portal) =>
    refuseOn(spec, portal.info.network, operation)
  );

/** A refusal for an account's network; an account no one keeps here is refused as unknown. */
const forAccount = (
  spec: { readonly id: string },
  account: string,
  operation: Operation
) =>
  Effect.flatMap(keptAccount(account), (parts) =>
    refuseOn(spec, parts.network, operation)
  );

export const startLive = implement(start, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forAccount(start, input.account, "start");
  })
);

export const createLive = implement(create, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forAccount(create, input.account, "create");
  })
);

export const blockLive = implement(block, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forAccount(block, input.account, "block");
  })
);

export const profileLive = implement(profile, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forAccount(profile, input.account, "profile");
  })
);

export const storyLive = implement(story, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forAccount(story, input.account, "story");
  })
);

export const updateLive = implement(update, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(update, input.chat, "update");
  })
);

export const arrangeLive = implement(arrange, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(arrange, input.chat, "arrange");
  })
);

export const markUnreadLive = implement(markUnread, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(markUnread, input.chat, "markUnread");
  })
);

export const membersLive = implement(members, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(members, input.chat, "members");
  })
);

export const leaveLive = implement(leave, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(leave, input.chat, "leave");
  })
);

export const typingLive = implement(typing, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(typing, input.chat, "typing");
  })
);

export const reportLive = implement(report, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(report, input.chat, "report");
  })
);

export const pinLive = implement(pin, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(pin, input.chat, "pin");
  })
);

export const pollLive = implement(poll, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(poll, input.chat, "poll");
  })
);

export const callLive = implement(call, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(call, input.chat, "call");
  })
);

export const adminsLive = implement(admins, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(admins, input.chat, "admins");
  })
);

export const locationLive = implement(location, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(location, input.chat, "location");
  })
);

export const forwardLive = implement(forward, (input) =>
  Effect.gen(function* refusing() {
    yield* fromHub("bridges");
    return yield* forChat(forward, input.chat, "forward");
  })
);
