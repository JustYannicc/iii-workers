---
name: anki
description: >-
  A person's Anki flashcards: find, read, add and edit notes and cards with Anki's own search language, decks and note types, media, what is due and when, the review history and statistics, studying a card (next card, answer), import and export, and sync with their Anki on phone and computer. Use it when a person wants a flashcard made, asks what they have to study, wants to review in a chat, or asks how their studying goes.
---

# anki

This worker keeps its own copy of a person's Anki collection, opened with Anki's own library, and syncs it with an Anki sync server that their phone and computer also use, the server that ships with Anki (the worker can run it). A card added here reaches their devices at their next sync, even while they are off; a review done on the phone arrives here at the worker's next sync. It never syncs with AnkiWeb: AnkiWeb allows only Anki's own apps.

Searches use Anki's query language, as in its Browse window: `deck:Spanish`, `tag:verb`, `is:due`, `is:new`, `is:suspended`, `added:7`, `rated:1`, `prop:ivl>30`, `"front:*word*"`, `-is:suspended`, `(a or b)`. Decks are named in full with `::` for subdecks (`Spanish::Verbs`), note types by name (`Basic`, `Cloze`).

## When to Use

- A person wants a card made: `anki::notes::add` with `deck`, `note_type` and `fields` (see `anki::note-types::list` for the fields). For a cloze, the `Text` field holds `{{c1::…}}`. Several at once: `anki::notes::add-many`, dry run first.
- A person asks what to study: `anki::due` for each deck's counts and the coming days, `anki::decks::list` for the deck screen.
- A person wants to review here: `anki::decks::study` with the deck (a write), then `anki::review::next`, show `question`, wait for them, show `answer`, then `anki::review::answer` with `again`, `hard`, `good` or `easy`. Repeat until `card` is null.
- A person asks how they are doing: `anki::stats` (today, retention, card counts), `anki::reviews::list` for single answers.
- A person wants cards changed: find them with `anki::cards::find` or `anki::notes::find`, then the bulk function with the same `query`.
- A person wants a deck shared or backed up: `anki::export`; a deck from elsewhere: `anki::import`, dry run first.

## Boundaries

- Every bulk write (`notes::delete`, `notes::add-many`, `notes::find-replace`, `tags::*`, `cards::*` actions, `decks::delete`, `media::delete`, `import`) is a dry run unless `dry_run` is false. Show the person the dry run's count before making the change.
- `NotSyncedYet`: call `anki::sync` first. `FullSyncRequired`, `WouldForceFullSync`, `NotOffered`: tell the person what the message says and stop; these protect their review history on every device. Never call `anki::sync::full-download` or `anki::sync::full-upload` without the person deciding, after its dry run.
- `DuplicateNote`: tell the person; pass `allow_duplicate` only if they want both. `ChangedSince`: read the note again, the phone changed it.
- Adding fields or card templates, deleting a note type, and changing notes' type are refused while syncing: Anki makes them full syncs. A person does those in Anki on a computer. Restoring a backup is the same.
- `anki::notes::update` and `anki::decks::options::set` answer with what they replaced as `before`: hand it back to undo them. `anki::fsrs::set` cannot be undone for every card: one whose review log here holds only a part of its reviews, or only a manual reschedule, does not get back what FSRS knew of it. Ask the person first.
- Media, imports and exports travel base64, up to the `maxFileMegabytes` setting.
- The folder, the Python, the sync account and the backup bucket are the machine's, set where the worker is started; schedules are settings a person changes in iii. Do not call `anki::on-config-change` or `anki::tick`.

## Functions

