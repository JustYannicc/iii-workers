// What the worker offers. The engine shows the JSON Schemas derived from these, and a worker
// that calls dictionary::* imports this file (`import { lookup } from "dictionary/contracts"`).
//
// One list of a person's own words, shared by dictation (recogniser hints and replacements),
// spelling checks and speech (how to say a word). An entry is `active` once the person has it;
// what devices and agents learn arrives `suggested`, and only active entries are applied.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

export const SaySchema = Schema.Struct({
  ipa: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(200),
      Schema.isPattern(/\S/u)
    ).annotate({
      description: "The word in IPA, such as ˈsɪɡnəlbɒks.",
    })
  ),
  respell: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(200),
      Schema.isPattern(/\S/u)
    ).annotate({
      description:
        "The word spelled as it sounds, for a voice without IPA, such as SIG-nul-box.",
    })
  ),
});
export type Say = typeof SaySchema.Type;

export const StatusSchema = Schema.Literals(["active", "suggested"]).annotate({
  description:
    "active: the person has it, and it is applied. suggested: learned by a device or an agent, waiting for the person to approve it.",
});
export type Status = typeof StatusSchema.Type;

/** The longest word or phrase, in UTF-16 code units: matching stays fast and names stay names. */
const LONGEST = 100;

const word = Schema.String.check(Schema.isMaxLength(LONGEST)).annotate({
  description:
    "The word or name as it is spelled, such as Signalbox. At most 100 characters.",
});
const replaces = Schema.Array(Schema.String.check(Schema.isMaxLength(LONGEST)))
  .check(Schema.isMaxLength(50))
  .annotate({
    description:
      "What a recogniser hears instead, each replaced by the word: whole words, any case, such as signal box. Each at most 100 characters.",
  });
// A language is a code: a blank one would read as "every language" and widen a word on approve.
const languages = Schema.Array(
  Schema.String.check(Schema.isMaxLength(35), Schema.isPattern(/\S/u))
)
  .check(Schema.isMaxLength(10))
  .annotate({
    description:
      "The languages it belongs to, as codes such as en or de; none means every language.",
  });

export const EntrySchema = Schema.Struct({
  added_at: Schema.String.annotate({
    description: "When it was first added, ISO 8601.",
  }),
  languages: Schema.optionalKey(languages),
  last_used_at: Schema.optionalKey(
    Schema.String.annotate({
      description: "When a device last applied it, ISO 8601.",
    })
  ),
  replaces,
  say: Schema.optionalKey(SaySchema),
  source: Schema.String.annotate({
    description:
      "Who added it: him (the person, from the console page or iii's command line), import:<app> (the person's seed), auto-learn:<device> or agent:<caller>.",
  }),
  status: StatusSchema,
  uses: Schema.Int.annotate({
    description:
      "How many times devices said they applied it (dictionary::used).",
  }),
  word,
});
export type Entry = typeof EntrySchema.Type;

/** Why a call was refused. */
export class DictionaryRefused extends Schema.TaggedError<DictionaryRefused>()(
  "DictionaryRefused",
  {
    message: Schema.String,
    reason: Schema.Literals([
      "bad_input",
      "not_found",
      "not_yours",
      "full",
      "busy",
      "unavailable",
    ]),
  }
) {}

const language = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Only entries for this language (or for every language). en-US matches entries for en.",
  })
);

const ListedEntrySchema = Schema.Struct({
  ...EntrySchema.fields,
  uses: Schema.NullOr(EntrySchema.fields.uses),
});
export type ListedEntry = typeof ListedEntrySchema.Type;

export const list = defineFunction({
  title: "List your words",
  description:
    "The person's dictionary: every entry with its spelling, what it replaces, how to say it, its status and how often it was used, and the list's version. When uses_unavailable is true, active entries have null uses because counts could not be read. Give since_version to get nothing back when the list has not changed since.",
  error: DictionaryRefused,
  id: "dictionary::list",
  input: Schema.Struct({
    language,
    since_version: Schema.optionalKey(
      Schema.Int.annotate({
        description:
          "The version a caller already has: when it is still current the answer has unchanged true and no entries.",
      })
    ),
    status: Schema.optionalKey(StatusSchema),
  }),
  output: Schema.Struct({
    entries: Schema.Array(ListedEntrySchema),
    uses_unavailable: Schema.optionalKey(Schema.Literal(true)),
    unchanged: Schema.Boolean,
    version: Schema.Int,
  }),
  readOnly: true,
});

const CorrectionSchema = Schema.Struct({
  from: Schema.String.annotate({ description: "The text as it was." }),
  span: Schema.Tuple([Schema.Int, Schema.Int]).annotate({
    description:
      "Where it was: [start, end) in UTF-16 code units of the input (words joined by one space when words were given).",
  }),
  to: Schema.String.annotate({ description: "The word it becomes." }),
});

export const lookup = defineFunction({
  title: "Check a text against your words",
  description:
    "Checks text, or a list of words, against the person's active words: which of them it holds (known, after replacements) and what to replace, as dictation does it: whole words, any case, the longest phrase first. Pure: it changes nothing. Applying it on a device follows the rule in the README.",
  error: DictionaryRefused,
  id: "dictionary::lookup",
  input: Schema.Struct({
    language,
    text: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(100_000)).annotate({
        description: "The text to check. Give this or words.",
      })
    ),
    words: Schema.optionalKey(
      Schema.Array(Schema.String).check(Schema.isMaxLength(20_000)).annotate({
        description:
          "Words to check, read as one text with a space between each.",
      })
    ),
  }),
  output: Schema.Struct({
    corrections: Schema.Array(CorrectionSchema),
    known: Schema.Array(Schema.String).annotate({
      description:
        "The person's words the text holds once corrected, each once, in their own spelling.",
    }),
    text: Schema.String.annotate({
      description: "The text with every correction applied.",
    }),
  }),
  readOnly: true,
});

