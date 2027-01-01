# dictionary

One list of a person's own words: how each is spelled, what a speech recogniser hears instead, how to say it, and which languages it belongs to. Dictation uses it for recogniser hints and to replace what was misheard, spelling checks to know the person's names and terms, and speech to say them right. Words the person adds are theirs at once; what devices and agents learn waits as a suggestion until the person approves it on the console page.

## Install

```sh
iii call compose::add worker=dictionary
```

It needs iii's `state` worker, where the list is kept (scope `dictionary`).

## Quickstart

```sh
iii call dictionary::add --json '{"word":"Signalbox","replaces":["signal box","single box"]}'
# { "version": 1, "entry": { "word": "Signalbox", "replaces": ["signal box", "single box"], "status": "active", "source": "him", "uses": 0, … } }

iii call dictionary::lookup text="open single box now"
# { "text": "open Signalbox now", "known": ["Signalbox"],
#   "corrections": [ { "from": "single box", "to": "Signalbox", "span": [5, 15] } ] }
```

## Configuration

Nothing to configure. The list lives in iii's state worker; the **Dictionary** page in iii's console adds words, approves or rejects suggestions and removes words.

## Functions

When `uses_unavailable` is true, the dictionary is still readable. Active words have `uses: null` because their counts could not be read. A zero is a known count.

| Function | Does | Fails with |
| --- | --- | --- |
| `dictionary::list` | Every entry, with its status and uses, and the list's version; `since_version` answers `unchanged` when nothing changed; filter by `status` or `language` | `DictionaryRefused` |
| `dictionary::lookup` | Applies the active words to `text` (or `words`): the corrected text, each correction and its span, and the person's words it holds | `DictionaryRefused` |
| `dictionary::add` | Adds a word or merges into its entry; active from the person, suggested from a device (`device`) or an agent | `DictionaryRefused` |
| `dictionary::approve` | Makes a suggestion active, merged into the word's active entry | `DictionaryRefused` (`not_found`) |
| `dictionary::remove` | Removes a word (or only its suggestion, with `status`), or one replacement phrase (`replace`) wherever it is; answers with the `entries` as they were, to add again (`word`, `replaces`, `say` and `languages`) | `DictionaryRefused` |
| `dictionary::used` | Counts that a device applied words, for capping hints by use; the version stays | `DictionaryRefused` |
| `dictionary::import` | Seeds the list from a reviewed export, as one change | `DictionaryRefused` |

A write refuses a call with a field it does not take, names the field and changes nothing.

An entry: `word`, `replaces` (phrases), `say` (`respell`, `ipa`), `languages` (none: every language), `status` (`active` or `suggested`), `source` (`him`, `import:<app>`, `auto-learn:<device>` or `agent:<caller>`), `added_at`, `uses` and `last_used_at`. A word has at most one active entry and one suggestion; words compare in any case, with one space between words. Adding merges: replacements and languages are added to, `say` is replaced field by field, and the person's add spells the word as they now write it (a suggestion never respells it). A blank `say` field is refused; a field is changed by giving it anew. Approving joins the suggestion into the active entry, where what the person had wins in `say`. Only active entries are applied.

An entry holds at most 50 phrases, 10 languages and 200 characters in each of `respell` and `ipa`; a merge that would pass them is refused. Words compare as the replacement rule folds them, so `ΟΔΟΣ` and `οδοσ` are one word. Suggestions wait at most 1,000 at once and in 256 KiB of the stored list together, since every call reads them; past either the next suggestion is refused with `full`, and the person's own words still go in.

Who an add is from: the console page and iii's command line (`iii-cli:`) are the person, so their words are `active`; a call that names a `device` is `auto-learn:<device>`; any other caller is `agent:<caller>`. Both of those are `suggested`, and a suggestion the person's entry already covers adds nothing. `approve`, `remove` and `import` are the person's alone: any other caller fails with `not_yours`. Merging never narrows an entry for every language: one without `languages` stays for every language. A suggestion keeps languages as it named them: approving one that names none leaves the word's languages, one with an empty list makes it every language's. A `say` with no fields is none. A suggestion that approving would add nothing from (the person's `say` wins over a suggested one) is none; a blank language name is refused.

