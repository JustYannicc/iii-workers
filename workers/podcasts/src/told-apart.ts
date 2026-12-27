// Whether a person who approves a deletion could tell the feed from another one, by the line they read.
import { deletion } from "./delete.contracts.ts";

/** The show's name in that line: whole, or its start where it was cut. */
const NAME =
  /podcast "(?<name>.*)(?:(?<cut>…" \([\d,]+ characters\))|") for good/su;

/** Words as a person tells them from others: by neither case nor spacing, nor how a quote or a dash is drawn. */
const asSeen = (words: string) =>
  words
    // As the line writes a quote and a line break inside a name.
    .replaceAll(String.raw`\"`, '"')
    .replaceAll(String.raw`\n`, " ")
    // Nor how a blank is written: one that is not the plain one stands by its number.
    .replaceAll(/\\u(?<number>[\da-f]{4})/gu, (written, number: string) =>
      /[\s\u2800]/u.test(String.fromCodePoint(Number.parseInt(number, 16)))
        ? " "
        : written
    )
    .replaceAll(/[‘’‛`´]/gu, "'")
    .replaceAll(/[“”„‟]/gu, '"')
    .replaceAll(/\p{Pd}/gu, "-")
    // After the quotes: it takes an acute accent that stands alone apart.
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[\s\u2800]+/gu, " ")
    .trim();

const nameRead = (title: string, private_now: boolean) => {
  const line = deletion.line({ id: "", private_now, title_now: title });
  const { cut, name } = NAME.exec(line)?.groups ?? {};
  // A line without the name shows nothing to tell it by.
  return {
    isCut: name === undefined || cut !== undefined,
    seen: asSeen(name ?? ""),
  };
};

/**
 * Whether two titles read the same there, both private or both public; of two that were cut, only the
 * starts were read.
 */
export const readAlike = (one: string, other: string, isPrivate: boolean) => {
  const a = nameRead(one, isPrivate);
  const b = nameRead(other, isPrivate);
  // Of a name that starts with a long address nothing is read, which is the start of no other.
  return a.isCut && b.isCut && a.seen !== "" && b.seen !== ""
    ? a.seen.startsWith(b.seen) || b.seen.startsWith(a.seen)
    : a.isCut === b.isCut && a.seen === b.seen;
};
