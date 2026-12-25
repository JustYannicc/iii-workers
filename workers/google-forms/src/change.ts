// What a batch of Google's requests would change on a form as it is now, before anything is sent:
// which item each names, what it replaces, and whether it can be done without losing what nothing
// could put back. Google applies a batch in order, so each request is held against the items as the
// ones before it leave them.
import { Effect, Schema } from "effect";

import { asksOf } from "./api.ts";
import { AsksFirst, ASKING, CannotChange } from "./asks.ts";
import type {
  Before,
  ChangedItem,
  NamedRequest,
  Request,
} from "./contracts/requests.ts";
import {
  canGiveBack,
  CHANGEABLE,
  HAVE_RULES,
  namedIn,
  otherKind,
  QUESTION,
  sectionsLedTo,
} from "./contracts/requests.ts";
import type { GoogleForm, ItemNow } from "./google.ts";

type Json = typeof Schema.Json.Type;

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isList = Schema.is(Schema.Array(Schema.Json));
const fieldsOf = (value: Json): ItemNow => (isObject(value) ? value : {});

/** The value at a path of field names; null when Google left it out, as it does an empty one. */
export const valueAt = (from: Json, path: string) => {
  let value = from;
  for (const field of path.split(".")) {
    value = isObject(value) ? (value[field] ?? null) : null;
  }
  return value;
};

/** `into` with the value at a path of field names, or without it when the value is null. */
const withValue = (
  into: Json,
  [field = "", ...rest]: readonly string[],
  value: Json
): ItemNow => {
  const now = fieldsOf(into);
  const next =
    rest.length === 0 ? value : withValue(now[field] ?? null, rest, value);
  return Object.fromEntries([
    ...Object.entries(now).filter(([name]) => name !== field),
    ...(next === null ? [] : [[field, next] as const]),
  ]);
};

/** What Google leaves out of an answer because it is zero or empty, and a request has to have. */
const ZEROS = new Map<string, ItemNow>([
  [`${QUESTION}choiceQuestion`, { options: [] }],
  [`${QUESTION}grading`, { pointValue: 0 }],
  [`${QUESTION}scaleQuestion`, { low: 0 }],
]);
const PARTS_OF_GRADING = new Map<string, ItemNow>([
  ["correctAnswers", { answers: [] }],
  ["generalFeedback", { text: "" }],
  ["whenRight", { text: "" }],
  ["whenWrong", { text: "" }],
]);
const NOT_SO = new Set([`${QUESTION}required`, "quizSettings.isQuiz"]);

/** A value as a request takes it, with the zeros Google leaves out; null for one that is not there. */
const givable = (from: Json, field: string): Json => {
  const value = valueAt(from, field);
  if (isObject(value)) {
    const zeros = field === `${QUESTION}grading` ? PARTS_OF_GRADING : undefined;
    return Object.fromEntries(
      Object.entries({ ...ZEROS.get(field), ...fieldsOf(value) }).map(
        ([part, each]) => [
          part,
          isObject(each) ? { ...zeros?.get(part), ...fieldsOf(each) } : each,
        ]
      )
    );
  }
  return value === null && NOT_SO.has(field) ? false : value;
};

/** What these fields are now, in the shape an update of them takes. */
export const masked = (from: Json, fields: readonly string[]) => {
  let values: ItemNow = {};
  for (const field of fields) {
    values = withValue(values, field.split("."), givable(from, field));
  }
  return { updateMask: fields.join(","), values };
};

/** The same thing with every field a mask names as `changes` has it. */
const changedBy = (from: Json, changes: Json, fields: readonly string[]) => {
  let next = fieldsOf(from);
  for (const field of fields) {
    next = withValue(next, field.split("."), valueAt(changes, field));
  }
  return next;
};

/** What a request finds, as the requests before it leave the form. */
interface Found {
  /** Why a draft does not get it without the person's approval, if it does not. */
  readonly asks?:
    | "answer_rule"
    | "leads_there"
    | "other_question"
    | "text_format"
    | undefined;
  readonly before: Before;
  /** The item it names, if it names one that is there. */
  readonly item?: ItemNow;
}

/** Whether a field says what is asked, of which a question has one: choices, a text, a date. */
const isAsked = (field: string) =>
  field.startsWith(QUESTION) && field.endsWith("Question");

/** The field that says what an item's question asks now; none for what is no question. */
const askedNow = (item: ItemNow) =>
  Object.keys(valueAt(item, "questionItem.question") ?? {})
    .map((field) => `${QUESTION}${field}`)
    .filter(isAsked);

