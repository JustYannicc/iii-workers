/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Miro account; without it the default account is used.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { asked } from "person-approval/line";

import { COLORS, stickyNoteLine, textLine } from "./lines.ts";
import { BoardId, ItemId, service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any Miro function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));
const Nullable = Schema.NullOr(Schema.String);

const Someone = Schema.NullOr(
  Schema.Struct({ id: Schema.String, name: Schema.String })
);

/** A board, with the fields this worker stands behind. */
export const Board = Schema.Struct({
  created_at: Nullable,
  description: Schema.String,
  id: Schema.String,
  modified_at: Nullable,
  name: Schema.String,
  owner: Someone,
  team: Someone,
  view_link: Nullable.annotate({ description: "The board's address." }),
});
export type Board = typeof Board.Type;

/** Anything on a board, with its words as plain text. */
export const Item = Schema.Struct({
  created_at: Nullable,
  id: Schema.String,
  modified_at: Nullable,
  parent_id: Nullable.annotate({
    description: "The frame it sits in, if any.",
  }),
  text: Nullable.annotate({
    description:
      "What it says, as plain text: a note's or shape's words, a card's or frame's title, a link's address. Null when it says nothing.",
  }),
  type: Schema.String.annotate({
    description: "sticky_note, text, shape, card, frame, image, and so on.",
  }),
  url: Nullable.annotate({
    description:
      "Where an embed points; for an image or document, its file in Miro's API, readable only through this account.",
  }),
  x: Schema.NullOr(Schema.Finite),
  y: Schema.NullOr(Schema.Finite),
});
export type Item = typeof Item.Type;

const board_id = BoardId;

export const listBoards = defineFunction({
  title: "List boards",
  description:
    "Lists the Miro boards a Miro account can see, optionally only those whose name or description matches query. Without team_id the last opened come first; with it, the last changed.",
  error: Failure,
  id: "miro::boards::list",
  input: Schema.Struct({
    account,
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
      "Most boards to return, 20 unless given."
    ),
    offset: optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      "next_offset of the previous page, to read the page after it."
    ),
    query: optional(
      Schema.String,
      "Words to look for in names and descriptions; ignored with team_id."
    ),
    team_id: optional(Schema.String, "Only boards of this team."),
  }),
  output: Schema.Struct({
    boards: Schema.Array(Board),
    next_offset: Schema.NullOr(Schema.Int).annotate({
      description: "Pass as offset to read the next page; null on the last.",
    }),
    total: Schema.Int,
  }),
  readOnly: true,
});

export const getBoard = defineFunction({
  title: "Show a board's details",
  description: "Reads one Miro board's name, owner and team by its id.",
  error: Failure,
  id: "miro::boards::get",
  input: Schema.Struct({ account, board_id }),
  output: Board,
  readOnly: true,
});

export const readBoard = defineFunction({
  title: "Read a board",
  description:
    "Reads what is on a Miro board as text, frame by frame: every note, text, shape, card and link, up to max_items. Use it to answer questions about a board's content.",
  error: Failure,
  id: "miro::boards::read",
  input: Schema.Struct({
    account,
    board_id,
    max_items: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 2000, minimum: 1 })),
      "Most items to read, 1000 unless given."
    ),
  }),
  output: Schema.Struct({
    board: Board,
    items: Schema.Array(Item),
    text: Schema.String.annotate({
      description:
        "The board as Markdown: a heading per frame, a line per item.",
    }),
    truncated: Schema.Boolean.annotate({
      description: "The board has more items than were read.",
    }),
  }),
  readOnly: true,
});

export const listItems = defineFunction({
  title: "List what's on a board",
  description:
    "Lists the items on one Miro board, one page at a time, optionally only those of one type.",
  error: Failure,
  id: "miro::items::list",
  input: Schema.Struct({
    account,
    board_id,
    cursor: optional(
      Schema.String,
      "next_cursor of the previous page, to read the page after it."
    ),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 10 })),
      "Most items to return, from 10 to 50; 50 unless given."
    ),
    type: optional(
      Schema.Literals([
        "app_card",
        "card",
        "document",
        "embed",
        "frame",
        "image",
        "shape",
        "sticky_note",
        "text",
      ]),
      "Only items of this type."
    ),
  }),
  output: Schema.Struct({
    items: Schema.Array(Item),
    next_cursor: Nullable.annotate({
      description: "Pass as cursor to read the next page; null on the last.",
    }),
  }),
  readOnly: true,
});

