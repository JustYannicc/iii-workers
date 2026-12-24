// ChatGPT's data export (Settings → Data controls → Export data): a zip whose
// `conversations.json` (or, in larger exports, `conversations-000.json`, `-001`, …) is an array of
// conversations. Each holds its messages as a tree (`mapping`: node id → { message, parent,
// children }), because editing a message or regenerating a reply starts a branch;
// `current_node` is the leaf the person last saw. Only that branch is kept, as the app shows it.
//
// Kept: what the person wrote and what the assistant answered, as text (`text`, and the text
// parts of `multimodal_text`; an image is "[image]", a voice message its transcript), and a canvas
// document the assistant wrote whole. Left out on purpose, and counted: the messages of other
// branches, and what the assistant sent to a tool (code it ran, searches it made, changes to a part
// of a canvas document). Left out without a count: system and tool messages, hidden ones (custom
// instructions, memory), reasoning, and browsing results.
//
// Anything else is something this reader does not know: a content or part of another type, a node
// that says nothing of its message, a tree in pieces. Such a conversation is `incomplete` and counted
// as skipped. OpenAI documents none of this, so there will be more that this reader misses: nothing
// an import does deletes an export (src/importer.ts), and a copy with fewer messages
// never replaces a stored one unless its other versions say why (chat-history's index).

import type { Incoming } from "chat-history/contracts";

import { contentText, documentIn, isObject, text } from "./content.ts";
import type { Json } from "./content.ts";

type Message = Incoming["messages"][number];

/** What reading an export gave. */
export interface Parsed {
  readonly conversations: readonly Incoming[];
  /** Entries that were not conversations, and conversations of which a part could not be read. */
  readonly skipped: number;
  /** Messages on branches the person did not last see: edited questions, regenerated answers. */
  readonly otherVersions: number;
  /** What the assistant sent to a tool, whole canvas documents aside. */
  readonly toolTexts: number;
}

/** ChatGPT writes times as Unix seconds with a fraction. */
const millis = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value * 1000)
    : null;

/** What a node of the tree is to the index. */
type Read =
  | { readonly is: "kept"; readonly message: Message }
  | { readonly is: "left out" | "for a tool" | "unknown" };

const LEFT_OUT: Read = { is: "left out" };
const UNKNOWN: Read = { is: "unknown" };

const roleOf = (message: Json) =>
  isObject(message.author) ? text(message.author.role) : null;

const isHidden = ({ metadata }: Json) =>
  isObject(metadata) && metadata.is_visually_hidden_from_conversation === true;

const readNode = (node: Json): Read => {
  const { message } = node;
  if (message === null) {
    return LEFT_OUT;
  }
  if (!isObject(message)) {
    return UNKNOWN;
  }
  const role = roleOf(message);
  if (role === "system" || role === "tool" || isHidden(message)) {
    return LEFT_OUT;
  }
  if (role !== "user" && role !== "assistant") {
    return UNKNOWN;
  }
  const said = contentText(message);
  const recipient = text(message.recipient) ?? "all";
  // Whatever a person writes is theirs, a tool's name before it or not.
  const isForAll = recipient === "all" || role === "user";
  const written = isForAll ? said : documentIn(recipient, said ?? "");
  if (written === undefined) {
    return UNKNOWN;
  }
  if (written === null && !isForAll) {
    return { is: "for a tool" };
  }
  const kept = written?.trim() ?? "";
  return kept === ""
    ? LEFT_OUT
    : {
        is: "kept",
        message: {
          createdAt: millis(message.create_time),
          id: text(message.id) ?? text(node.id) ?? "",
          role,
          text: kept,
        },
      };
};

/**
 * The node ids from the root to `leaf`, following parents, and whether they lead to a root: not
 * where a parent is missing, or the parents run in a circle.
 */
