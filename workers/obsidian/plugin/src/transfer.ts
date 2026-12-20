// Moving files and answers between the device and the vault: whole files in parts, every page of a
// pull against one revision, the vault's whole tree when a path must be checked against it, edits
// as they go over the wire, and a push's answer settled into the device's state.
import * as Schema from "effect/Schema";

import { asText, fromBase64, toBase64, utf8 } from "./bytes.ts";
import { same } from "./spelling.ts";
import { withKey } from "./steps.ts";
import type { Landing, Pending, Remote, SyncState } from "./types.ts";

export const PART = 4_194_304;
/** One push carries at most this many files, and this many bytes as sent (JSON, base64 or text). */
const PUSH_FILES = 100;
export const PUSH_WIRE_BYTES = 12_582_912;
/** The largest file a push carries: base64, the worst a file is sent as, keeps it inside a push. */
export const MAX_PUSH_FILE = Math.floor((PUSH_WIRE_BYTES / 4) * 3);

/** A file as the vault has it at a revision: its own spelling, and its blob (null: deleted). */
export interface Change {
  readonly path: string;
  readonly blob: string | null;
}

/**
 * Every file that changed since `since`, read page by page against the revision the first page
 * named, so changes landing meanwhile wait for the next pull instead of shifting the pages.
 */
export const allPages = async (
  remote: Remote,
  device: string,
  since: string | null,
  cursor = 0,
  to?: string,
  found: Change[] = []
): Promise<{
  readonly head: string | null;
  readonly changes: readonly Change[];
}> => {
  const input = cursor === 0 ? { device, since } : { cursor, device, since };
  const page = await remote.changes(
    to === undefined ? input : { ...input, to }
  );
  found.push(...page.changes);
  if (page.head === null || page.next === null) {
    return { changes: found, head: page.head };
  }
  return await allPages(remote, device, since, page.next, page.head, found);
};

/** The vault's whole tree at `revision`, by `same` spelling: each file's own spelling and blob. */
export const treeAt = async (
  remote: Remote,
  device: string,
  revision: string
) => {
  const { changes } = await allPages(remote, device, null, 0, revision);
  return new Map(
    changes
      .filter((change) => change.blob !== null)
      .map((change) => [same(change.path), change] as const)
  );
};

const parts = async (
  remote: Remote,
  path: string,
  revision: string,
  into: Uint8Array,
  offset: number | null
): Promise<Uint8Array> => {
  if (offset === null) {
    return into;
  }
  const part = await remote.read({ length: PART, offset, path, revision });
  into.set(fromBase64(part.data), offset);
  return await parts(remote, path, revision, into, part.next);
};

/** A file's whole bytes at a revision, in parts, by the vault's own spelling of its path. */
export const download = async (
  remote: Remote,
  path: string,
  revision: string
) => {
  const first = await remote.read({ length: PART, path, revision });
  if (first.encoding === "utf-8") {
    return utf8(first.data);
  }
  const bytes = new Uint8Array(first.size);
  bytes.set(fromBase64(first.data), 0);
  return await parts(remote, path, revision, bytes, first.next);
};

export interface WireEdit {
  readonly path: string;
  readonly content: string | null;
  readonly encoding?: "base64";
  /** Bytes it takes in the push's JSON. */
  readonly size: number;
}

/** What a file at most takes in a push, from its size: base64 and quotes; a delete is `null`. */
export const worstWire = (bytes: number | null) =>
  bytes === null ? 4 : Math.ceil(bytes / 3) * 4 + 2;

/** An edit as it goes over the wire: text when that is smaller once JSON escapes it, else base64. */
export const toWire = (path: string, bytes: Uint8Array | null): WireEdit => {
  if (bytes === null) {
    return { content: null, path, size: 4 };
  }
  const base64 = toBase64(bytes);
  const text = asText(bytes);
  const textSize =
    text === null
      ? Number.POSITIVE_INFINITY
      : utf8(JSON.stringify(text)).length;
  return textSize <= base64.length + 2 && text !== null
    ? { content: text, path, size: textSize }
    : { content: base64, encoding: "base64", path, size: base64.length + 2 };
};

/** Splits items into pushes no larger than one call can carry, by the bytes each takes. */
export const chunks = <T extends { readonly size: number }>(
  items: readonly T[]
) => {
  const out: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const item of items) {
    if (
      current.length > 0 &&
      (current.length >= PUSH_FILES || size + item.size > PUSH_WIRE_BYTES)
    ) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(item);
    size += item.size;
  }
  if (current.length > 0) {
    out.push(current);
  }
  return out;
};

// The vault's answers to a push that no retry changes: a file too large for it, a path it does not
// take, a revision it does not have, an operation id it knows with other edits. The vault's folder
// being unset or away is not among them: that passes, and the same push is sent again. A typed
// failure reaches the device as JSON in the message the call rejects with.
const Refusal = Schema.Struct({
  message: Schema.fromJsonString(
    Schema.Struct({
      failure: Schema.Struct({
        _tag: Schema.Literals([
          "BadPath",
          "FileTooLarge",
          "OperationReused",
          "RevisionNotFound",
        ]),
      }),
      "iii-effect": Schema.Literal(1),
    })
  ),
});

/**
 * Reads what a call rejected with, where it is caught: the vault's refusal that no retry changes,
 * or none for anything else (a lost connection, a timeout, the vault's folder away).
 */
export const decodeRefusal = Schema.decodeUnknownOption(Refusal);

/** The refusal's tag, or null when what was caught is not a refusal for good. */
export const refusalTag = (found: ReturnType<typeof decodeRefusal>) =>
  found._tag === "Some" ? found.value.message.failure._tag : null;

/** `list` with each of `paths` in it once. */
export const including = (list: readonly string[], ...paths: string[]) => [
  ...new Set([...list, ...paths]),
];

/**
 * Settles a push's answer into the state. What landed is agreed on at the operation's own commit,
 * which holds exactly what the device sent, and is checked against the vault's tree on the next
 * pull: a merge may have changed it further, or the vault may not have changed at all. What
 * conflicted waits, remembering what was sent and as which commit.
 */
export const settle = (
  state: SyncState,
  pending: Pending,
  landing: Landing
): SyncState => {
  if (landing.conflict !== null) {
    // Only the paths both sides changed wait; the rest of the push stays changed here and goes
    // again on the next run. The vault names paths as it spells them, which may differ in case.
    let { frozen } = state;
    for (const conflicted of landing.conflict.paths) {
      const sent = Object.entries(pending.sent).find(
        ([path]) => same(path) === same(conflicted)
      );
      if (sent !== undefined) {
        frozen = withKey(frozen, sent[0], {
          blob: sent[1],
          commit: landing.commit,
          conflict: landing.conflict.conflict,
        });
      }
    }
    return { ...state, frozen, pending: null };
  }
  let { files, recheck } = state;
  for (const [path, blob] of Object.entries(pending.sent)) {
    files = withKey(
      files,
      path,
      blob === null ? undefined : { at: landing.commit, blob }
    );
    recheck = including(recheck, path);
  }
  return { ...state, files, pending: null, recheck };
};
