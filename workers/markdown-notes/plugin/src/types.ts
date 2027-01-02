// What the sync core works with: the device's files, the vault on the engine, and the state the
// core keeps between runs. The engine's shapes come from the worker's own contracts, as types only,
// so the plugin carries no Effect and the two cannot drift apart.
import type { FunctionSpec } from "iii-effect/contract";

import type {
  fetch,
  hello,
  pull,
  push,
  status,
} from "../../src/contract/sync.ts";
import type { conflicts, resolve } from "../../src/contract/writes.ts";

type In<F> = F extends FunctionSpec<infer I, unknown, unknown> ? I : never;
type Out<F> = F extends FunctionSpec<unknown, infer O, unknown> ? O : never;

/** The vault on the engine, as `markdown-notes::sync::*` and `markdown-notes::conflicts::list` offer it. */
export interface Remote {
  readonly hello: (input: In<typeof hello>) => Promise<Out<typeof hello>>;
  readonly changes: (input: In<typeof pull>) => Promise<Out<typeof pull>>;
  readonly read: (input: In<typeof fetch>) => Promise<Out<typeof fetch>>;
  readonly push: (input: In<typeof push>) => Promise<Out<typeof push>>;
  readonly status: (input: In<typeof status>) => Promise<Out<typeof status>>;
  readonly conflicts: () => Promise<Out<typeof conflicts>>;
}

/** A change that waits for a person to choose, and what they chose. */
export type Waiting = Out<typeof conflicts>["conflicts"][number];
export type Choices = In<typeof resolve>;
export type Resolve = (input: Choices) => Promise<Out<typeof resolve>>;

export type Landing = Out<typeof push>;

/** The device's vault: its files by path (hidden ones never listed), read, written, put aside. */
export interface LocalVault {
  /** Every file that syncs: no hidden file or folder, nothing in Obsidian's trash. */
  readonly list: () => readonly string[];
  /** The file's bytes, or undefined when there is no such file. */
  readonly read: (path: string) => Promise<Uint8Array | undefined>;
  /**
   * Writes `bytes` at `path` only if its current bytes still hash to `expected` (undefined: there
   * must be no file), so an edit made while a download ran is never overwritten. False when the
   * file moved on.
   */
  readonly write: (
    path: string,
    bytes: Uint8Array,
    expected: string | undefined
  ) => Promise<boolean>;
  /**
   * Moves the file to Obsidian's trash instead of deleting it, only if its bytes still hash to
   * `expected`. False when it changed meanwhile (or is already gone).
   */
  readonly trash: (path: string, expected: string) => Promise<boolean>;
}

/** What the device knows of a file: the blob it last agreed with the vault on, and at which revision. */
export interface Baseline {
  readonly blob: string;
  readonly at: string;
}

/** A push sent whose answer is not known yet. */
export interface Pending {
  readonly operation: string;
  readonly base: string | null;
  /** Each pushed path and the blob it sent, null for a delete. */
  readonly sent: Readonly<Record<string, string | null>>;
}

/** A path whose push conflicted: what was sent, as which commit, waiting as which conflict. */
export interface Frozen {
  readonly conflict: string;
  /** The blob the device sent, null for a delete. */
  readonly blob: string | null;
  /** The operation's own commit, which the resolution keeps as a parent. */
  readonly commit: string;
}

/** A write or trash a pull is about to make: what the file becomes (null: no file), at which revision. */
export interface Applying {
  readonly target: string | null;
  readonly at: string;
}

/**
 * Everything the device keeps between runs. Every record is keyed by a file's identity (`same`: the
 * path as the vault compares it, NFC and lowercase), never by a spelling: the spelling here is read
 * from the device's files each time, so a rename only in case changes nothing kept.
 */
export interface SyncState {
  /** The vault's revision the device last pulled to; null before its first sync. */
  readonly head: string | null;
  readonly files: Readonly<Record<string, Baseline>>;
  /** A push sent whose answer is not known yet; its paths are as they were sent. */
  readonly pending: Pending | null;
  /** Files whose push conflicted: kept as they are here until a person resolves the conflict. */
  readonly frozen: Readonly<Record<string, Frozen>>;
  /**
   * Files to compare with the vault's own tree on the next pull, whatever its changes say: every
   * file a pull touches until the pull is saved, those passed over for an edit here, and those just
   * pushed (a merge may have changed them, or not changed the vault at all). Holds no blob of the
   * vault's, so nothing in it can go stale.
   */
  readonly recheck: readonly string[];
  /**
   * Files the vault refused for good (too large for it, or a path it does not take), with the blob
   * that was refused, null for a delete: they stay here, named in every report, until they change.
   */
  readonly refused: Readonly<Record<string, string | null>>;
  /**
   * Writes and trashes a pull was making, recorded before each is made: one left from a run cut
   * short is settled by what the file is now, so it is never taken for an edit or a delete here.
   */
  readonly applying: Readonly<Record<string, Applying>>;
}

export const emptyState: SyncState = {
  applying: {},
  files: {},
  frozen: {},
  head: null,
  pending: null,
  recheck: [],
  refused: {},
};

/** Where the state lives between runs (the plugin's data.json). */
export interface StateStore {
  readonly load: () => Promise<SyncState>;
  readonly save: (state: SyncState) => Promise<void>;
}

export interface Device {
  readonly id: string;
  readonly name: string;
}

export interface SyncOptions {
  readonly device: Device;
  readonly remote: Remote;
  readonly vault: LocalVault;
  readonly store: StateStore;
  /** Files above this many bytes stay on the device; never more than one push can carry. */
  readonly maxFileBytes: number;
  /** A fresh operation id; random in the plugin. */
  readonly operation: () => string;
  /**
   * Whether files the vault refused go once more though they are as they were: a refusal can pass,
   * as when an ignore rule is taken away. Once per start, since each costs a push.
   */
  readonly again?: boolean;
}

/** What the pull and the push share within one sync: its options, and the state as it stands. */
export interface Core extends SyncOptions {
  readonly state: () => SyncState;
  /** Makes `next` the state, and keeps it before going on. */
  readonly save: (next: SyncState) => Promise<void>;
}
