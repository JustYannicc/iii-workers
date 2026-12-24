// What every source hands the index: a conversation with an assistant, its title and times, and
// the messages a person saw in it, oldest first. A source is a worker of its own behind this
// layer (`chat-history-<source>`); the index and every function here only know this shape.

/** A source's name: the part after `chat-history-` in its worker's name, such as `chatgpt`. */
export type Source = string;

/** What a source's name may be: a worker name's characters. */
export const SOURCE_NAME = /^[a-z][a-z0-9-]{0,40}$/u;

/** The source a function reads when the caller names none and the index cannot tell. */
export const DEFAULT_SOURCE: Source = "chatgpt";

/** The worker that serves a source. */
export const sourceWorker = (source: Source) => `chat-history-${source}`;

export interface Message {
  /** The source's own id of the message. */
  readonly id: string;
  readonly role: "user" | "assistant";
  /** Unix milliseconds, or null when the source does not say. */
  readonly createdAt: number | null;
  readonly text: string;
}

/** A role as stored: anything but a person's message is the assistant's. */
export const asRole = (role: string): Message["role"] =>
  role === "user" ? "user" : "assistant";

export interface Conversation {
  readonly source: Source;
  /** The source's own id of the conversation. */
  readonly id: string;
  readonly title: string;
  /** Unix milliseconds. */
  readonly createdAt: number;
  /** Unix milliseconds. */
  readonly updatedAt: number;
  /** Where the person opens it in the assistant's own app, or null. */
  readonly url: string | null;
  readonly archived: boolean;
  readonly messages: readonly Message[];
  /** Part of it could not be read: it never replaces a stored copy. */
  readonly incomplete?: boolean | undefined;
  /** Messages of versions the person did not last see, which can say why a copy got shorter. */
  readonly otherVersions?: number | undefined;
}
