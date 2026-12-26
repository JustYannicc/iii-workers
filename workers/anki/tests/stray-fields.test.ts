// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no Anki.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "anki::backups::create": {},
        "anki::backups::restore": {
          name: "French",
        },
        "anki::cards::bury": {},
        "anki::cards::flag": {
          flag: 0,
        },
        "anki::cards::forget": {
          seen: {
            examples: ["Paris"],
            matched: 7,
            selection: "deck:French",
          },
        },
        "anki::cards::move": {
          deck: "French",
        },
        "anki::cards::reschedule": {
          days: "7",
          seen: {
            examples: ["Paris"],
            matched: 7,
            selection: "deck:French",
          },
        },
        "anki::cards::suspend": {},
        "anki::cards::unbury": {},
        "anki::cards::unsuspend": {},
        "anki::decks::create": {
          name: "French",
        },
        "anki::decks::create-filtered": {
          name: "French",
          search: "deck:French",
        },
        "anki::decks::delete": {
          deck: "French",
          seen: {
            examples: ["Paris"],
            matched: 7,
            selection: "deck:French",
          },
          subdecks_now: ["French::Verbs"],
        },
        "anki::decks::options::set": {
          deck: "French",
          options: {},
        },
        "anki::decks::rename": {
          deck: "French",
          name: "French",
        },
        "anki::decks::study": {
          deck: "French",
        },
        "anki::fsrs::optimize": {
          cards_now: 7,
          deck: "French",
          decks_now: 1,
          params_now: [0.4, 1.2],
          preset_now: "Default",
          reviews_now: 400,
        },
        "anki::fsrs::set": {
          enabled: true,
        },
        "anki::fsrs::switch": {
          cards_lost_now: 2,
          cards_now: 7,
          enabled: false,
        },
        "anki::import": {
          data: "aGk=",
          format: "apkg",
        },
        "anki::media::add": {
          data: "aGk=",
          filename: "a.jpg",
        },
        "anki::media::check": {},
        "anki::media::delete": {
          filenames: ["a.jpg"],
          selection_now: "a.jpg",
          still_used_now: 7,
        },
        "anki::note-types::create": {
          name: "French",
        },
        "anki::note-types::delete": {
          cards_now: 7,
          note_type: "Basic",
          seen: {
            examples: ["Paris"],
            matched: 7,
            selection: "deck:French",
          },
        },
        "anki::note-types::edit": {
          note_type: "Basic",
        },
        "anki::notes::add": {
          deck: "French",
          fields: {},
          note_type: "Basic",
        },
        "anki::notes::add-many": {
          notes: [
            {
              deck: "French",
              fields: {},
              note_type: "Basic",
            },
          ],
        },
        "anki::notes::change-type": {
          cards_lost_now: 7,
          fields_lost_now: ["x1"],
          moves_now: [
            {
              from: "verb",
              to: "Verbs",
            },
          ],
          note_type: "Basic",
          seen: {
            examples: ["Paris"],
            matched: 7,
            selection: "deck:French",
          },
        },
        "anki::notes::delete": {
          cards_now: 7,
          seen: {
            examples: ["Paris"],
            matched: 7,
            selection: "deck:French",
          },
        },
        "anki::notes::find-replace": {
          replacement: "Paris",
          search: "deck:French",
          seen: {
            examples: ["Paris"],
            matched: 7,
            selection: "deck:French",
          },
          would_change_now: 7,
        },
        "anki::notes::update": {
          id: 7,
        },
        "anki::review::answer": {
          card_id: 7,
          rating: "again",
        },
        "anki::review::undo": {
          card_id: 7,
        },
        "anki::sync": {},
        "anki::sync::full-download": {
          discards_now: {
            cards: 1,
            config: 0,
            deck_config: 0,
            decks: 0,
            graves: 0,
            notes: 1,
            notetypes: 0,
            revlog: 2,
            tags: 0,
          },
        },
        "anki::sync::full-upload": {},
        "anki::tags::add": {
          tags: ["verb"],
        },
        "anki::tags::remove": {
          seen: {
            examples: ["Paris"],
            matched: 7,
            selection: "deck:French",
          },
          tags: ["verb"],
          tags_going_now: ["verb"],
        },
        "anki::tags::rename": {
          from: "verb",
          to: "Verbs",
        },
        "anki::tick": {},
      },
      exported: Object.values(contracts),
      takesMore: {
        "anki::tick":
          "The engine puts fields of its own into what it hands an observer.",
      },
    }),
    []
  );
});
