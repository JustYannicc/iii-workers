// Bound the JSON that travels, including escaped text, timestamps and conversation details.
import type { Types } from "effect";

import type { ConversationInfo, read } from "./contracts.ts";
import type { Message } from "./history.ts";
import { iso } from "./shapes.ts";

type Page = typeof read.output.Type;

const PAGE_BYTES = 80_000;
const bytes = (value: Page | Page["messages"][number] | string) =>
  Buffer.byteLength(JSON.stringify(value));

/** Longest prefix whose JSON fits, ending on a whole Unicode character. */
const fitting = (text: string, room: number) => {
  let low = 0;
  let high = Math.min(room, text.length) + 1;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (bytes(text.slice(0, middle)) <= room) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return low > 0 && (text.codePointAt(low - 1) ?? 0) > 0xff_ff ? low - 1 : low;
};

/** Prefer whole messages. Split only a message that cannot fit on a page of its own. */
export const readPage = (
  conversation: ConversationInfo,
  rows: Iterable<Message>,
  offset: number,
  textOffset: number
): Page | undefined => {
  const messages: Page["messages"][number][] = [];
  // Reserve both continuation fields at their largest before counting each row.
  let room =
    PAGE_BYTES -
    bytes({
      conversation,
      messages,
      nextOffset: Number.MAX_SAFE_INTEGER,
      nextTextOffset: Number.MAX_SAFE_INTEGER,
      offset,
    });
  if (room < 0) {
    return;
  }
  let nextTextOffset: number | undefined;
  for (const row of rows) {
    const head = {
      createdAt: row.createdAt === null ? null : iso(row.createdAt),
      id: row.id,
      role: row.role,
    };
    const text = row.text.slice(textOffset);
    // Count the comma too. The empty string's two quotes are counted with the text.
    const available = room - bytes({ ...head, text: "" }) + 2 - 1;
    const size =
      text.length > available ? Number.POSITIVE_INFINITY : bytes(text);
    if (size > available) {
      if (messages.length > 0) {
        break;
      }
      const length = fitting(text, available);
      if (length === 0) {
        return;
      }
      messages.push({ ...head, text: text.slice(0, length) });
      nextTextOffset = textOffset + length;
      break;
    }
    messages.push({ ...head, text });
    room = available - size;
    if (textOffset > 0) {
      break;
    }
  }
  const end = offset + messages.length;
  const page: Types.Mutable<Page> = {
    conversation,
    messages,
    nextOffset: end < conversation.messages ? end : null,
    offset,
  };
  if (nextTextOffset !== undefined) {
    page.nextTextOffset = nextTextOffset;
  }
  return page;
};