const Changed = Schema.Struct({
  entry: EntrySchema,
  version: Schema.Int,
});

export const add = defineFunction({
  title: "Add a word",
  callerBound: {
    no: "The entry keeps who added it, so the gate's name stands in its source (agent:approval-gate). That does no harm: source is only shown, and a word from anyone but the person is a suggestion until the person approves it.",
  },
  description:
    "Adds a word, or merges into the entry the word already has: replacements and languages are added to, say is replaced field by field. From the person (the console page or iii's command line) it is active at once; from a device or an agent it is suggested until the person approves it. Give device when a device learned it.",
  error: DictionaryRefused,
  id: "dictionary::add",
  input: takesOnly(
    Schema.Struct({
      device: Schema.optionalKey(
        Schema.String.check(Schema.isPattern(/^[\w.-]{1,64}$/u)).annotate({
          description:
            "The device that learned it, such as mac or phone: it is then suggested as auto-learn:<device>.",
        })
      ),
      languages: Schema.optionalKey(languages),
      replaces: Schema.optionalKey(replaces),
      say: Schema.optionalKey(SaySchema),
      word,
    })
  ),
  // The person's own list; it reaches nobody else and costs nothing.
  onBehalf: "nobody_else",
  output: Changed,
});

export const approve = defineFunction({
  title: "Accept a suggested word",
  callerBound: true,
  description:
    "Makes a suggested entry active, merged into the active entry of the same word if there is one. The person does this on the console page. Only the person may: its console page or iii's command line; any other caller fails with not_yours.",
  error: DictionaryRefused,
  id: "dictionary::approve",
  input: takesOnly(Schema.Struct({ word })),
  onBehalf: "nobody_else",
  output: Changed,
});

export const remove = defineFunction({
  title: "Remove a word",
  callerBound: true,
  description:
    "Removes a word (its active and suggested entries, or only the one status given), or one replacement phrase from every entry that has it. Give word or replace. What it takes comes back whole in entries; adding it again gives it a new date and starts its count of uses anew. Only the person may: its console page or iii's command line; any other caller fails with not_yours.",
  error: DictionaryRefused,
  id: "dictionary::remove",
  keeps:
    "The answer hands back whole every entry it removed or took a phrase out of, so the person can add it again.",
  input: takesOnly(
    Schema.Struct({
      replace: Schema.optionalKey(
        Schema.String.annotate({
          description: "A replacement phrase to take out wherever it is.",
        })
      ),
      status: Schema.optionalKey(StatusSchema),
      word: Schema.optionalKey(word),
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    entries: Schema.Array(EntrySchema).annotate({
      description:
        "Those entries as they were just before, uses included. To take the removal back, add each again with its word, replaces, say and languages, the only fields dictionary::add takes of them.",
    }),
    removed: Schema.Array(Schema.String).annotate({
      description: "The words whose entries were removed or changed.",
    }),
    version: Schema.Int,
  }),
});

export const used = defineFunction({
  title: "Count words as used",
  description:
    "Counts that a device applied these words (as a replacement or a hint), so the most used come first when hints are capped. It does not change the list's version.",
  error: DictionaryRefused,
  id: "dictionary::used",
  input: takesOnly(
    Schema.Struct({
      words: Schema.Array(Schema.String).annotate({
        description: "The words applied, once each per use.",
      }),
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({ counted: Schema.Int }),
});

const ImportedSchema = Schema.Struct({
  languages: Schema.optionalKey(languages),
  replaces: Schema.optionalKey(replaces),
  say: Schema.optionalKey(SaySchema),
  status: Schema.optionalKey(StatusSchema),
  word,
});

export const importEntries = defineFunction({
  title: "Import a list of words",
  callerBound: true,
  description:
    "Seeds the dictionary from a list the person reviewed (an export of another app's dictionary), each merged as dictionary::add merges, active unless an entry says suggested. Run it once from iii's command line. Only the person may: its console page or iii's command line; any other caller fails with not_yours.",
  error: DictionaryRefused,
  id: "dictionary::import",
  input: takesOnly(
    Schema.Struct({
      entries: Schema.Array(ImportedSchema).check(Schema.isMaxLength(10_000)),
      source: Schema.optionalKey(
        Schema.String.check(
          Schema.isPattern(/^import:[\w.-]{1,64}$/u)
        ).annotate({
          description:
            "Where the entries came from, as import:<app> (such as import:voiceink), each entry's source; him when absent.",
        })
      ),
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    added: Schema.Int,
    merged: Schema.Int,
    version: Schema.Int,
  }),
});

/** The list changed. What changed, never more than a subscriber needs to fetch it again. */
export const ChangeSchema = Schema.Struct({
  added: Schema.Array(Schema.String).annotate({
    description: "Words added, approved or changed.",
  }),
  removed: Schema.Array(Schema.String).annotate({
    description: "Words removed.",
  }),
  version: Schema.Int,
});
export type Change = typeof ChangeSchema.Type;

export const onChange = defineFunction({
  description:
    "Raised each time the dictionary changes, with the new version and the words added or removed. Observe it to refresh a cached copy (dictionary::list with since_version); only dictionary calls it.",
  id: "dictionary::on-change",
  input: ChangeSchema,
  output: ChangeSchema,
  private: true,
});
