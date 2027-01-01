// The dictionary's functions. Writes go through the store's compare-and-set and raise
// dictionary::on-change when the version went up; the wide event of each call holds counts,
// versions and who called, never the person's words.
import { createHash } from "node:crypto";

import { Effect } from "effect";
import {
  appCaller,
  callerName,
  EvlogLogger,
  implement,
  raise,
} from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  add,
  approve,
  DictionaryRefused,
  importEntries,
  list,
  lookup,
  onChange,
  remove,
  used,
} from "./contracts.ts";
import type { Change } from "./contracts.ts";
import {
  approveIn,
  forLanguage,
  keyOf,
  merge,
  mergeAll,
  removeReplace,
  removeWord,
  withUses,
} from "./entries.ts";
import type { DictionaryRecord, StoredEntry } from "./entries.ts";
import {
  applyReplacements,
  compile,
  compileWords,
  wordsFound,
} from "./replace.ts";
import type { Compiled } from "./replace.ts";
import {
  countUses,
  forgetUses,
  modifyRecord,
  readRecord,
  readUses,
} from "./store.ts";

/** The name the engine knows this worker by. */
const SELF = manifest.name;

/** The longest text one lookup takes, in UTF-16 code units. */
const LONGEST_TEXT = 100_000;

/**
 * The use counts, or none when they cannot be read: a change already saved and announced is
 * never answered as failed, and the list stays readable, for want of a count.
 */
const usesOrNone = readUses.pipe(
  Effect.catchTag("DictionaryRefused", ({ reason }) =>
    Effect.logWarning(`use counts could not be read (${reason})`).pipe(
      Effect.as(null)
    )
  )
);

/** The prefix iii's command line connects under (`iii-cli:call`). */
const CLI = "iii-cli:";

const refuse = (reason: DictionaryRefused["reason"], message: string) =>
  new DictionaryRefused({ message, reason });

const now = () => new Date().toISOString();

/** Tells observers when the version went up; the change stands whether or not it got out. */
const announce = (before: number, change: Change) =>
  change.version > before
    ? raise(onChange, change).pipe(
        Effect.asVoid,
        Effect.catchTag("CallFailed", ({ code }) =>
          Effect.logWarning(`${onChange.id} was not raised (${code})`)
        )
      )
    : Effect.void;

/** The worker that called; empty when the engine does not know it as one here. */
const askedBy = callerName.pipe(Effect.map((named) => named ?? ""));

/** The person: their page in iii's console, or iii's command line. */
const isPerson = (caller: string) =>
  appCaller(SELF)(caller) || caller.startsWith(CLI);

/** Refuses a caller that is not the person: approving, removing and importing are theirs. */
const thePersonOnly = (what: string) =>
  Effect.gen(function* onlyThePerson() {
    const caller = yield* askedBy;
    const log = yield* EvlogLogger;
    log.set({ dictionary: { person: isPerson(caller) } });
    if (!isPerson(caller)) {
      return yield* refuse(
        "not_yours",
        `${what} is the person's, on the console page or iii's command line`
      );
    }
  });

/** Who an add is from: a device, the person, or another caller. */
const sourceOf = (device: string | undefined) =>
  Effect.gen(function* whoAdds() {
    if (device !== undefined) {
      return { source: `auto-learn:${device}`, status: "suggested" as const };
    }
    const caller = yield* askedBy;
    if (isPerson(caller)) {
      return { source: "him", status: "active" as const };
    }
    return {
      source: `agent:${caller === "" ? "unknown" : caller}`,
      status: "suggested" as const,
    };
  });

export const listLive = implement(list, (input) =>
  Effect.gen(function* listHandler() {
    const log = yield* EvlogLogger;
    const record = yield* readRecord;
    log.set({
      dictionary: { entries: record.entries.length, version: record.version },
    });
    if (input.since_version === record.version) {
      return { entries: [], unchanged: true, version: record.version };
    }
    const uses = yield* usesOrNone;
    const entries = record.entries
      .filter(
        (entry) =>
          (input.status === undefined || entry.status === input.status) &&
          forLanguage(entry, input.language)
      )
      .map((entry) =>
        uses === null && entry.status === "active"
          ? { ...entry, uses: null }
          : withUses(entry, uses ?? {})
      )
      .toSorted((a, b) => a.word.localeCompare(b.word));
    const answer = { entries, unchanged: false, version: record.version };
    return uses === null
      ? { ...answer, uses_unavailable: true as const }
      : answer;
  })
);

