// What a device says of a chat, and the page it opens. Fixed words: nothing of the chat is in them, since
// a locked screen shows them.

export type ChatKind = "done" | "failed" | "limit" | "needs-you";

const WORDS = {
  done: {
    message: "The answer is in iii.",
    priority: 3,
    title: "A chat is done",
  },
  failed: {
    message: "What went wrong is in iii.",
    priority: 4,
    title: "A chat has failed",
  },
  limit: {
    message: "It does not go on by itself. You can continue it in iii.",
    priority: 4,
    title: "A chat has reached its limit",
  },
  "needs-you": {
    message: "It waits for your answer in iii.",
    priority: 4,
    title: "A chat needs you",
  },
} as const;

/** `count` is of a bundle: so many chats that are done. */
export const chatWords = (kind: ChatKind, count = 1) =>
  kind === "done" && count > 1
    ? {
        message: "Their answers are in iii.",
        priority: WORDS.done.priority,
        title: `${count} chats are done`,
      }
    : WORDS[kind];

const titles = new Set<string>(
  Object.values(WORDS).map(({ title }) => title.toLowerCase())
);
/** Whether `read`, a title in small letters, is one of these: no other worker may use them. */
export const isChatTitle = (read: string) =>
  titles.has(read) || /^\d+ chats are done$/u.test(read);

/** What Inbox says when a chat, or something without one, waits for the person, and when it says so again. */
export const WAITS = WORDS["needs-you"].message;
export const STILL_WAITS = "This is a repeat. It still waits for you in iii.";
export const CHAT_NEEDS_YOU = WORDS["needs-you"].title;

/** The console at `origin`, or in it one chat alone, by the address the console gives a chat. */
export const chatAddress = (origin: string, session: string | undefined) =>
  session === undefined || !session.isWellFormed()
    ? `${origin}/`
    : `${origin}/#/chat/${encodeURIComponent(session)}`;
