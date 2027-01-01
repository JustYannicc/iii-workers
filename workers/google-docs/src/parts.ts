// How a document becomes the functions' answers: paragraphs with their indexes (and the table
// cell each sits in), tables, matches and counts, and content cut into parts no larger than a
// setting.
import { runInNewContext } from "node:vm";

import { UnexpectedAnswer } from "connect/service";
import { Effect, Predicate, Schema } from "effect";
import { bytesOf, fitting, MOST_BYTES } from "google-suite/answer-size";

import type { Element } from "./document.ts";
import { indexOf } from "./document.ts";
import { PatternTooSlow } from "./fields.ts";
import { service } from "./service.ts";

// Some fields have no cursor, such as the list of tables. Never hand on an answer a caller
// would drop whole, or ask it to read the same part again.
export const tooLarge = () =>
  new UnexpectedAnswer({
    reason:
      "The details that have to come with this part are too large for one answer.",
    service: service.service.name,
  });

export const bounded = <A>(answer: A) =>
  bytesOf(JSON.stringify(answer)) < MOST_BYTES
    ? Effect.succeed(answer)
    : Effect.fail(tooLarge());

const OBJECT = "￼";

/** Which cell of which table a paragraph sits in. */
export interface Cell {
  readonly table_start_index: number;
  readonly row: number;
  readonly column: number;
}

export interface Line {
  readonly start_index: number;
  readonly end_index: number;
  readonly style: string | null;
  readonly text: string;
  readonly cell: Cell | null;
}

/** Every paragraph of the body in order, tables' and tables of contents' included. */
export const linesOf = (
  elements: readonly Element[],
  cell: Cell | null = null
): Line[] =>
  elements.flatMap((element): Line[] => {
    if (element.paragraph !== undefined) {
      const text = (element.paragraph.elements ?? [])
        .map(
          (each) =>
            each.textRun?.content ??
            OBJECT.repeat(
              Math.max(0, (each.endIndex ?? 0) - (each.startIndex ?? 0))
            )
        )
        .join("");
      return [
        {
          cell,
          end_index: element.endIndex ?? 0,
          start_index: element.startIndex ?? 0,
          style: element.paragraph.paragraphStyle?.namedStyleType ?? null,
          text,
        },
      ];
    }
    if (element.table !== undefined) {
      const table_start_index = element.startIndex ?? 0;
      return (element.table.tableRows ?? []).flatMap((each, row) =>
        (each.tableCells ?? []).flatMap((inner, column) =>
          linesOf(inner.content ?? [], { column, row, table_start_index })
        )
      );
    }
    return linesOf(element.tableOfContents?.content ?? [], cell);
  });

/** The body's tables, outermost ones, with where they start and their size. */
export const tablesOf = (elements: readonly Element[]) =>
  elements.flatMap((element) =>
    element.table === undefined
      ? []
      : [
          {
            columns: element.table.columns ?? 0,
            end_index: element.endIndex ?? 0,
            rows: element.table.rows ?? 0,
            start_index: element.startIndex ?? 0,
          },
        ]
  );

// A pattern a caller wrote can take exponential time on some text; it runs in a context of its
// own that is stopped after this long.
const MOST_PATTERN_MS = 500;

// Run inside that context: every match of the pattern in every paragraph, as [paragraph, index,
// text], until `most` matches or `mostChars` characters of matched text.
const SEARCH = `
const found = [];
let chars = 0;
let cut = false;
search: for (let line = 0; line < texts.length; line += 1) {
  for (const hit of texts[line].matchAll(new RegExp(source, flags))) {
    if (hit[0] !== "") {
      if (found.length === most || chars + hit[0].length > mostChars) {
        cut = true;
        break search;
      }
      chars += hit[0].length;
      found.push([line, hit.index, hit[0]]);
    }
  }
}
({ cut, found });
`;

/**
 * Where `source` matches, paragraph by paragraph: at most `most` matches and `mostChars` characters
 * of matched text, and whether there were more. A pattern that runs out of time is PatternTooSlow.
 */