/** The active entries for a language: the only ones applied. */
const applied = (record: DictionaryRecord, language: string | undefined) =>
  record.entries.filter(
    (entry) => entry.status === "active" && forLanguage(entry, language)
  );

/**
 * The lists' rules, made ready, by what the list holds and the language: a list changes far less
 * than it is read. Keyed by its content, not its version, which starts again if state is wiped.
 */
const compiled = new Map<string, { rules: Compiled; words: Compiled }>();
const COMPILED_KEPT = 16;

const compiledFor = (
  record: DictionaryRecord,
  language: string | undefined
) => {
  // No language (every entry) and an empty one (only entries for every language) differ.
  const key = `${createHash("sha256").update(JSON.stringify(record.entries)).digest("hex")}\u0000${language === undefined ? "*" : `=${language}`}`;
  const found = compiled.get(key);
  if (found !== undefined) {
    return found;
  }
  const active = applied(record, language);
  const ready = {
    rules: compile(
      active.flatMap((entry) =>
        entry.replaces.map((from) => ({ from, to: entry.word }))
      )
    ),
    words: compileWords(active.map((entry) => entry.word)),
  };
  if (compiled.size >= COMPILED_KEPT) {
    compiled.clear();
  }
  compiled.set(key, ready);
  return ready;
};

export const lookupLive = implement(lookup, (input) =>
  Effect.gen(function* lookupHandler() {
    const log = yield* EvlogLogger;
    if ((input.text === undefined) === (input.words === undefined)) {
      return yield* refuse("bad_input", "give text or words");
    }
    const text = input.text ?? (input.words ?? []).join(" ");
    if (text.length > LONGEST_TEXT) {
      return yield* refuse(
        "bad_input",
        `the text is ${text.length} characters; a lookup takes at most ${LONGEST_TEXT}`
      );
    }
    const record = yield* readRecord;
    const ready = compiledFor(record, input.language);
    const replaced = applyReplacements(text, ready.rules);
    const known = wordsFound(replaced.text, ready.words);
    log.set({
      dictionary: {
        corrections: replaced.corrections.length,
        known: known.length,
        length: text.length,
        version: record.version,
      },
    });
    return { corrections: replaced.corrections, known, text: replaced.text };
  })
);

/** Words active in `after` that were not in `before`: they start with no uses. */
const newlyActive = (before: DictionaryRecord, after: DictionaryRecord) => {
  const was = new Set(
    before.entries
      .filter((entry) => entry.status === "active")
      .map((entry) => keyOf(entry.word))
  );
  return after.entries
    .filter((entry) => entry.status === "active" && !was.has(keyOf(entry.word)))
    .map((entry) => entry.word);
};

/** Clears counts a word could have kept from an earlier life; a failure is said, never the change's. */
const startUnused = (words: readonly string[]) =>
  words.length === 0
    ? Effect.void
    : forgetUses(words).pipe(
        Effect.asVoid,
        Effect.catchTag("DictionaryRefused", ({ reason }) =>
          Effect.logWarning(`a left-over use count was kept (${reason})`)
        )
      );

/** An entry and the list's version, as add and approve answer. */
const answered = (entry: StoredEntry, version: number) =>
  usesOrNone.pipe(
    Effect.map((uses) => ({ entry: withUses(entry, uses ?? {}), version }))
  );

export const addLive = implement(add, (input) =>
  Effect.gen(function* addHandler() {
    const log = yield* EvlogLogger;
    if (keyOf(input.word) === "") {
      return yield* refuse("bad_input", "the word is empty");
    }
    const who = yield* sourceOf(input.device);
    const result = yield* modifyRecord((record) =>
      Effect.sync(() => {
        const merged = merge(record, { ...input, ...who }, now());
        return {
          result: {
            before: record.version,
            fresh: newlyActive(record, merged.record),
            merged,
          },
          value: merged.record,
        };
      })
    );
    const { entry, record } = result.merged;
    yield* startUnused(result.fresh);
    // Who and how, never the word: the person's words stay off the logs.
    log.set({
      dictionary: {
        source: who.source,
        status: who.status,
        version: record.version,
      },
    });
    yield* announce(result.before, {
      added: [entry.word],
      removed: [],
      version: record.version,
    });
    return yield* answered(entry, record.version);
  })
);

