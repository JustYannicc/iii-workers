import { given, UnexpectedAnswer } from "connect/service";
// The handlers that change text: in a shape or a table cell, across the deck, and a slide's
// speaker notes. Each is one batchUpdate; the request shapes are Google's:
// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request
import { Effect, Option, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  apply,
  changed,
  changeOne,
  fetchPresentation,
  unchanged,
} from "./api.ts";
import {
  deleteText,
  insertText,
  ObjectNotFound,
  replaceText,
  styleText,
  updateNotes,
} from "./contracts.ts";
import { notesOf, pt } from "./describe.ts";
import { service } from "./service.ts";

interface Cell {
  readonly row: number;
  readonly column: number;
}

export const cellLocation = (cell: Cell | undefined) =>
  cell === undefined
    ? {}
    : { cellLocation: { columnIndex: cell.column, rowIndex: cell.row } };

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request#range
export const rangeOf = (range: {
  start_index?: number;
  end_index?: number;
}) => {
  if (range.end_index !== undefined) {
    return {
      endIndex: range.end_index,
      startIndex: range.start_index ?? 0,
      type: "FIXED_RANGE",
    };
  }
  return range.start_index === undefined
    ? { type: "ALL" }
    : { startIndex: range.start_index, type: "FROM_START_INDEX" };
};

export const insertTextLive = implement(insertText, (input) =>
  changeOne(input, {
    insertText: {
      ...cellLocation(input.cell),
      insertionIndex: input.insertion_index ?? 0,
      objectId: input.object_id,
      text: input.text,
    },
  })
);

export const deleteTextLive = implement(deleteText, (input) =>
  changeOne(input, {
    deleteText: {
      ...cellLocation(input.cell),
      objectId: input.object_id,
      textRange: rangeOf(input),
    },
  })
);

// Google leaves out a count of 0, and may leave out the whole reply then.
// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/response#replacealltextresponse
const ReplaceReply = Schema.Struct({
  replaceAllText: Schema.optionalKey(
    Schema.Struct({ occurrencesChanged: Schema.optionalKey(Schema.Int) })
  ),
});

export const replaceTextLive = implement(replaceText, (input) =>
  Effect.gen(function* replaceTextHandler() {
    const answer = yield* apply({
      account: input.account,
      presentation_id: input.presentation_id,
      requests: [
        {
          replaceAllText: given({
            containsText: {
              matchCase: input.match_case ?? false,
              text: input.find,
            },
            pageObjectIds: input.slide_ids,
            replaceText: input.replace_with,
          }),
        },
      ],
    });
    const reply = yield* Effect.succeed(answer.replies?.[0] ?? {}).pipe(
      service.as(ReplaceReply)
    );
    const count = reply.replaceAllText?.occurrencesChanged ?? 0;
    const log = yield* EvlogLogger;
    log.set({ "google-slides": { occurrences: count } });
    return { ...changed(answer), occurrences_changed: count };
  })
);

const hex = (color: string, at: number) =>
  Number.parseInt(color.slice(at, at + 2), 16) / 255;

/** A #RRGGBB colour as Google's RgbColor, each part from 0 to 1. */
export const rgbOf = (color: string) => ({
  blue: hex(color, 5),
  green: hex(color, 3),
  red: hex(color, 1),
});

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages/text#textstyle
const textStyleOf = (style: typeof styleText.input.Type.style) => {
  const google = given({
    bold: style.bold,
    fontFamily: style.font_family,
    fontSize:
      style.font_size_pt === undefined ? undefined : pt(style.font_size_pt),
    foregroundColor:
      style.color === undefined
        ? undefined
        : {
            opaqueColor: {
              rgbColor: {
                blue: hex(style.color, 5),
                green: hex(style.color, 3),
                red: hex(style.color, 1),
              },
            },
          },
    italic: style.italic,
    link: style.link_url === undefined ? undefined : { url: style.link_url },
    strikethrough: style.strikethrough,
    underline: style.underline,
  });
  return { fields: Object.keys(google).join(","), style: google };
};

export const styleTextLive = implement(styleText, (input) =>
  changeOne(input, {
    updateTextStyle: {
      ...cellLocation(input.cell),
      ...textStyleOf(input.style),
      objectId: input.object_id,
      textRange: rangeOf(input),
    },
  })
);

