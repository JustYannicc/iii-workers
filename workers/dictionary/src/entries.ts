// What the dictionary does to its list, as pure functions: add or merge, approve, remove. A word
// is one entry per status: an active entry and a suggestion for the same word sit side by side
// until the person approves (merging them) or removes the suggestion. Words compare as their
// phrase with one space between words, in any case. Every change raises the version by one.
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import type * as Types from "effect/Types";

import { EntrySchema } from "./contracts.ts";
import type { Entry, Say, Status } from "./contracts.ts";
import { fold, normalized } from "./replace.ts";

/** An entry as it is kept: the uses are kept apart, so a use does not change the version. */
export const StoredEntrySchema = EntrySchema.mapFields(
  Struct.omit(["last_used_at", "uses"])
);
export type StoredEntry = typeof StoredEntrySchema.Type;

export const RecordSchema = Schema.Struct({
  entries: Schema.Array(StoredEntrySchema),
  version: Schema.Int,
});
export type DictionaryRecord = typeof RecordSchema.Type;

export const EMPTY: DictionaryRecord = { entries: [], version: 0 };

/** How two spellings of one word compare: as the replacement rule folds them. */
export const keyOf = (word: string) => fold(normalized(word));

/** What is added: a word and what the caller knows about it. */
export interface Incoming {
  readonly word: string;
  readonly replaces?: readonly string[];
  readonly say?: Say;
  readonly languages?: readonly string[];
  readonly status: Status;
  readonly source: string;
}

/** A list with the new entries added, each once by `key`, keeping the first spelling. */
const union = (
  kept: readonly string[],
  more: readonly string[],
  key: (value: string) => string
) => {
  const seen = new Set(kept.map(key));
  const out = [...kept];
  for (const value of more) {
    const clean = normalized(value);
    if (clean !== "" && !seen.has(key(clean))) {
      seen.add(key(clean));
      out.push(clean);
    }
  }
  return out;
};

const lower = (value: string) => value.toLowerCase();

/**
 * Languages joined: an entry without languages is for every language, and stays so; a caller
 * that names none leaves them as they are; an empty list means every language.
 */
const joinLanguages = (
  kept: readonly string[] | undefined,
  more: readonly string[] | undefined
): readonly string[] | null => {
  if (kept === undefined || kept.length === 0) {
    return null;
  }
  if (more === undefined) {
    return kept;
  }
  return more.length === 0 ? null : union(kept, more, lower);
};

/** Two entries' fields together: lists joined, `say` field by field with `over` winning. */
/**
 * A suggestion's languages as its callers named them: none named leaves them as they are, an
 * empty list asks for every language, and lists join. Kept as named, so approving it can tell
 * "names none" from "every language".
 */
const suggestedLanguages = (
  kept: readonly string[] | undefined,
  more: readonly string[] | undefined
): readonly string[] | undefined => {
  if (more === undefined) {
    return kept;
  }
  if (kept === undefined) {
    return union([], more, lower);
  }
  return kept.length === 0 || more.length === 0 ? [] : union(kept, more, lower);
};

/** A `say` that says something: one with no fields is none. */
const sayOf = (say: Say | undefined) =>
  say === undefined || Object.keys(say).length === 0 ? undefined : say;

const joined = (
  base: StoredEntry,
  over: Incoming | StoredEntry
): StoredEntry => {
  const entry: Types.Mutable<StoredEntry> = {
    ...base,
    replaces: union(base.replaces, over.replaces ?? [], keyOf),
  };
  const languages =
    base.status === "suggested"
      ? (suggestedLanguages(base.languages, over.languages) ?? null)
      : joinLanguages(base.languages, over.languages);
  if (languages === null) {
    delete entry.languages;
  } else {
    entry.languages = languages;
  }
  const say = sayOf(over.say);
  if (say !== undefined) {
    entry.say = { ...base.say, ...say };
  }
  return entry;
};

/** An entry as it is kept: an active entry for every language holds no list of languages. */
const asStored = (entry: StoredEntry): StoredEntry => {
  if (entry.status !== "active" || (entry.languages?.length ?? 1) > 0) {
    return entry;
  }
  const { languages: _every, ...rest } = entry;
  return rest;
};

const changed = (a: StoredEntry, b: StoredEntry) =>
  JSON.stringify(a) !== JSON.stringify(b);

/** A list after a change, and the entry it changed. */
export interface Changed {
  readonly record: DictionaryRecord;
  readonly entry: StoredEntry;
}