export const approveLive = implement(approve, ({ word }) =>
  Effect.gen(function* approveHandler() {
    const log = yield* EvlogLogger;
    yield* thePersonOnly("approving a suggestion");
    const result = yield* modifyRecord((record) => {
      const approved = approveIn(record, word);
      return approved === undefined
        ? Effect.fail(
            refuse("not_found", "there is no suggestion for that word")
          )
        : Effect.succeed({
            result: {
              before: record.version,
              // A word that was not the person's until now starts with no uses, whatever a
              // count left over from an earlier entry says.
              fresh: !record.entries.some(
                (entry) =>
                  entry.status === "active" && keyOf(entry.word) === keyOf(word)
              ),
              ...approved,
            },
            value: approved.record,
          });
    });
    const { version } = result.record;
    log.set({ dictionary: { approved: true, version } });
    if (result.fresh) {
      yield* startUnused([result.entry.word]);
    }
    yield* announce(result.before, {
      added: [result.entry.word],
      removed: [],
      version,
    });
    return yield* answered(result.entry, version);
  })
);

export const removeLive = implement(remove, (input) =>
  Effect.gen(function* removeHandler() {
    const log = yield* EvlogLogger;
    yield* thePersonOnly("removing");
    if ((input.word === undefined) === (input.replace === undefined)) {
      return yield* refuse("bad_input", "give word or replace");
    }
    const result = yield* modifyRecord((record) =>
      Effect.sync(() => {
        const next =
          input.word === undefined
            ? removeReplace(record, input.replace ?? "", input.status)
            : removeWord(record, input.word, input.status);
        return {
          result: {
            before: record.version,
            gone: input.word !== undefined,
            ...next,
          },
          value: next.record,
        };
      })
    );
    const { version } = result.record;
    log.set({
      dictionary: { gone: result.gone, words: result.words.length, version },
    });
    // Read before the counts go, so what is handed back is the entries whole.
    const uses = yield* usesOrNone;
    const entries = result.entries.map((entry) => withUses(entry, uses ?? {}));
    yield* announce(result.before, {
      added: result.gone ? [] : result.words,
      removed: result.gone ? result.words : [],
      version,
    });
    if (result.gone) {
      // The words no entry has any more lose their use counts.
      // Only an active entry is ever used: a suggestion left behind keeps no count.
      const left = new Set(
        result.record.entries
          .filter((entry) => entry.status === "active")
          .map((entry) => keyOf(entry.word))
      );
      const forgotten = result.words.filter((word) => !left.has(keyOf(word)));
      if (forgotten.length > 0) {
        // The removal stands, and is announced, whether or not the counts could be cleared.
        yield* forgetUses(forgotten).pipe(
          Effect.catchTag("DictionaryRefused", ({ reason }) =>
            Effect.logWarning(
              `use counts of removed words were left (${reason})`
            )
          )
        );
      }
    }
    return { entries, removed: result.words, version };
  })
);

export const usedLive = implement(used, ({ words }) =>
  Effect.gen(function* usedHandler() {
    const log = yield* EvlogLogger;
    const record = yield* readRecord;
    // Only what is applied is used: a suggestion is never applied.
    const active = new Set(
      applied(record, undefined).map((entry) => keyOf(entry.word))
    );
    const counted = words.filter((word) => active.has(keyOf(word)));
    log.set({ dictionary: { asked: words.length, counted: counted.length } });
    if (counted.length > 0) {
      yield* countUses(counted, now());
    }
    return { counted: counted.length };
  })
);

export const importLive = implement(importEntries, ({ entries, source }) =>
  Effect.gen(function* importHandler() {
    const log = yield* EvlogLogger;
    yield* thePersonOnly("importing");
    const result = yield* modifyRecord((record) =>
      Effect.sync(() => {
        const merged = mergeAll(
          record,
          entries.map((entry) => ({
            ...entry,
            source: source ?? "him",
            status: entry.status ?? "active",
          })),
          now()
        );
        return {
          result: {
            before: record.version,
            fresh: newlyActive(record, merged.record),
            ...merged,
          },
          value: merged.record,
        };
      })
    );
    const { version } = result.record;
    yield* startUnused(result.fresh);
    log.set({
      dictionary: {
        added: result.added.length,
        merged: result.merged.length,
        version,
      },
    });
    yield* announce(result.before, {
      added: [...result.added, ...result.merged],
      removed: [],
      version,
    });
    return {
      added: result.added.length,
      merged: result.merged.length,
      version,
    };
  })
);

export const onChangeLive = implement(onChange, (change) =>
  Effect.succeed(change)
);
