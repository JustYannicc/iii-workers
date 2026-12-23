// What every change goes through once the person approved it: that the id still names what they
// read, on the card and board they read, and the words they read. An id says nothing to a person,
// and many things are called the same ("To do", "Checklist"), so a call carries the names of the
// thing and of where it is, and nothing is changed when Trello has it otherwise.
import { Effect, Schema } from "effect";

import { NotAsAsked, NotWhatWasApproved } from "./failures.ts";
import { service } from "./service.ts";
import type { Seen } from "./visibility.ts";

type What = NotWhatWasApproved["what"];
type Json = typeof Schema.Json.Type;

/** Whose thing a call names, and the name the person read. */
interface Approved {
  readonly account?: string | undefined;
  readonly id: string;
  readonly name: string;
}

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (
  what: What,
  id: string,
  holds: boolean,
  reason: NotWhatWasApproved["reason"] = "reads_otherwise"
) =>
  holds
    ? Effect.void
    : Effect.fail(new NotWhatWasApproved({ id, reason, what }));

const Named = Schema.Struct({ id: Schema.String, name: Schema.String });

/**
 * A board as its own path answers it. Its Workspace has to be there, null when it is in none: what
 * a board costs is decided on it, so an answer that leaves it out is not read as none.
 */
const Board = Schema.Struct({
  ...Named.fields,
  idOrganization: Schema.NullOr(Schema.String),
});

/** The board's own id, which some requests want in place of a short link, its name and Workspace. */
export const readBoard = (account: string | undefined, id: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { board: id },
      path: "/1/boards/{board}",
      query: { fields: "idOrganization,name" },
    })
    .pipe(service.as(Board));

/** The same, once it is the board the call names. */
export const isBoard = ({ account, id, name }: Approved) =>
  readBoard(account, id).pipe(
    Effect.tap((found) => heldTo("board", id, found.name === name))
  );

const OnBoard = Schema.Struct({
  id: Schema.String,
  idBoard: Schema.String,
  name: Schema.String,
});

/** Hands on the list's board. */
export const isList = Effect.fnUntraced(function* isList(
  list: Approved & { readonly board_name: string }
) {
  const { account, board_name, id, name } = list;
  const found = yield* service
    .send({
      account,
      method: "GET",
      params: { list: id },
      path: "/1/lists/{list}",
      query: { fields: "idBoard,name" },
    })
    .pipe(service.as(OnBoard));
  yield* heldTo("list", id, found.name === name);
  return yield* isBoard({ account, id: found.idBoard, name: board_name });
});

/** The card a call names, by what every such call carries. */
interface OnCard {
  readonly account?: string | undefined;
  readonly board_name: string;
  readonly card_id: string;
  readonly card_name: string;
}

const CardThere = Schema.Struct({ board: Named, ...OnBoard.fields });

/** Hands on the card's own id, which a copy wants in place of a short link, and its board's. */
export const isCard = Effect.fnUntraced(function* isCard(card: OnCard) {
  const { account, board_name, card_id, card_name } = card;
  const found = yield* service
    .send({
      account,
      method: "GET",
      params: { card: card_id },
      path: "/1/cards/{card}",
      query: { board: true, board_fields: "name", fields: "idBoard,name" },
    })
    .pipe(service.as(CardThere));
  yield* heldTo("card", card_id, found.name === card_name);
  yield* heldTo("board", found.idBoard, found.board.name === board_name);
  return found;
});

/** Who sees a board, in Trello's word; its reference calls its members alone private or board. */
export const seenByNow = (account: string | undefined, board: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { board },
      path: "/1/boards/{board}",
      query: { fields: "prefs" },
    })
    .pipe(
      service.as(
        Schema.Struct({
          prefs: Schema.Struct({ permissionLevel: Schema.String }),
        })
      ),
      Effect.map(({ prefs }) => prefs.permissionLevel)
    );

/**
 * Fails with NotWhatWasApproved unless the board is seen by whom the call says. A level Trello's
 * reference does not name refuses, whatever the call says.
 */
export const isSeenBy = Effect.fnUntraced(function* isSeenBy(
  account: string | undefined,
  board: string,
  seen: Seen
) {
  const level = yield* seenByNow(account, board);
  yield* heldTo(
    "board",
    board,
    (level === "board" ? "private" : level) === seen,
    "other_audience"
  );
});

/** The checklist is one of the card's, and called so. */
export const isChecklist = Effect.fnUntraced(function* isChecklist(
  checklist: OnCard & { readonly id: string; readonly name: string }
) {
  const { account, card_id, id, name } = checklist;
  yield* isCard(checklist);
  const ofCard = yield* service
    .send({
      account,
      method: "GET",
      params: { card: card_id },
      path: "/1/cards/{card}/checklists",
      query: { checkItems: "none", fields: "name" },
    })
    .pipe(service.as(Schema.Array(Named)));
  const found = ofCard.find((one) => one.id === id);
  yield* heldTo("checklist", id, found !== undefined, "not_found");
  yield* heldTo("checklist", id, found?.name === name);
});

