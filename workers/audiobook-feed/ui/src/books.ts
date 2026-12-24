// The books as the page lists them: found by title or author, in order, and said in words.
import type { ListedEntry } from "../../src/contracts.ts";

export type Listed = ListedEntry;

export const ORDERS = [
  { label: "Newest first", value: "newest" },
  { label: "Title", value: "title" },
] as const;
export type Order = (typeof ORDERS)[number]["value"];

/** Without case or accents, so "cafe" finds "Café". */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** When a book joined; a copy not there yet counts from its last try, one taken out comes last. */
const joined = ({ book, status, tried_at }: Listed) =>
  status === "skipped" ? "" : (book?.added_at ?? tried_at ?? "");

/** The books whose title or authors hold every word of `search`, in `order`. */
export const arranged = (
  all: readonly Listed[],
  search: string,
  order: Order
): readonly Listed[] => {
  const words = plain(search).split(/\s+/u).filter(Boolean);
  return all
    .filter((each) => {
      const text = plain([each.title, ...(each.book?.authors ?? [])].join(" "));
      return words.every((word) => text.includes(word));
    })
    .toSorted(
      (a, b) =>
        (order === "newest" ? joined(b).localeCompare(joined(a)) : 0) ||
        a.title.localeCompare(b.title)
    );
};

/** A book's length: its files' together, else where its last chapter ends; undefined if unknown. */
export const lengthOf = ({ book }: Listed): number | undefined => {
  if (book === undefined) {
    return undefined;
  }
  let total = 0;
  for (const { duration_ms } of book.files) {
    if (duration_ms === undefined) {
      const last = book.chapters.at(-1);
      return last === undefined ? undefined : last.start_ms + last.length_ms;
    }
    total += duration_ms;
  }
  return total;
};

const MINUTE = 60_000;

const lengthText = (ms: number) => {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours > 0 ? `${hours} h` : "", rest > 0 ? `${rest} min` : ""]
    .filter(Boolean)
    .join(" ");
};

/** Chapters inside a book in one file; a book in parts has a file for each. */
const chaptersOf = ({ book }: Listed) =>
  book === undefined ? 0 : book.chapters.length || book.files.length;

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** When a book joined, in words; nothing for a date that cannot be read, which would throw. */
const addedText = (added: string) => {
  const at = Date.parse(added);
  return Number.isNaN(at) ? "" : `Added ${day.format(at)}`;
};

/** What is known of a book besides its title, in one line. */
export const detailsOf = (each: Listed): string => {
  const chapters = chaptersOf(each);
  const length = lengthOf(each);
  return [
    each.book?.authors.join(", "),
    chapters === 0
      ? ""
      : `${chapters} ${chapters === 1 ? "chapter" : "chapters"}`,
    length === undefined ? "" : lengthText(length),
    each.book === undefined ? "" : addedText(each.book.added_at),
  ]
    .filter(Boolean)
    .join(" · ");
};

/** How each state is said, and in which tone. */
export const STATUS = {
  copying: { label: "Copying", tone: "info" },
  failed: { label: "Failed", tone: "bad" },
  ready: { label: "Ready", tone: "good" },
  skipped: { label: "Taken out", tone: "neutral" },
} as const;
