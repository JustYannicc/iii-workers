// ChatGPT's group chats: `group_chats.json` beside the conversations of an export, `{ chats: [{ id,
// name, created_at, messages: [{ role, text, created_at }] }] }`, as public readers of exports have
// it. There is no tree and no other version. A message with the role `user` is any person's of the
// group.
import type { Incoming } from "chat-history/contracts";
import { Option, Predicate, Schema } from "effect";

import type { Parsed } from "./parse.ts";

type Message = Incoming["messages"][number];

/** ISO 8601, or Unix seconds as the conversations have them. */
const When = Schema.optionalKey(
  Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))
);
const GroupMessage = Schema.Struct({
  attachments: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))),
  created_at: When,
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  role: Schema.Literals(["assistant", "system", "tool", "user"]),
  text: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const GroupChat = Schema.Struct({
  created_at: When,
  id: Schema.NonEmptyString,
  messages: Schema.Array(Schema.Unknown),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const decodeMessage = Schema.decodeUnknownOption(GroupMessage);
const decodeChat = Schema.decodeUnknownOption(GroupChat);

/** What the file holds; anything else is not a list of group chats. */
export const GroupChats = Schema.Struct({
  chats: Schema.Array(Schema.Unknown),
});

const millisOf = (when: typeof When.Type | undefined): number | null => {
  const at = Predicate.isNumber(when) ? when * 1000 : Date.parse(when ?? "");
  return Number.isNaN(at) || at < 0 ? null : Math.round(at);
};

/** A message, null for one without words, undefined for one this reader does not know. */
const messageOf = (
  raw: Option.Option<typeof GroupMessage.Type>,
  index: number
): Message | null | undefined => {
  if (Option.isNone(raw)) {
    return undefined;
  }
  const { attachments, created_at, id, role, text } = raw.value;
  if (role === "system" || role === "tool") {
    return null;
  }
  const said = text?.trim() ?? "";
  if (said !== "") {
    return {
      createdAt: millisOf(created_at),
      id: id ?? String(index),
      role,
      text: said,
    };
  }
  // No words, and nothing that says why.
  return Predicate.isString(text) || (attachments ?? []).length > 0
    ? null
    : undefined;
};

const chatOf = ({ created_at, id, messages, name }: typeof GroupChat.Type) => {
  const read = messages.map((raw, index) =>
    messageOf(decodeMessage(raw), index)
  );
  const said = read.filter((each) => each !== null && each !== undefined);
  const times = said.flatMap(({ createdAt }) =>
    createdAt === null ? [] : [createdAt]
  );
  const createdAt = millisOf(created_at) ?? times.at(0) ?? 0;
  let updatedAt = createdAt;
  for (const at of times) {
    updatedAt = Math.max(updatedAt, at);
  }
  const title = name?.trim() ?? "";
  const chat: Incoming = {
    archived: false,
    createdAt,
    id,
    messages: said,
    title: title === "" ? "Group chat" : title,
    updatedAt,
    url: null,
  };
  return read.includes(undefined) ? { ...chat, incomplete: true } : chat;
};

/** The chats of the file, as the index takes them. */
export const parseGroupChats = ({ chats }: typeof GroupChats.Type): Parsed => {
  const conversations = chats.flatMap((raw): readonly Incoming[] =>
    Option.match(decodeChat(raw), {
      onNone: () => [],
      onSome: (chat) => [chatOf(chat)],
    })
  );
  return {
    conversations,
    otherVersions: 0,
    skipped:
      chats.length -
      conversations.filter(({ incomplete }) => incomplete !== true).length,
    toolTexts: 0,
  };
};
