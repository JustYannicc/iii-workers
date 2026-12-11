// ChatGPT's data export (Settings → Data controls → Export data): a zip whose
// `conversations.json` (or, in larger exports, `conversations-000.json`, `-001`, …) is an array of
// conversations. Each holds its messages as a tree (`mapping`: node id → { message, parent,
// children }), because editing a message or regenerating a reply starts a branch;
// `current_node` is the leaf the person last saw. Only that branch is kept, as the app shows it.
//
// Kept: what the person wrote and what the assistant answered, as text (`text`, and the text
// parts of `multimodal_text`; an image is "[image]", a voice message its transcript). Left out:
// system and tool messages, messages addressed to a tool (code the assistant ran, searches it
// made), hidden ones (custom instructions, memory), reasoning, and browsing results.

import type { Incoming } from "chat-history/contracts";

type Conversation = Incoming;
type Message = Incoming["messages"][number];

/** What reading an export gave: the conversations, and how many entries were not conversations. */
export interface Parsed {
  readonly conversations: readonly Incoming[];
  readonly skipped: number;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

/** ChatGPT writes times as Unix seconds with a fraction. */
const millis = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value * 1000)
    : null;

const KEPT_ROLES = new Set(["user", "assistant"]);

const partText = (part: unknown): string | null => {
  if (typeof part === "string") {
    return part;
  }
  if (!isObject(part)) {
    return null;
  }
  switch (part.content_type) {
    case "audio_transcription": {
      return text(part.text);
    }
    case "image_asset_pointer": {
      return "[image]";
    }
    default: {
      return null;
    }
  }
};

const contentText = (content: Json): string | null => {
  const parts = Array.isArray(content.parts) ? content.parts : [];
  switch (content.content_type) {
    case "text":
    case "multimodal_text": {
      return parts
        .map(partText)
        .filter((part): part is string => part !== null && part !== "")
        .join("\n");
    }
    default: {
      return null;
    }
  }
};

const messageOf = (node: Json): Message | null => {
  const { message } = node;
  if (!isObject(message)) {
    return null;
  }
  const author = isObject(message.author) ? message.author : {};
  const role = text(author.role);
  if (role === null || !KEPT_ROLES.has(role)) {
    return null;
  }
  const recipient = text(message.recipient);
  if (recipient !== null && recipient !== "all") {
    return null;
  }
  const metadata = isObject(message.metadata) ? message.metadata : {};
  if (metadata.is_visually_hidden_from_conversation === true) {
    return null;
  }
  const content = isObject(message.content) ? message.content : {};
  const body = contentText(content)?.trim() ?? "";
  if (body === "") {
    return null;
  }
  return {
    createdAt: millis(message.create_time),
    id: text(message.id) ?? text(node.id) ?? "",
    role: role === "user" ? "user" : "assistant",
    text: body,
  };
};

/** The node ids from the root to `leaf`, following parents; stops at a cycle. */
const branch = (mapping: Json, leaf: string): readonly string[] => {
  const ids: string[] = [];
  const seen = new Set<string>();
  let at: string | null = leaf;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const node: unknown = mapping[at];
    if (!isObject(node)) {
      break;
    }
    ids.push(at);
    at = text(node.parent);
  }
  return ids.toReversed();
};

/** The leaf to read to: `current_node`, else the newest message's node. */
const leafOf = (raw: Json, mapping: Json): string | null => {
  const current = text(raw.current_node);
  if (current !== null && isObject(mapping[current])) {
    return current;
  }
  let newest: string | null = null;
  let newestAt = -1;
  for (const [id, node] of Object.entries(mapping)) {
    if (!isObject(node) || !isObject(node.message)) {
      continue;
    }
    const at = millis(node.message.create_time) ?? 0;
    if (at >= newestAt) {
      newest = id;
      newestAt = at;
    }
  }
  return newest;
};

const conversationOf = (raw: unknown): Conversation | null => {
  if (!isObject(raw) || !isObject(raw.mapping)) {
    return null;
  }
  const id = text(raw.conversation_id) ?? text(raw.id);
  if (id === null || id === "") {
    return null;
  }
  const { mapping } = raw;
  const leaf = leafOf(raw, mapping);
  const messages = (leaf === null ? [] : branch(mapping, leaf))
    .map((nodeId) => {
      const node = mapping[nodeId];
      return isObject(node) ? messageOf(node) : null;
    })
    .filter((message): message is Message => message !== null);
  const times = messages
    .map((message) => message.createdAt)
    .filter((at): at is number => at !== null);
  const createdAt = millis(raw.create_time) ?? times[0] ?? 0;
  const updatedAt = millis(raw.update_time) ?? times.at(-1) ?? createdAt;
  const title = text(raw.title)?.trim();
  return {
    archived: raw.is_archived === true,
    createdAt,
    id,
    messages,
    title: title === undefined || title === "" ? "Untitled" : title,
    updatedAt,
    url: `https://chatgpt.com/c/${encodeURIComponent(id)}`,
  };
};

/** The export's file names that hold conversations, in the order they are read. */
export const isConversationsFile = (name: string): boolean =>
  /(?:^|\/)conversations(?:-\d+)?\.json$/u.test(name);

/**
 * Reads the parsed JSON of one conversations file. A file that is not an array fails; an entry
 * that is not a conversation is counted as skipped. A conversation with no message a person saw
 * is still kept: its title is searchable.
 */
export const parseConversations = (json: unknown): Parsed | null => {
  if (!Array.isArray(json)) {
    return null;
  }
  const conversations: Conversation[] = [];
  let skipped = 0;
  for (const raw of json) {
    const conversation = conversationOf(raw);
    if (conversation === null) {
      skipped += 1;
    } else {
      conversations.push(conversation);
    }
  }
  return { conversations, skipped };
};