const words = new Intl.Segmenter("en", { granularity: "word" });
const wordsOf = (text: string) =>
  [...words.segment(text)].map(({ segment }) => segment);

const letters = new Intl.Segmenter("en", { granularity: "grapheme" });
/** Whether the end of one text and the start of another make one letter together. */
const isJoined = (one: string, other: string) =>
  one !== "" &&
  other !== "" &&
  letters.segment(one + other).containing(one.length)?.index !== one.length;

/** From where to where a text differs from the one that is there, in whole words, and what goes there. */
const differing = (was: string, text: string) => {
  const [old, now] = [wordsOf(was), wordsOf(text)];
  const least = Math.min(old.length, now.length);
  let before = 0;
  while (before < least && old[before] === now[before]) {
    before += 1;
  }
  let after = 0;
  while (after < least - before && old.at(-1 - after) === now.at(-1 - after)) {
    after += 1;
  }
  // Between the deletion and the insertion both sides stand together. Where they make one letter, Google
  // puts what is inserted behind it, so one word more is put in anew.
  const rest = old.slice(old.length - after).join("");
  while (isJoined(old.slice(0, before).join(""), rest)) {
    before -= 1;
  }
  const from = old.slice(0, before).join("").length;
  return {
    from,
    insert: now.slice(before, now.length - after).join(""),
    until: from + old.slice(before, old.length - after).join("").length,
  };
};

// A slide's notes live in a shape on its notes page, named by speakerNotesObjectId. The shape may
// not exist yet; inserting text into that id makes it, possibly under another id, so the id is
// read back then. Deleting text from an empty shape is
// refused, so the notes are read first and only what is there is deleted. Text put in anew has lost
// its bold, links and lists, so only what differs is replaced.
// https://developers.google.com/workspace/slides/api/guides/notes
export const updateNotesLive = implement(
  updateNotes,
  ({ account, presentation_id, slide_id, text: asked }) =>
    Effect.gen(function* updateNotesHandler() {
      // Google keeps a line's end as \n alone, so with \r\n every line would read as another one.
      const text = asked.replaceAll("\r\n", "\n");
      const deck = yield* fetchPresentation(
        account,
        presentation_id,
        "revisionId,slides(objectId,slideProperties)"
      );
      const slide = (deck.slides ?? []).find(
        (each) => each.objectId === slide_id
      );
      if (slide === undefined) {
        return yield* new ObjectNotFound({
          object_id: slide_id,
          presentation_id,
        });
      }
      const notes = notesOf(slide);
      if (notes === undefined) {
        return yield* new UnexpectedAnswer({
          reason: `slide ${slide_id} has no speaker notes id`,
          service: service.service.name,
        });
      }
      const notesId = notes.id;
      const before = { text: notes.text };
      const { from, insert, until } =
        notes.isFilledIn && notes.text !== text
          ? { from: 0, insert: text, until: notes.text.length }
          : differing(notes.text, text);
      const isAll = from === 0 && until === notes.text.length;
      const textRange = isAll
        ? { type: "ALL" }
        : { endIndex: until, startIndex: from, type: "FIXED_RANGE" };
      const requests = [
        ...(until === from
          ? []
          : [{ deleteText: { objectId: notesId, textRange } }]),
        ...(insert === ""
          ? []
          : [
              {
                insertText: {
                  insertionIndex: from,
                  objectId: notesId,
                  text: insert,
                },
              },
            ]),
      ];
      if (requests.length === 0) {
        return { ...unchanged(deck), before, notes_object_id: notesId };
      }
      const answer = yield* apply({
        account,
        presentation_id,
        requests,
        revision: deck.revisionId,
      });
      if (notes.exists || text === "") {
        return { ...changed(answer), before, notes_object_id: notesId };
      }
      // The insert made the shape, and Google may have given it another id than the one it
      // reserved: read it back. The notes are written by then, so a look that fails does not say that
      // they are not: the answer has the reserved id.
      const after = yield* fetchPresentation(
        account,
        presentation_id,
        "slides(objectId,slideProperties)"
      ).pipe(Effect.option);
      const made = notesOf(
        Option.getOrUndefined(after)?.slides?.find(
          (each) => each.objectId === slide_id
        ) ?? slide
      );
      return {
        ...changed(answer),
        before,
        notes_object_id: made?.id ?? notesId,
      };
    })
);