/** Why a field of an item cannot be replaced, if it cannot. */
const refusal = (item: ItemNow, field: string) => {
  const [part = ""] = field.split(".");
  if (part !== field && valueAt(item, part) === null) {
    return "other_kind" as const;
  }
  const now = isAsked(field) ? askedNow(item) : [];
  if (now.includes(`${QUESTION}fileUploadQuestion`)) {
    return "file_upload" as const;
  }
  // Google gives an image only as a link that ends, never as something to put back.
  const options = now.flatMap((each) => {
    const all = valueAt(item, `${each}.options`);
    return isList(all) ? all : [];
  });
  return options.some((option) => valueAt(option, "image") !== null)
    ? ("option_images" as const)
    : undefined;
};

const isText = Schema.is(Schema.String);
const idOf = ({ itemId = null }: ItemNow) => (isText(itemId) ? itemId : null);

/** What the requests of a batch so far wrote themselves: nothing of it can be lost. */
interface Own {
  readonly fields: ReadonlySet<string>;
  /** Whether the batch added the item itself. */
  readonly isAdded: boolean;
}
const NOTHING_OWN: Own = { fields: new Set(), isAdded: false };

/** Whether one of these fields is a text there now: only titles and descriptions have formatting. */
const isTextThere = (from: Json, fields: readonly string[]) =>
  ["title", "description"].some(
    (field) =>
      fields.includes(field) &&
      valueAt(from, field) !== null &&
      valueAt(from, field) !== ""
  );

/**
 * Why a draft does not get an update of an item without the person's approval, if it does not. What
 * Google's API does not show counts as there: nobody could hand it back.
 * https://support.google.com/docs/answer/3378864
 * https://support.google.com/docs/answer/12262228
 */
const asksFor = (
  item: ItemNow,
  changes: ChangedItem,
  mask: string,
  own: Own
) => {
  if (own.isAdded) {
    return;
  }
  const fields = namedIn(mask).filter((field) => !own.fields.has(field));
  const kind = asksOf(item);
  if (otherKind(changes, kind) !== undefined) {
    return "other_question" as const;
  }
  if (fields.some(isAsked) && kind !== null && HAVE_RULES.has(kind)) {
    return "answer_rule" as const;
  }
  return isTextThere(item, fields) ? ("text_format" as const) : undefined;
};

/** What an update of an item replaces, and the item after it. */
const update = (
  item: ItemNow,
  changes: ChangedItem,
  mask: string,
  own: Own
) => {
  const fields = namedIn(mask);
  const asked = fields.filter(isAsked);
  const now = asked.length === 0 ? [] : askedNow(item);
  // What a question asks is one of several fields, and Google does not say what becomes of its
  // grading when that changes: both come back with it.
  const grading = `${QUESTION}grading`;
  const isGraded = now.length > 0 && valueAt(item, grading) !== null;
  // The new kind had no value, and goes when the old one is given back, so it is not named. Where
  // the old one is not known it stays named, so that what is left is refused, not half undone.
  const isKnown =
    now.length > 0 && now.every((field) => CHANGEABLE.includes(field));
  const kept = fields.filter((field) => !(isKnown && isAsked(field)));
  const all = new Set([...kept, ...now, ...(isGraded ? [grading] : [])]);
  const { updateMask, values } = masked(
    item,
    CHANGEABLE.filter((field) => all.has(field))
  );
  return {
    after: changedBy(item, changes, [...new Set([...fields, ...now])]),
    asks: asksFor(item, changes, mask, own),
    before: { item: values, item_id: idOf(item), updateMask },
  };
};

/** The form as the requests so far leave it. */
interface Now {
  info: Json;
  items: readonly ItemNow[];
  /** What the batch wrote itself of the form's own texts, and of each item as it is now. */
  readonly ownInfo: Set<string>;
  readonly ownItems: Map<ItemNow, Own>;
  settings: Json;
}

const itemAt = (now: Now, index: number, request: number) => {
  const item = now.items[index];
  return item === undefined
    ? Effect.fail(new CannotChange({ reason: "no_item", request }))
    : Effect.succeed(item);
};