/** A list being changed, its entries found by word and status without a scan. */
interface Working {
  readonly entries: StoredEntry[];
  readonly at: Map<string, number>;
}

const slot = (key: string, status: Status) => `${status}:${key}`;

const working = (record: DictionaryRecord): Working => ({
  at: new Map(
    record.entries.map((entry, index) => [
      slot(keyOf(entry.word), entry.status),
      index,
    ])
  ),
  entries: [...record.entries],
});

/** An incoming suggestion as it would be kept, for judging what approving it would do. */
const asSuggestion = (incoming: Incoming): StoredEntry => {
  const entry: Types.Mutable<StoredEntry> = {
    added_at: "",
    replaces: union([], incoming.replaces ?? [], keyOf),
    source: incoming.source,
    status: "suggested",
    word: normalized(incoming.word),
  };
  const say = sayOf(incoming.say);
  if (say !== undefined) {
    entry.say = say;
  }
  if (incoming.languages !== undefined) {
    entry.languages = union([], incoming.languages, lower);
  }
  return entry;
};

/** Merges one incoming entry into the working list; the entry it touched, and whether it changed. */
const mergeInto = (list: Working, incoming: Incoming, now: string) => {
  const key = keyOf(incoming.word);
  if (incoming.status === "suggested") {
    // A suggestion that approving would add nothing from is no suggestion: judged by the very
    // rule approving follows, where what the person has wins in `say`.
    const active = list.entries[list.at.get(slot(key, "active")) ?? -1];
    if (
      active !== undefined &&
      !changed(asStored(approvedInto(active, asSuggestion(incoming))), active)
    ) {
      return { changed: false, entry: active };
    }
  }
  const at = list.at.get(slot(key, incoming.status));
  const existing = at === undefined ? undefined : list.entries[at];
  if (at === undefined || existing === undefined) {
    const fresh: Types.Mutable<StoredEntry> = {
      added_at: now,
      replaces: union([], incoming.replaces ?? [], keyOf),
      source: incoming.source,
      status: incoming.status,
      word: normalized(incoming.word),
    };
    if (incoming.say !== undefined) {
      const say = sayOf(incoming.say);
      if (say !== undefined) {
        fresh.say = say;
      }
    }
    // A suggestion keeps languages as named, an empty list too; an active entry for every
    // language holds none.
    if (incoming.languages !== undefined) {
      fresh.languages = union([], incoming.languages, lower);
    }
    const kept = asStored(fresh);
    list.at.set(slot(key, incoming.status), list.entries.length);
    list.entries.push(kept);
    return { changed: true, entry: kept };
  }
  const joinedEntry = joined(existing, incoming);
  // The person's own add spells their word as they now write it; a suggestion never respells it.
  const entry =
    incoming.status === "active"
      ? { ...joinedEntry, word: normalized(incoming.word) }
      : joinedEntry;
  if (!changed(entry, existing)) {
    return { changed: false, entry };
  }
  list.entries[at] = entry;
  return { changed: true, entry };
};

/** The record with `incoming` added or merged into the entry of its word and status. */
export const merge = (
  record: DictionaryRecord,
  incoming: Incoming,
  now: string
): Changed => {
  const list = working(record);
  const merged = mergeInto(list, incoming, now);
  return merged.changed
    ? {
        entry: merged.entry,
        record: { entries: list.entries, version: record.version + 1 },
      }
    : { entry: merged.entry, record };
};

/** What a batch of merges did: the list, and the words it added or changed. */
export interface MergedAll {
  readonly record: DictionaryRecord;
  readonly added: readonly string[];
  readonly merged: readonly string[];
}

/** The record with every incoming entry merged, as one change. */
export const mergeAll = (
  record: DictionaryRecord,
  incoming: readonly Incoming[],
  now: string
): MergedAll => {
  const list = working(record);
  // Each word once, by its key, in the spelling it ends with; added if the import created it.
  const seen = new Map<string, { word: string; added: boolean }>();
  for (const one of incoming) {
    const key = keyOf(one.word);
    if (key !== "") {
      const before = list.entries.length;
      const result = mergeInto(list, one, now);
      if (result.changed) {
        seen.set(key, {
          added: seen.get(key)?.added ?? list.entries.length > before,
          word: result.entry.word,
        });
      }
    }
  }
  const added: string[] = [];
  const merged: string[] = [];
  for (const [key, one] of seen) {
    // In the spelling the person's entry now has, where the word has one.
    const active = list.entries[list.at.get(slot(key, "active")) ?? -1];
    (one.added ? added : merged).push(active?.word ?? one.word);
  }
  return added.length + merged.length === 0
    ? { added, merged, record }
    : {
        added,
        merged,
        record: { entries: list.entries, version: record.version + 1 },
      };
};

