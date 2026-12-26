// Several lines of a diff as GitLab names them: by the first and the last, each with its numbers and its
// line code. That code counts lines no comment names (an added line's number in the old file), so the diff
// is read for it. https://docs.gitlab.com/api/discussions/#line-code
import { createHash } from "node:crypto";

import type { Start } from "./contracts/on-line.ts";

/** A line of a diff, with where both files stand at it. */
interface DiffLine {
  /** Which of the diff's parts it is in. */
  readonly hunk: number;
  readonly new_line: number;
  readonly old_line: number;
  readonly type: "new" | "old" | undefined;
}

const HUNK = /^@@ -(?<old>\d+)(?:,\d+)? \+(?<fresh>\d+)(?:,\d+)? @@/u;
const TYPES = new Map<string, DiffLine["type"]>([
  ["+", "new"],
  ["-", "old"],
  [" ", undefined],
]);

/** The lines of one file's unified diff. */
export const linesOf = (diff: string): readonly DiffLine[] => {
  const lines: DiffLine[] = [];
  let hunk = 0;
  let old_line = 0;
  let new_line = 0;
  for (const text of diff.split("\n")) {
    const begins = HUNK.exec(text)?.groups;
    if (begins !== undefined) {
      hunk += 1;
      old_line = Number(begins.old);
      new_line = Number(begins.fresh);
    } else if (hunk > 0 && TYPES.has(text.charAt(0))) {
      const type = TYPES.get(text.charAt(0));
      lines.push({ hunk, new_line, old_line, type });
      old_line += type === "new" ? 0 : 1;
      new_line += type === "old" ? 0 : 1;
    }
  }
  return lines;
};

/** An added line has its new number alone, a removed one its old, an unchanged one both. */
const typeOf = ({ new_line, old_line }: Start) => {
  if (old_line === undefined) {
    return "new";
  }
  return new_line === undefined ? "old" : undefined;
};
const find = (lines: readonly DiffLine[], asked: Start) =>
  lines.find(
    (line) =>
      line.type === typeOf(asked) &&
      (asked.new_line ?? line.new_line) === line.new_line &&
      (asked.old_line ?? line.old_line) === line.old_line
  );

/** Whether the diff shows this line. */
export const hasLine = (diff: string, asked: Start) =>
  find(linesOf(diff), asked) !== undefined;

/** The first or the last of several lines, as GitLab takes it. */
interface RangeEnd extends Start {
  readonly line_code?: string;
  readonly type?: "new" | "old";
}
export interface Range {
  readonly end: RangeEnd;
  readonly start: RangeEnd;
}
interface Lines {
  readonly end: Start;
  readonly start: Start;
}

const named = (
  path: string,
  { new_line, old_line, type }: DiffLine
): RangeEnd => ({
  line_code: `${createHash("sha1").update(path).digest("hex")}_${old_line}_${new_line}`,
  ...(type !== undefined && { type }),
  ...(type !== "old" && { new_line }),
  ...(type !== "new" && { old_line }),
});

const unnamed = (line: Start): RangeEnd => {
  const type = typeOf(line);
  return { ...line, ...(type !== undefined && { type }) };
};
/** The same without the line codes, which GitLab does not require, where it does not show the diff. */
export const rangeUnread = ({ end, start }: Lines): Range => ({
  end: unnamed(end),
  start: unnamed(start),
});

/** From the first line to the last as GitLab takes them, or why it cannot be said. */
export const rangeIn = (
  diff: string,
  path: string,
  { end, start }: Lines
): Range | string => {
  const lines = linesOf(diff);
  const first = find(lines, start);
  const last = find(lines, end);
  if (first === undefined || last === undefined) {
    return `that diff does not show the ${first === undefined ? "first" : "last"} of these lines.`;
  }
  if (first.hunk !== last.hunk) {
    return "the lines are in two parts of the diff, and a comment goes on lines of one.";
  }
  return lines.indexOf(first) > lines.indexOf(last)
    ? "the first of these lines stands after the last in that diff."
    : { end: named(path, last), start: named(path, first) };
};