/** Hands on its board, its date, and whose it is when Trello says so. */
export const isCheckItem = Effect.fnUntraced(function* isCheckItem(
  item: OnCard & { readonly id: string; readonly name: string }
) {
  const { account, card_id, id, name } = item;
  const card = yield* isCard(item);
  const found = yield* service
    .send({
      account,
      method: "GET",
      params: { card: card_id, item: id },
      path: "/1/cards/{card}/checkItem/{item}",
      query: { fields: "due,idMember,name" },
    })
    .pipe(
      service.as(
        Schema.Struct({
          ...Named.fields,
          due: Schema.optionalKey(Schema.NullOr(Schema.String)),
          idMember: Schema.optionalKey(Schema.NullOr(Schema.String)),
        })
      )
    );
  yield* heldTo("checklist item", id, found.name === name);
  return { due: found.due, idBoard: card.idBoard, idMember: found.idMember };
});

export const isAttachment = Effect.fnUntraced(function* isAttachment(
  attachment: OnCard & { readonly id: string; readonly name: string }
) {
  const { account, card_id, id, name } = attachment;
  yield* isCard(attachment);
  const found = yield* service
    .send({
      account,
      method: "GET",
      params: { attachment: id, card: card_id },
      path: "/1/cards/{card}/attachments/{attachment}",
      query: { fields: "name" },
    })
    .pipe(service.as(Named));
  yield* heldTo("attachment", id, found.name === name);
});

/** A Workspace by the name people call it; Trello's own `name` for it is a short one. */
export const isWorkspace = ({ account, id, name }: Approved) =>
  service
    .send({
      account,
      method: "GET",
      params: { workspace: id },
      path: "/1/organizations/{workspace}",
      query: { fields: "displayName" },
    })
    .pipe(
      service.as(
        Schema.Struct({ displayName: Schema.String, id: Schema.String })
      ),
      Effect.tap((found) =>
        heldTo("workspace", id, found.displayName === name)
      ),
      Effect.map((found) => found.id)
    );

/** Something asked for beside what came back; a field nobody asked about is left out. */
type Compared = Readonly<
  Record<
    string,
    readonly [
      asked: string | boolean | null | undefined,
      got: string | boolean | null | undefined,
    ]
  >
>;

/** A moment in one form, so that Trello's milliseconds are no difference. */
export const momentOf = (due: string | null | undefined) => {
  const ms = Date.parse(due ?? "");
  return Number.isNaN(ms) ? due : new Date(ms).toISOString();
};

/** Text as Trello may hand it back: without the blanks around it, its line ends either way. */
const plain = (value: string | boolean | null | undefined) =>
  String(value ?? "")
    .replaceAll("\r\n", "\n")
    .trim();

/** What Trello's answer shows otherwise than asked, by name. */
const differing = (compared: Compared) =>
  Object.entries(compared).flatMap(([field, [asked, got]]) =>
    asked === undefined || plain(asked) === plain(got) ? [] : [field]
  );

/**
 * Fails with NotAsAsked when Trello answered a change with something else than was asked. `did`
 * says whether the thing is new, so that nobody makes it again.
 */
export const asAsked = (
  what: What,
  id: string,
  compared: Compared,
  did: "changed" | "made" = "changed"
) => {
  const fields = differing(compared);
  return fields.length === 0
    ? Effect.void
    : Effect.fail(new NotAsAsked({ fields, id, made: did === "made", what }));
};

/** What an update replaced, when it replaced anything. */
export interface Before {
  readonly before?: Readonly<Record<string, Json>>;
}

/**
 * What an update answers. One that replaced something hands that back, also when Trello's answer is
 * not what was asked, which it then says beside it: a failure ends up in traces, so it could not
 * carry the old words, and they would be lost. One that replaced nothing fails with NotAsAsked.
 */
export const handedBack = <A extends object>(
  what: What,
  id: string,
  changed: A,
  { before }: Before,
  compared: Compared
): Effect.Effect<
  A & Before & { not_as_asked?: readonly string[] },
  NotAsAsked
> => {
  if (before === undefined) {
    return asAsked(what, id, compared).pipe(Effect.as(changed));
  }
  const not_as_asked = differing(compared);
  return Effect.succeed(
    not_as_asked.length === 0
      ? { ...changed, before }
      : { ...changed, before, not_as_asked }
  );
};

/** Where among its like a thing goes, when the call says: `, first`. */
export const placed = (pos: "top" | "bottom" | undefined) => {
  if (pos === undefined) {
    return "";
  }
  return pos === "top" ? ", first" : ", last";
};

/**
 * What a change replaces, as it is just before it, so that whoever asked can put it back;
 * nothing when it replaces none.
 */
export const wordsBefore = <K extends string, V extends Json, E, R>(
  changes: { readonly [Key in K]?: Json | undefined },
  keys: readonly K[],
  read: Effect.Effect<{ readonly [Key in K]: V }, E, R>
): Effect.Effect<{ before?: Record<string, V> }, E, R> => {
  const replaced = keys.filter((key) => changes[key] !== undefined);
  return replaced.length === 0
    ? Effect.succeed({})
    : read.pipe(
        Effect.map((now) => ({
          before: Object.fromEntries(replaced.map((key) => [key, now[key]])),
        }))
      );
};
