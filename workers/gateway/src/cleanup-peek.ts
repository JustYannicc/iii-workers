// Which model a chat request names, read from its bytes as they arrive. What was read is put back in
// front of the rest, so the request goes on with the same bytes in the same order.
import type { IncomingMessage } from "node:http";

import { Option, Schema } from "effect";

/** The one model name the front door answers itself, through iii's `voice` worker. */
export const CLEANUP_MODEL = "voice-cleanup";

/**
 * How much of a request is held to find its model, before any key is checked. A dictation with its
 * context is far smaller, and a chat that names no model by then goes on to the proxy.
 */
export const PEEK_LIMIT = 1024 * 1024;

/** The name as a person may type it, with an effort as the proxy takes one: `Voice-Cleanup(high)`. */
const isOurs = (name: string | undefined) =>
  name !== undefined &&
  name
    .replace(/\([^()]*\)\s*$/u, "")
    .trim()
    .toLowerCase() === CLEANUP_MODEL;

/** The door's name with every character escaped is shorter; a longer string is not it. */
const MOST_NAME = 128;

const [QUOTE, BACKSLASH, COLON, COMMA] = Buffer.from('"\\:,');
const OPENS = new Set(Buffer.from("{["));
const CLOSES = new Set(Buffer.from("}]"));

const decodeString = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.String)
);

/**
 * Reads the first `model` of a request's outermost object, as the proxy does, wherever it stands
 * and however it is escaped. Answers undefined until it is there.
 */
export const modelReader = () => {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let text = "";
  let last: string | undefined;
  let key: string | undefined;
  let model: string | undefined;

  const inString = (byte: number) => {
    if (escaped || byte !== QUOTE) {
      escaped = !escaped && byte === BACKSLASH;
      if (depth === 1 && text.length <= MOST_NAME) {
        text += String.fromCodePoint(byte);
      }
      return;
    }
    quoted = false;
    if (depth === 1) {
      last = Option.getOrUndefined(decodeString(`"${text}"`));
      if (key === "model") {
        model = text.length > MOST_NAME ? "" : last;
      }
    }
  };
  const outside = (byte: number) => {
    if (byte === QUOTE) {
      quoted = true;
      text = "";
    } else if (OPENS.has(byte)) {
      depth += 1;
    } else if (CLOSES.has(byte)) {
      depth -= 1;
    } else if (depth === 1 && byte === COLON) {
      key = last;
    } else if (depth === 1 && byte === COMMA) {
      key = undefined;
    }
  };

  return (chunk: Buffer) => {
    for (const byte of chunk) {
      if (model !== undefined) {
        break;
      }
      if (quoted) {
        inString(byte);
      } else {
        outside(byte);
      }
    }
    return model;
  };
};

/**
 * Reads `req` until its model is known and calls `known` once, with `req` as if nothing had been
 * read: `true` and the whole body when it names the door's model (no body when it is over the
 * door's limit), else `false`. A request that names no model within the limit is another's. Never
 * calls when the caller hangs up first.
 */
export const peekModel = (
  req: IncomingMessage,
  known: (ours: boolean, body?: Buffer) => void
) => {
  const read = modelReader();
  const held: Buffer[] = [];
  let size = 0;
  let ours: boolean | undefined;

  const readable = () => {
    while (req.readableLength > 0 && ours !== false && size <= PEEK_LIMIT) {
      const chunk: unknown = req.read();
      if (!Buffer.isBuffer(chunk)) {
        break;
      }
      held.push(chunk);
      size += chunk.length;
      const model = read(chunk);
      if (model !== undefined) {
        ours = isOurs(model);
      }
    }
    const whole = req.complete && req.readableLength === 0;
    if (!whole && ours !== false && size <= PEEK_LIMIT) {
      return;
    }
    req.off("readable", readable);
    const body = Buffer.concat(held, size);
    // Before the stream's end is said, bytes can still be put back.
    req.unshift(body);
    if (ours === true) {
      known(true, size <= PEEK_LIMIT ? body : undefined);
    } else {
      known(false);
    }
  };
  req.on("readable", readable);
};
