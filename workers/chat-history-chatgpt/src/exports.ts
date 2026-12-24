// Reading one export a person put in the storage bucket, once it is downloaded to a temporary
// file: the zip as ChatGPT sends it, or one conversations file from it.
import { constants } from "node:buffer";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { Option, Schema } from "effect";

import { GroupChats, parseGroupChats } from "./group-chats.ts";
import {
  isConversationsFile,
  isGroupChatsFile,
  parseConversations,
} from "./parse.ts";
import type { Parsed } from "./parse.ts";
import { openZip, ZipUnreadableError } from "./zip.ts";

const decodeGroupChats = Schema.decodeUnknownOption(GroupChats);

/** What all of an export's conversations files may inflate to, together: 8 GiB. */
export const MAX_EXPORT_BYTES = 8 * 1024 ** 3;

/** Why an export could not be read, in words that hold none of its content. */
export class UnreadableError extends Error {
  override readonly name = "UnreadableError";
}

/**
 * Whether an export is only a part of one: a file taken out of the zip. Even a whole
 * `conversations.json` is, since the group chats are in a file of their own.
 */
export const isPart = (name: string): boolean => /\.json$/iu.test(name);

/**
 * How many of an export's entries are the person's pictures and files, which no conversation holds:
 * all but the conversations, ChatGPT's own page (`chat.html`, `index.html` since) and its own data
 * files (`message_feedback.json`).
 */
const filesIn = (names: readonly string[]): number =>
  names.filter(
    (name) =>
      !name.endsWith("/") &&
      !isConversationsFile(name) &&
      !/^(?:(?:chat|index)\.html|[a-z]+(?:_[a-z]+)*\.json)$/u.test(name)
  ).length;

/** What one conversations file of an export holds. */
export interface Part extends Parsed {
  /** The export's pictures and other files, counted with its first part. */
  readonly files: number;
}

const parse = (bytes: Buffer, where: string): Parsed => {
  if (bytes.length > constants.MAX_STRING_LENGTH) {
    throw new UnreadableError(`${where} is too large to read in one piece`);
  }
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString());
  } catch {
    throw new UnreadableError(`${where} is not JSON`);
  }
  const parsed = isGroupChatsFile(where)
    ? Option.getOrNull(Option.map(decodeGroupChats(json), parseGroupChats))
    : parseConversations(json);
  if (parsed === null) {
    throw new UnreadableError(`${where} does not hold a list of conversations`);
  }
  return parsed;
};

/**
 * Reads an export downloaded to `file`, one conversations file at a time: a split export's
 * parts are parsed and handed on one after another, so at most one file's text is in memory.
 * `name` is its key in the bucket, which says what it is. Fails with `UnreadableError`.
 *
 * @yields {Part} The conversations of one conversations file, and how many of its entries were not.
 */
export const readExport = async function* readExport(
  file: string,
  name: string
): AsyncGenerator<Part> {
  if (/\.json$/iu.test(name)) {
    const where = path.posix.basename(name);
    // The size first: a file past what one piece of text can be is refused, never loaded.
    const { size } = await stat(file);
    if (size > constants.MAX_STRING_LENGTH) {
      throw new UnreadableError(`${where} is too large to read in one piece`);
    }
    yield { ...parse(await readFile(file), where), files: 0 };
    return;
  }
  if (!/\.zip$/iu.test(name)) {
    throw new UnreadableError("it is neither a .zip nor a .json file");
  }
  const zip = await openZip(file).catch((error: unknown) => {
    throw new UnreadableError(
      error instanceof ZipUnreadableError
        ? error.message
        : "the zip cannot be read"
    );
  });
  try {
    const names = zip.names.filter(isConversationsFile).toSorted();
    if (names.length === 0) {
      throw new UnreadableError("the zip has no conversations.json");
    }
    let total = 0;
    let files = filesIn(zip.names);
    // The group chats last: a file ChatGPT made otherwise must not keep the conversations out.
    const groups = zip.names.filter(isGroupChatsFile);
    for (const entry of [...names, ...groups]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another is the point: one file's text in memory at a time.
      const bytes = await zip.read(entry, constants.MAX_STRING_LENGTH);
      total += bytes.length;
      if (total > MAX_EXPORT_BYTES) {
        throw new UnreadableError(
          "its conversations inflate past what an export holds"
        );
      }
      yield { ...parse(bytes, path.posix.basename(entry)), files };
      files = 0;
    }
  } catch (error) {
    if (error instanceof ZipUnreadableError) {
      throw new UnreadableError(error.message);
    }
    throw error;
  } finally {
    await zip.close();
  }
};