/** A suggestion joined into the active entry: lists joined, and what the person had wins in `say`. */
const approvedInto = (
  active: StoredEntry,
  suggested: StoredEntry
): StoredEntry => {
  // A suggestion that names no languages leaves the word's; one for every language widens it.
  const entry = joined(active, suggested);
  return active.say === undefined
    ? entry
    : { ...entry, say: { ...entry.say, ...active.say } };
};

/** The record with the word's suggestion made active, or undefined when it has none. */
export const approveIn = (
  record: DictionaryRecord,
  word: string
): Changed | undefined => {
  const key = keyOf(word);
  const suggested = record.entries.find(
    (entry) => keyOf(entry.word) === key && entry.status === "suggested"
  );
  if (suggested === undefined) {
    return undefined;
  }
  const active = record.entries.find(
    (entry) => keyOf(entry.word) === key && entry.status === "active"
  );
  const entry = asStored(
    active === undefined
      ? { ...suggested, status: "active" as const }
      : approvedInto(active, suggested)
  );
  const others = record.entries.filter(
    (candidate) => candidate !== suggested && candidate !== active
  );
  return {
    entry,
    record: { entries: [...others, entry], version: record.version + 1 },
  };
};

/** What a removal leaves, the words it took or changed, and their entries as they were before. */
interface Removal {
  readonly entries: readonly StoredEntry[];
  readonly record: DictionaryRecord;
  readonly words: readonly string[];
}

/** The record without the word's entries (only those of `status`, when given), and the words gone. */
export const removeWord = (
  record: DictionaryRecord,
  word: string,
  status: Status | undefined
): Removal => {
  const key = keyOf(word);
  const gone = (entry: StoredEntry) =>
    keyOf(entry.word) === key &&
    (status === undefined || entry.status === status);
  const entries = record.entries.filter(gone);
  const words = [...new Set(entries.map((entry) => entry.word))];
  return words.length === 0
    ? { entries, record, words }
    : {
        entries,
        record: {
          entries: record.entries.filter((entry) => !gone(entry)),
          version: record.version + 1,
        },
        words,
      };
};

/** The record with a replacement phrase taken out of every entry, and the words it changed. */
export const removeReplace = (
  record: DictionaryRecord,
  phrase: string,
  status: Status | undefined
): Removal => {
  const key = keyOf(phrase);
  const words: string[] = [];
  const before: StoredEntry[] = [];
  const entries = record.entries.map((entry) => {
    if (status !== undefined && entry.status !== status) {
      return entry;
    }
    const replaces = entry.replaces.filter((from) => keyOf(from) !== key);
    if (replaces.length === entry.replaces.length) {
      return entry;
    }
    words.push(entry.word);
    before.push(entry);
    return { ...entry, replaces };
  });
  return words.length === 0
    ? { entries: before, record, words }
    : {
        entries: before,
        record: { entries, version: record.version + 1 },
        words,
      };
};

/** Whether an entry is for a language: one without languages is for all; en-US is en. */
export const forLanguage = (
  entry: StoredEntry,
  language: string | undefined
) => {
  if (
    language === undefined ||
    entry.languages === undefined ||
    entry.languages.length === 0
  ) {
    return true;
  }
  const base = lower(language.split(/[-_]/u)[0] ?? language);
  return entry.languages.some((given) => {
    const code = lower(given);
    return (
      code === lower(language) ||
      code === base ||
      code.split(/[-_]/u)[0] === base
    );
  });
};

/** How often each word was used, by `keyOf` its word. */
export const UsesSchema = Schema.Record(
  Schema.String,
  Schema.Struct({ last_used_at: Schema.String, uses: Schema.Int })
);
export type Uses = typeof UsesSchema.Type;

/** Where a word's use count is kept: a prefix, so no word is a name every object already has. */
export const usesKey = (word: string) => `w:${keyOf(word)}`;

/** An entry as callers see it, with its uses; a suggestion is never applied, so never used. */
export const withUses = (entry: StoredEntry, uses: Uses): Entry => {
  const key = usesKey(entry.word);
  const counted =
    entry.status === "active" && Object.hasOwn(uses, key)
      ? uses[key]
      : undefined;
  return counted === undefined
    ? { ...entry, uses: 0 }
    : { ...entry, last_used_at: counted.last_used_at, uses: counted.uses };
};