const branch = (mapping: Json, leaf: string) => {
  const ids: string[] = [];
  const seen = new Set<string>();
  let at: unknown = leaf;
  while (typeof at === "string" && !seen.has(at)) {
    seen.add(at);
    const node: unknown = mapping[at];
    if (!isObject(node)) {
      break;
    }
    ids.push(at);
    at = node.parent;
  }
  return {
    ids: ids.toReversed(),
    isWhole: at === null || at === undefined,
  };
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

/**
 * Whether the tree is one this reader knows: every node says what its message is, if only `null`,
 * there is one first node, and some node beside it has a message.
 */
const isKnownTree = (mapping: Json) => {
  const nodes = Object.values(mapping);
  const known = nodes.filter(isObject).filter((node) => "message" in node);
  const first = known.filter(
    ({ parent }) => parent === null || parent === undefined
  );
  return (
    nodes.length > 0 &&
    known.length === nodes.length &&
    first.length === 1 &&
    (nodes.length === 1 || known.some(({ message }) => message !== null))
  );
};

interface Told {
  readonly conversation: Incoming;
  readonly otherVersions: number;
  readonly toolTexts: number;
}

const conversationOf = (raw: unknown): Told | null => {
  if (!isObject(raw) || !isObject(raw.mapping)) {
    return null;
  }
  const id = text(raw.conversation_id) ?? text(raw.id);
  if (id === null || id === "") {
    return null;
  }
  const { mapping } = raw;
  const leaf = leafOf(raw, mapping);
  const seen =
    leaf === null ? { ids: [], isWhole: true } : branch(mapping, leaf);
  const onBranch = new Set(seen.ids);
  const nodeAt = (nodeId: string): Read => {
    const node = mapping[nodeId];
    return isObject(node) ? readNode(node) : UNKNOWN;
  };
  const read = seen.ids.map(nodeAt);
  const messages = read.flatMap((each) =>
    each.is === "kept" ? [each.message] : []
  );
  // The leaf the person last saw is named and not there: which branch it was cannot be told.
  const current = text(raw.current_node);
  const isLeafLost = current !== null && current !== leaf;
  // Or it is not the last: what was said below it would look like another version.
  const hasLater = Object.values(mapping).some(
    (node) => isObject(node) && node.parent === leaf && node.message !== null
  );
  const isIncomplete =
    !isKnownTree(mapping) ||
    !seen.isWhole ||
    isLeafLost ||
    hasLater ||
    read.some((each) => each.is === "unknown");
  const times = messages
    .map((message) => message.createdAt)
    .filter((at): at is number => at !== null);
  const createdAt = millis(raw.create_time) ?? times[0] ?? 0;
  const updatedAt = millis(raw.update_time) ?? times.at(-1) ?? createdAt;
  const title = text(raw.title)?.trim();
  const otherVersions = Object.keys(mapping).filter((nodeId) => {
    if (onBranch.has(nodeId)) {
      return false;
    }
    const { is } = nodeAt(nodeId);
    return is === "kept" || is === "unknown";
  }).length;
  const conversation: Incoming = {
    archived: raw.is_archived === true,
    createdAt,
    id,
    messages,
    otherVersions,
    title: title === undefined || title === "" ? "Untitled" : title,
    updatedAt,
    url: `https://chatgpt.com/c/${encodeURIComponent(id)}`,
  };
  return {
    conversation: isIncomplete
      ? { ...conversation, incomplete: true }
      : conversation,
    otherVersions,
    toolTexts: read.filter((each) => each.is === "for a tool").length,
  };
};

/** The export's file of group chats (src/group-chats.ts). */
export const isGroupChatsFile = (name: string): boolean =>
  /(?:^|\/)group_chats\.json$/u.test(name);

/** The export's file names that hold conversations, in the order they are read. */
export const isConversationsFile = (name: string): boolean =>
  /(?:^|\/)conversations(?:-\d+)?\.json$/u.test(name);

/**
 * Reads the parsed JSON of one conversations file. A file that is not an array fails; an entry
 * that is not a conversation is counted as skipped, and so is a conversation of which a part could
 * not be read, which is handed on as `incomplete`. A conversation with no message a person saw is
 * still kept: its title is searchable.
 */
export const parseConversations = (json: unknown): Parsed | null => {
  if (!Array.isArray(json)) {
    return null;
  }
  const told = json.map(conversationOf).filter((each) => each !== null);
  const conversations = told.map(({ conversation }) => conversation);
  const sum = (of: (each: Told) => number) =>
    told.reduce((total, each) => total + of(each), 0);
  return {
    conversations,
    otherVersions: sum((each) => each.otherVersions),
    skipped:
      json.length -
      conversations.filter(({ incomplete }) => incomplete !== true).length,
    toolTexts: sum((each) => each.toolTexts),
  };
};