export const findIn = (
  lines: readonly Line[],
  pattern: { readonly source: string; readonly flags: string },
  limits: { readonly most: number; readonly mostChars: number }
) =>
  Effect.try({
    // Only running out of time is the pattern's fault; anything else is a fault here.
    catch: (error) => {
      if (
        Predicate.hasProperty(error, "code") &&
        error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT"
      ) {
        return new PatternTooSlow({ milliseconds: MOST_PATTERN_MS });
      }
      throw error;
    },
    try: () =>
      runInNewContext(
        SEARCH,
        {
          flags: pattern.flags,
          most: limits.most,
          mostChars: limits.mostChars,
          source: pattern.source,
          texts: lines.map((line) => line.text),
        },
        { timeout: MOST_PATTERN_MS }
      ) as unknown,
  }).pipe(
    Effect.map((result) => {
      const { cut, found } = Schema.decodeUnknownSync(Searched)(result);
      return {
        cut,
        matches: found.map(([line, index, text]) => {
          const start = (lines[line]?.start_index ?? 0) + index;
          return { end_index: start + text.length, start_index: start, text };
        }),
      };
    })
  );

const Searched = Schema.Struct({
  cut: Schema.Boolean,
  found: Schema.Array(Schema.Tuple([Schema.Int, Schema.Int, Schema.String])),
});

/** Characters as a person sees them: an emoji or an accented letter is one. */
const charactersOf = (text: string) =>
  [...new Intl.Segmenter().segment(text)].length;

/** Words and characters as Tools > Word count counts them in the body, things that are not text left out. */
export const countOf = (lines: readonly Line[]) => {
  const all = lines.map((line) => line.text).join("");
  // An image or a chip separates words but is not a character.
  const words = all
    .replaceAll(OBJECT, " ")
    .split(/\s+/u)
    .filter((word) => word !== "").length;
  const text = all.replaceAll(OBJECT, "").replaceAll("\n", "");
  return {
    characters: charactersOf(text),
    characters_excluding_spaces: charactersOf(text.replaceAll(/\s/gu, "")),
    paragraphs: lines.filter((line) => line.text.trim() !== "").length,
    words,
  };
};

/**
 * The paragraphs from `from` on, and where to read on: at most `most` characters of text, and as many as
 * an answer holds beside the `around` bytes of what else is in it. A paragraph that `from` falls inside,
 * or that a limit cuts, is given from or up to that index.
 */
export const paragraphsFrom = (
  lines: readonly Line[],
  from: number,
  most: number,
  around = 0
) => {
  const paragraphs: Line[] = [];
  let used = 0;
  let bytes = MOST_BYTES - around;
  for (const line of lines) {
    if (line.end_index > from) {
      const start = Math.max(line.start_index, from);
      const text = line.text.slice(start - line.start_index);
      const beside =
        bytesOf(JSON.stringify({ ...line, start_index: start, text: "" })) + 1;
      const room = fitting(text, most - used, bytes - beside);
      if (text.length > room) {
        if (room > 0) {
          paragraphs.push({
            ...line,
            end_index: start + room,
            start_index: start,
            text: text.slice(0, room),
          });
        }
        return { next_index: start + room, paragraphs };
      }
      paragraphs.push({ ...line, start_index: start, text });
      used += text.length;
      bytes -= beside + bytesOf(JSON.stringify(text));
    }
  }
  return { next_index: null, paragraphs };
};

/**
 * The body's elements from `from` on, as Google gave them, at most `most` bytes of JSON,
 * and where to read on. An element larger than `most` alone is replaced by a note of where it is.
 */
export const contentFrom = (
  content: readonly unknown[],
  from: number,
  most: number
) => {
  const out: unknown[] = [];
  // The array's brackets; each element adds its own length and a comma.
  let used = 2;
  for (const element of content) {
    const startIndex = indexOf(element, "startIndex");
    const endIndex = indexOf(element, "endIndex");
    if (endIndex > from) {
      const size = bytesOf(JSON.stringify(element));
      // Alone in an answer it would need the array's brackets as well.
      const carried =
        size + 2 > most
          ? {
              endIndex,
              omitted:
                "too large for one answer: read its text with google-docs::documents::text",
              startIndex,
            }
          : element;
      const carriedSize =
        (carried === element ? size : bytesOf(JSON.stringify(carried))) + 1;
      if (used + carriedSize > most && out.length > 0) {
        return { content: out, next_index: startIndex };
      }
      out.push(carried);
      used += carriedSize;
    }
  }
  return { content: out, next_index: null };
};

/** The first items whose JSON together stays within `most` bytes, and whether any were left. */
export const within = <A>(items: readonly A[], most: number) => {
  const kept: A[] = [];
  let used = 2;
  for (const item of items) {
    used += bytesOf(JSON.stringify(item)) + 1;
    if (used > most) {
      return { cut: true, kept };
    }
    kept.push(item);
  }
  return { cut: false, kept };
};