const findOne = Effect.fnUntraced(function* findOne(
  now: Now,
  request: Request | NamedRequest,
  at: number
) {
  if ("createItem" in request) {
    const { item, location } = request.createItem;
    // Its own object, since a caller may add the same item twice.
    const added = { ...item };
    now.ownItems.set(added, { fields: new Set(), isAdded: true });
    now.items = now.items.toSpliced(location.index, 0, added);
    return { before: null };
  }
  if ("moveItem" in request) {
    const { newLocation, originalLocation } = request.moveItem;
    const { index } = originalLocation;
    const item = yield* itemAt(now, index, at);
    const item_id = idOf(item);
    // Google does not say whether choices still lead to a section that has moved.
    const isLedTo = now.items
      .flatMap(sectionsLedTo)
      .some((section) => section === item_id);
    now.items = now.items
      .toSpliced(index, 1)
      .toSpliced(newLocation.index, 0, item);
    return {
      asks: isLedTo ? ("leads_there" as const) : undefined,
      before: { index, item_id },
      item,
    };
  }
  if ("updateItem" in request) {
    const { item: changes, location, updateMask } = request.updateItem;
    const item = yield* itemAt(now, location.index, at);
    const reason = namedIn(updateMask)
      .map((field) => refusal(item, field))
      .find((each) => each !== undefined);
    if (reason !== undefined) {
      return yield* new CannotChange({ reason, request: at });
    }
    const own = now.ownItems.get(item) ?? NOTHING_OWN;
    const { after, asks, before } = update(item, changes, updateMask, own);
    now.ownItems.set(after, {
      ...own,
      fields: new Set([...own.fields, ...namedIn(updateMask)]),
    });
    now.items = now.items.with(location.index, after);
    return { asks, before, item };
  }
  if ("updateFormInfo" in request) {
    const { info, updateMask } = request.updateFormInfo;
    const fields = namedIn(updateMask);
    const { values, ...mask } = masked(now.info, fields);
    const asks = isTextThere(
      now.info,
      fields.filter((field) => !now.ownInfo.has(field))
    )
      ? ("text_format" as const)
      : undefined;
    for (const field of fields) {
      now.ownInfo.add(field);
    }
    now.info = changedBy(now.info, info, fields);
    return { asks, before: { info: values, ...mask } };
  }
  if ("updateSettings" in request) {
    const { settings, updateMask } = request.updateSettings;
    const fields = namedIn(updateMask);
    const { values, ...mask } = masked(now.settings, fields);
    now.settings = changedBy(now.settings, settings, fields);
    return { before: { settings: values, ...mask } };
  }
  const { index } = request.deleteItem.location;
  const item = yield* itemAt(now, index, at);
  now.items = now.items.toSpliced(index, 1);
  return { before: null, item };
});

/** What every request finds and replaces, in order; the first that cannot be done fails. */
export const foundBy = (
  form: GoogleForm,
  requests: readonly (Request | NamedRequest)[]
): Effect.Effect<readonly Found[], CannotChange> =>
  Effect.suspend(() => {
    const now: Now = {
      info: form.info,
      items: form.items ?? [],
      ownInfo: new Set(),
      ownItems: new Map(),
      settings: form.settings ?? null,
    };
    return Effect.gen(function* inOrder() {
      const found: Found[] = [];
      for (const [at, request] of requests.entries()) {
        found.push(yield* findOne(now, request, at));
      }
      return found;
    });
  });

/** Whether an image's address is anywhere in a request. */
const hasImage = (value: Json): boolean => {
  if (isList(value)) {
    return value.some(hasImage);
  }
  return (
    isObject(value) &&
    ("sourceUri" in value || Object.values(value).some(hasImage))
  );
};

/** Whether a request turns a quiz off, which deletes every question's grading. */
const turnsQuizOff = (request: Request) =>
  "updateSettings" in request &&
  request.updateSettings.settings.quizSettings?.isQuiz === false;

/** Fails with AsksFirst for what no form gets without the person's approval, published or not. */
export const asksOnAnyForm = (requests: readonly Request[]) => {
  if (requests.some((request) => "deleteItem" in request)) {
    return Effect.fail(
      new AsksFirst({ function_id: ASKING.delete, reason: "deletes_item" })
    );
  }
  if (requests.some(turnsQuizOff)) {
    return Effect.fail(
      new AsksFirst({ function_id: ASKING.change, reason: "quiz_off" })
    );
  }
  return requests.some((request) => hasImage(request))
    ? Effect.fail(
        new AsksFirst({ function_id: ASKING.change, reason: "image_address" })
      )
    : Effect.void;
};

/** Fails with AsksFirst when a draft would lose something that `before` could not bring back. */
export const canBeUndone = (found: readonly Found[]) => {
  const asks = found.find((each) => each.asks !== undefined)?.asks;
  const reason =
    asks ??
    (found.every(({ before }) => canGiveBack(before))
      ? undefined
      : ("no_way_back" as const));
  return reason === undefined
    ? Effect.void
    : Effect.fail(new AsksFirst({ function_id: ASKING.change, reason }));
};
