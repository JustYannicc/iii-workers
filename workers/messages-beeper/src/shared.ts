// What the backend's handlers share: where Beeper keeps chats and messages, and the wide event.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { part } from "./client.ts";

/** Counts, networks and flags only: message text and people's names never go on a wide event. */
type Noted = Readonly<
  Record<string, string | number | boolean | readonly string[] | undefined>
>;

/** A contract's input, as its handler takes it. */
export type In<S extends { readonly input: { readonly Type: unknown } }> =
  S["input"]["Type"];

export const note = (fields: Noted) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ beeper: fields });
  });

export const DIRECTION = { newer: "after", older: "before" } as const;
export const KIND = { direct: "single", group: "group" } as const;
export const INBOX = {
  archive: "archive",
  low_priority: "low-priority",
  primary: "primary",
} as const;

/** Newest first by time, whatever offset Beeper wrote it in. */
export const newestFirst = (a: { sent_at: string }, b: { sent_at: string }) =>
  Date.parse(b.sent_at) - Date.parse(a.sent_at);

export const chatPath = (id: string) => `/v1/chats/${part(id)}`;
export const messagePath = (chatId: string, id: string) =>
  `${chatPath(chatId)}/messages/${part(id)}`;