export const getItem = defineFunction({
  title: "Show one item on a board",
  description: "Reads one item on a Miro board by its id.",
  error: Failure,
  id: "miro::items::get",
  input: Schema.Struct({ account, board_id, item_id: ItemId }),
  output: Item,
  readOnly: true,
});

/** The board is called otherwise than the person read, so nothing was put on it. */
export class NotAsApproved extends Schema.TaggedError<NotAsApproved>()(
  "NotAsApproved",
  { board_id: Schema.String, frame_id: Schema.optionalKey(Schema.String) }
) {
  override get message() {
    const what =
      this.frame_id === undefined
        ? `the board ${this.board_id}`
        : `the frame ${this.frame_id} of the board ${this.board_id}`;
    const read =
      this.frame_id === undefined ? "miro::boards::get" : "miro::items::get";
    return `Nothing was put on it: ${what} is not called what the call says. Read it again with ${read} and ask with its name now.`;
  }
}

const asks = (id: string) => ({
  approvalDescribe: describeId({ id }),
  error: Schema.Union([...Failure.members, NeedsPersonApproval, NotAsApproved]),
  id,
  // The board can be somebody else's, and this worker cannot take back what it put there.
  onBehalf: "sends" as const,
});
const onBoard = {
  account,
  board_id,
  board_name: Schema.String.annotate({
    description: "The board's name now, from miro::boards::get.",
  }),
};
const ASKS =
  "It runs only on the person's approval of exactly this call (NeedsPersonApproval otherwise), and does nothing when the board, or the frame, is called otherwise now (NotAsApproved). This worker cannot remove it again.";

const placement = {
  frame_id: optional(
    ItemId,
    "A frame to put it in; x and y are then inside it."
  ),
  frame_title: optional(
    Schema.NonEmptyString,
    "The frame's title now, the `text` of miro::items::get; the person reads it. Leave it out only for a frame without one."
  ),
  x: optional(Schema.Finite, "Where across, 0 at the board's centre."),
  y: optional(Schema.Finite, "Where down, 0 at the board's centre."),
};

/** A title says which frame, and there is none. */
const noFrame = (input: {
  readonly frame_id?: string | undefined;
  readonly frame_title?: string | undefined;
}) =>
  input.frame_title !== undefined && input.frame_id === undefined
    ? "it names a frame's title without the frame_id"
    : undefined;

/** The input of createStickyNote, and the line the person reads. */
export const stickyNote = asked(
  Schema.Struct({
    ...onBoard,
    color: optional(
      Schema.Literals(COLORS),
      "The note's colour, Miro's default unless given."
    ),
    content: Schema.NonEmptyString.annotate({
      description: "What the note says, as plain text.",
    }),
    ...placement,
  }),
  stickyNoteLine,
  noFrame
);

export const createStickyNote = defineFunction({
  title: "Add a sticky note",
  ...asks("miro::sticky-notes::create"),
  description: `Puts a sticky note on a Miro board, in the account's name where everyone on the board sees it. ${ASKS}`,
  input: stickyNote.input,
  output: Item,
});

/** The input of createText, and the line the person reads. */
export const boardText = asked(
  Schema.Struct({
    ...onBoard,
    content: Schema.NonEmptyString.annotate({
      description: "The text, as plain text.",
    }),
    ...placement,
  }),
  textLine,
  noFrame
);

export const createText = defineFunction({
  title: "Add a text",
  ...asks("miro::texts::create"),
  description: `Puts a piece of text on a Miro board, in the account's name where everyone on the board sees it. ${ASKS}`,
  input: boardText.input,
  output: Item,
});

export const describeStickyNote = describeContract({
  ...createStickyNote,
  input: stickyNote.described,
});
export const describeText = describeContract({
  ...createText,
  input: boardText.described,
});