`DictionaryRefused` has a `reason`: `bad_input` (an empty word; `lookup` without exactly one of `text` and `words`; `remove` without exactly one of `word` and `replace`), `not_found` (no suggestion to approve), `not_yours` (approve, remove or import from someone other than the person), `busy` (the list changed under twenty writes in a row), `full` (1,000 suggestions, or 256 KiB of them, are waiting already), `unavailable` (iii's state worker is not there, or the stored list does not read as this version expects: it is left untouched).

## The replacement rule

`dictionary::lookup` applies it, and so does every device that applies the dictionary itself, after the recogniser and before clean-up. It is one exported function, `applyReplacements(text, rules)` in [`src/replace.ts`](https://github.com/JustYannicc/iii-workers/blob/main/workers/dictionary/src/replace.ts) (`dictionary/replace`), whose tests are the cases a port must answer the same way. `compile` and `compileWords` only make a list ready to apply many times; the rule is `applyReplacements`.

1. **Rules.** The active entries' `replaces` for the language: each phrase becomes the entry's `word`, spelled as the entry spells it.
2. **Units.** Text is a sequence of UTF-16 code units; spans are `[start, end)` in them (JavaScript and Kotlin string indexes, Swift's `utf16` view, never Swift's `Character`). For `words`, the input is the words joined by one space.
3. **Whitespace** is exactly these code points: U+0009 to U+000D, U+0020, U+00A0, U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF. Not U+0085, not U+200B.
4. **Phrases.** A phrase is split on whitespace into words, written back with one space between them; phrases are compared that way.
5. **Case.** Text is read code point by code point, and each code point is folded on its own: lowercased by the full Unicode mapping of that one code point, with no context and no locale (JavaScript `String.fromCodePoint(c).toLowerCase()`, Swift `String(scalar).lowercased()`, Kotlin `String(Character.toChars(c)).lowercase(Locale.ROOT)`), and final sigma `ς` then becomes `σ`. A phrase word matches where the text's next code points fold to exactly the folded word. Nothing is normalised: an NFD spelling does not match an NFC rule. A lone surrogate in the text reads as itself (JavaScript and Kotlin; Swift strings cannot hold one).
6. **Whole words.** A word character is a code point of Unicode general category L, M or N, or `_`, `'`, `’`. A match starts at a code point boundary where the code point before it is not a word character (or at the start), and ends where the code point after it is not one (or at the end). Between a phrase's words, one or more whitespace code points. Categories and lowercase mappings are the platform's Unicode tables; they differ only for characters assigned after the oldest of them.
7. **Order.** Scanning goes left to right. At each place, of the rules that match there, the longest phrase wins (its UTF-16 length, with one space between words), then the first by folded phrase, then by `word`, both in code-unit order; it takes its span and scanning goes on after it. The same folded phrase on two words: the one first in that order wins. A phrase with a lone surrogate is no rule.
8. **Already right.** A match whose text is exactly the word is left alone and not reported, and still takes its span.
9. **Limits.** A word or phrase is at most 100 UTF-16 code units, the text of one lookup (its `words` joined) at most 100,000.

`known` is the person's active words the corrected text holds as whole words, by the same rule, each once, in their own spelling, in the order they first appear in the corrected text. Entries for a language are those without languages and those whose language has the same primary subtag (`en-US` reaches entries for `en` and `en-GB`). A phonetic matcher would be a second kind of rule beside this one, with the same output.

## Seeding

`dictionary::import` takes `entries: [{word, replaces?, say?, languages?, status?}]` (up to 10,000) and an optional `source` (`import:<app>`, else `him`), merges each as `dictionary::add` merges (active unless the entry says `suggested`), and counts as one change. An entry with any other field is refused, and nothing is imported: of an entry `dictionary::remove` or `dictionary::list` gave, keep these five. Export another app's dictionary to that shape, review it, then:

```sh
iii call dictionary::import --json "$(cat words.json)"
# { "added": 120, "merged": 3, "version": 4 }
```

## Events

| Event | Reports |
| --- | --- |
| `dictionary::on-change` | The list changed (its version went up): the new `version`, the words `added` (added, approved or changed) and `removed`, as the list spells them |

A device that keeps a copy observes it and calls `dictionary::list` with `since_version`. It is raised once per change to whatever observes it then; an observer that was away misses it, so a device also asks with `since_version` when it reconnects.

## Permissions

`list` and `lookup` only read. `add` from an agent only suggests, so agents may call it; so may `used`, which counts. `approve`, `remove` and `import` change what is applied to everything the person dictates: the worker refuses them from anyone but the person (the page or iii's command line), and they are denied to agents here too. `dictionary::on-change` is an event, and `ui-content` hands out the page.

## Observability

Each call is one wide event with counts and versions: how many corrections, words, entries; who added (him, a device, an agent). Never the words, the phrases or the text. Function payloads are kept out of the engine's traces (`iii-effect/private`). The event `dictionary::on-change` carries the words added and removed, which its observers need.

## Console page

A **Dictionary** page in iii's console: add a word with what it is heard as, approve or reject suggestions, and remove words, with each word's use count. It reads the list again on every `dictionary::on-change`, so a device's suggestion shows up while the page is open. Drawn with Dashboard Blocks from [`console-blocks`](https://github.com/JustYannicc/iii-workers/tree/main/packages/console-blocks) inside iii's frame; `pnpm --filter dictionary build:ui` builds it into `ui/dist`.