- `anki::sync` — sync now with the sync server; normally the worker syncs on its own.
- `anki::sync::status` — when it last synced, what waits to be sent, whether the server has changes.
- `anki::sync::full-download` — replace this copy with the server's after a full sync; dry run lists what would be lost.
- `anki::sync::full-upload` — send this copy to a server that holds none; refused otherwise.
- `anki::backups::list` — the collection's backups, newest first, and which have a copy in storage.
- `anki::backups::create` — make a backup now and copy it to storage.
- `anki::backups::restore` — always refused; says how to restore in Anki on a computer.
- `anki::decks::list` — every deck with its cards and what is due today.
- `anki::decks::create` — make a deck (and its parents).
- `anki::decks::create-filtered` — a filtered deck from a search (custom study).
- `anki::decks::rename` — rename or move a deck.
- `anki::decks::study` — choose the deck to study (saved, as in Anki); `anki::review::next` then shows its cards.
- `anki::decks::delete` — delete a deck and its cards; dry run first.
- `anki::decks::options::get` — a deck's options preset: limits, steps, intervals.
- `anki::decks::options::set` — change the preset; reaches every deck sharing it.
- `anki::fsrs::set` — switch FSRS on or off for the collection.
- `anki::fsrs::optimize` — fit FSRS's parameters to a preset's reviews; dry run first.
- `anki::note-types::list` — note types with their fields and templates.
- `anki::note-types::get` — one note type's templates and styling.
- `anki::note-types::create` — a new note type from Anki's kinds or a copy.
- `anki::note-types::edit` — rename, restyle, change template text or field names.
- `anki::note-types::delete` — delete a note type; refused while syncing.
- `anki::notes::find` — notes a search finds, with fields and tags.
- `anki::notes::get` — notes by id.
- `anki::notes::add` — add one note.
- `anki::notes::add-many` — add many notes; dry run first.
- `anki::notes::update` — change a note's fields or tags.
- `anki::notes::delete` — delete notes and their cards; dry run first.
- `anki::notes::change-type` — move notes to another note type; refused while syncing.
- `anki::notes::find-replace` — find and replace in fields; dry run first.
- `anki::tags::list` — the collection's tags.
- `anki::tags::add` — tag notes; dry run first.
- `anki::tags::remove` — untag notes; dry run first.
- `anki::tags::rename` — rename a tag everywhere; dry run first.
- `anki::cards::find` — cards a search finds, with their schedule.
- `anki::cards::get` — cards by id, both sides rendered, card info.
- `anki::cards::suspend` — suspend cards; dry run first.
- `anki::cards::unsuspend` — unsuspend cards; dry run first.
- `anki::cards::bury` — bury cards until tomorrow; dry run first.
- `anki::cards::unbury` — unbury cards; dry run first.
- `anki::cards::move` — move cards to another deck; dry run first.
- `anki::cards::flag` — flag cards; dry run first.
- `anki::cards::reschedule` — set cards' due date; dry run first.
- `anki::cards::forget` — reset cards to new; dry run first.
- `anki::review::next` — the next card of the deck being studied and what each answer would schedule; another deck is refused.
- `anki::review::answer` — answer a card: again, hard, good or easy.
- `anki::review::undo` — take back the last answer given here, before anything else changed the collection or it synced.
- `anki::due` — what is due per deck, and the reviews of the coming days.
- `anki::reviews::list` — the review history, filtered by card, note, deck or time.
- `anki::stats` — today's studying, retention and card counts.
- `anki::media::add` — add an image or sound file.
- `anki::media::get` — read a media file.
- `anki::media::list` — the media folder's files.
- `anki::media::delete` — move media files to Anki's trash; dry run first.
- `anki::media::check` — Anki's Check Media: unused and missing files.
- `anki::export` — a deck, a search or everything as .apkg or CSV.
- `anki::import` — an .apkg or CSV; dry run first.
- `anki::on-due` — event: a deck has cards due again; observe it, never call it.
- `anki::on-deck-finished` — event: a deck is done for today; observe it, never call it.
- `anki::on-synced` — event: a sync moved something; observe it, never call it.

## Observing events

The worker raises these from its minute tick and right after an answer here; observe them, never call them. They compare each deck with the last check in this process, so after the worker restarts the first check raises nothing. Parent decks are raised with their subdecks.

- `anki::on-due` — a deck that had nothing due has cards due (a new day, a learning step, new cards). Fields: `deck`, `deck_id`, `new`, `learning`, `review`, `total`.
- `anki::on-deck-finished` — a deck studied today has nothing left due today, wherever it was studied. Fields: `deck`, `deck_id`, `reviewed_today`.
- `anki::on-synced` — a sync brought changes from another device (`received`) or sent some (`sent`, a count).

```ts
worker.registerFunction("myapp::remind", async ({ input }) => {
  await notify(`${input.total} Anki cards due in ${input.deck}`);
  return null;
});
worker.observe(
  {
    function_id: "anki::on-due",
    filters: { "input.deck": { $eq: "Spanish" } },
  },
  "myapp::remind"
);
```
