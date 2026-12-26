// Several lists as one, a page at a time. Pure.
import type { Item } from "../contracts/items-format.ts";
import type { ListInput } from "../contracts/items.ts";
import { cursorOf } from "./cursor.ts";
import type { Place } from "./cursor.ts";
import { isBefore, limitOf } from "./list-asked.ts";
import type { Row, Rows } from "./list-read.ts";

/** GitLab gives a time to the second. */
const second = (time: string) => time.slice(0, "2026-12-20T10:00:00".length);
const isFirst = (is: boolean) => (is ? -1 : 1);

export interface Page {
  readonly items: readonly Item[];
  readonly more: boolean;
  /** Where it ended; missing when it got nowhere. */
  readonly place: Place | undefined;
}

/** The place after these rows: the last one's time, and what was seen of its second. */
const placeAfter = (rows: readonly Row[], before: Place | undefined) => {
  const at = rows.at(-1)?.at;
  if (at === undefined) {
    return;
  }
  const same = rows.flatMap((row) =>
    second(row.at) === second(at) ? [row.id] : []
  );
  const seen =
    before !== undefined && second(before.at) === second(at) ? before.seen : [];
  return { at, question: before?.question ?? "", seen: [...seen, ...same] };
};

/**
 * The first of several lists as one, each item once, up to where one of them has more than it gave. A row
 * that can't be shown takes its place in the order all the same, so that it keeps no other one back.
 */
export const merged = (
  input: ListInput,
  place: Place | undefined,
  streams: readonly Rows[]
): Page => {
  const seen = new Set(place?.seen);
  const left = streams.map(({ more, rows }) => ({
    more,
    next: 0,
    rows: rows.filter(
      ({ at, id }) =>
        !seen.has(id) &&
        (place === undefined || !isBefore(input, second(at), second(place.at)))
    ),
  }));
  const picked = new Map<string, Item>();
  const passed: Row[] = [];
  const pageOf = (more: boolean): Page => ({
    items: [...picked.values()],
    more,
    place: placeAfter(passed, place),
  });
  while (!left.some(({ more, next, rows }) => more && next >= rows.length)) {
    const [first] = left
      .flatMap((list) => {
        const row = list.rows[list.next];
        return row === undefined ? [] : [{ list, row }];
      })
      .toSorted((a, b) =>
        // Of the same time in the order of the lists.
        a.row.at === b.row.at ? 0 : isFirst(isBefore(input, a.row.at, b.row.at))
      );
    if (first === undefined) {
      return pageOf(false);
    }
    const { list, row } = first;
    const { id, item } = row;
    const isNew = item !== undefined && !picked.has(id);
    if (isNew && picked.size === limitOf(input)) {
      break;
    }
    // Whose review is asked for is said by the account it is asked of.
    if (item !== undefined && (isNew || item.review?.wants_me === true)) {
      picked.set(id, item);
    }
    passed.push(row);
    list.next += 1;
  }
  return pageOf(true);
};

/** Where the page after this one goes on; undefined at the end. */
export const nextOf = (input: ListInput, { items, more, place }: Page) =>
  !more || items.length === 0 || place === undefined
    ? undefined
    : cursorOf(input, place.at, place.seen);
