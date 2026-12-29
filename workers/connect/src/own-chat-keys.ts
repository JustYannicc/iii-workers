// The keys iii's own chats ask its MCP door with, such as Claude Code or Codex run by a chat worker
// on the engine's machine. A person makes a key for each coding agent of theirs (agent-key-page.ts);
// for these chats whoever runs the engine names them once, in CONNECT_OWN_CHATS, and connect makes
// each one's key itself at start. The key goes to the secret store as any other, and nobody is shown
// it: whoever installs the chat takes it from there. One a person withdrew stays withdrawn until
// they press for a new one.
import { randomBytes } from "node:crypto";

import { Effect, Redacted, Schedule, Semaphore } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { mcpClientsMakeOwn } from "./contracts.ts";
import { addClient, ownClients, withdrawnChats } from "./mcp-clients.ts";
import { Operator } from "./operator.ts";

// The start and a press on the page may come together: one key all the same.
const oneAtATime = Semaphore.withPermits(Semaphore.makeUnsafe(1), 1);

/** A key for this chat, unless it has one or a person withdrew it and `asked` for no other: whether none is missing now. */
const keyFor = Effect.fn("connect.keyForOwnChat")(function* keyFor(
  label: string,
  asked: boolean
) {
  const kept = yield* ownClients;
  if (kept.some((client) => client.label === label)) {
    return true;
  }
  // Read after the keys: Revoke marks the chat before it takes the key, so one withdrawn just now is seen here.
  if (!asked && (yield* withdrawnChats.labels).includes(label)) {
    return true;
  }
  const key = Redacted.make(randomBytes(32).toString("hex"));
  const added = yield* addClient(label, key, { own: true });
  if ("id" in added) {
    const log = yield* EvlogLogger;
    // Its id only: never the key, its digest or the name it is saved under.
    log.set({ connect: { own_chat_key: added.id } });
    return true;
  }
  yield* Effect.logWarning(
    `iii's own chat ${label} has no key for the MCP door yet: ${added.why}`
  );
  return false;
});

/** Makes a key for each named chat that has none and whose last one nobody withdrew; the chats still without one. */
export const makeOwnChatKeys = Effect.gen(function* makeOwnChatKeys() {
  const { ownChats } = yield* Operator;
  const missing: string[] = [];
  for (const label of ownChats) {
    if (!(yield* keyFor(label, false))) {
      missing.push(label);
    }
  }
  return missing;
}).pipe(oneAtATime);

/** At start, and each minute for half an hour while a key could not be saved: the store may start later than connect. */
export const keepOwnChatKeys = makeOwnChatKeys.pipe(
  Effect.repeat({
    schedule: Schedule.spaced("1 minute"),
    times: 30,
    while: (missing) => missing.length > 0,
  }),
  Effect.asVoid
);

export const mcpClientsMakeOwnLive = implement(mcpClientsMakeOwn, ({ label }) =>
  Effect.gen(function* makeOwn() {
    const { ownChats } = yield* Operator;
    const withdrawn = yield* withdrawnChats.labels;
    // Only a name the server's definition has, and only once a person withdrew its key.
    if (!ownChats.includes(label) || !withdrawn.includes(label)) {
      return { made: false };
    }
    const made = yield* keyFor(label, true);
    if (made) {
      yield* withdrawnChats.forget(label);
    }
    return { made };
  }).pipe(oneAtATime)
);
