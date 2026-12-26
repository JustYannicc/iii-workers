// Where on a diff a comment goes, as GitLab takes it: the commits of the version the line was read in,
// the paths, the line, and for several lines the first and the last.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { isString } from "effect/Predicate";

import { Diff, LineNotPlaced } from "./contracts.ts";
import type { Start } from "./contracts/on-line.ts";
import type { Pinned } from "./heads.ts";
import { hasLine, rangeIn, rangeUnread } from "./line-range.ts";
import type { Position } from "./posted.ts";
import { below, get, mrAt } from "./requests.ts";
import type { Which } from "./requests.ts";

/** A place on a diff, in the fields a comment takes one by one. */
export interface Place {
  readonly line?: number | undefined;
  readonly old_line?: number | undefined;
  readonly old_path?: string | undefined;
  readonly path: string;
  readonly sha?: string | undefined;
  readonly start?: Start | undefined;
  readonly version?: number | undefined;
}

/**
 * Whether its line, or its first one, has its number in the new file alone. Only then does the head say
 * enough: a head can have several versions of the diff, which number the old file's lines differently.
 */
export const isAddedAt = ({
  old_line,
  start,
}: Pick<Place, "old_line" | "start">) =>
  old_line === undefined && start?.old_line === undefined;

const Diffs = Schema.Struct({ diffs: Schema.Array(Diff) });
export type Files = readonly Diff[] | undefined;

/** The files of the version of the diff it is pinned to; undefined when that is more than connect hands on. */
export const filesOf = ({ account, iid, project }: Which, { id = 0 }: Pinned) =>
  get(
    account,
    below(mrAt(project, iid), "/versions/{version}", { version: id }),
    Diffs
  ).pipe(
    Effect.map(({ diffs }) => diffs),
    Effect.catchTag("AnswerTooLarge", () => Effect.succeed(undefined))
  );

/**
 * Whether GitLab gives the file's lines. An older one leaves the text of a large file empty without saying
 * why, as it does of one that was only renamed.
 */
const isShown = ({ collapsed, diff, too_large }: Diff) =>
  diff !== "" && collapsed !== true && too_large !== true;

const fileAt = (files: Files, path: string) =>
  files?.find(({ new_path }) => new_path === path);

const NO_FILE = "that diff does not have the file.";

/** The lines from the first to the last, or why that is no place; none for a comment on one line. */
const rangeOf = ({ line, old_line, path, start }: Place, files: Files) => {
  if (start === undefined) {
    return;
  }
  const lines = { end: given({ new_line: line, old_line }), start };
  const file = fileAt(files, path);
  if (file === undefined) {
    return files === undefined ? rangeUnread(lines) : NO_FILE;
  }
  return isShown(file) ? rangeIn(file.diff, path, lines) : rangeUnread(lines);
};

/**
 * Why a line that was added or removed is not in the diff; undefined when it is, or when only GitLab can
 * tell: of an unchanged line, which may stand outside the parts a diff shows, and of a file it does not show.
 */
const whyMissing = ({ line, old_line, path }: Place, files: Files) => {
  if (
    files === undefined ||
    (line === undefined) === (old_line === undefined)
  ) {
    return;
  }
  const file = fileAt(files, path);
  if (file === undefined) {
    return NO_FILE;
  }
  return isShown(file) &&
    !hasLine(file.diff, given({ new_line: line, old_line }))
    ? `that diff has no ${line === undefined ? `removed line ${old_line}` : `added line ${line}`} there. An unchanged line takes both of its numbers.`
    : undefined;
};

/**
 * The place on the diff it is pinned to. `files` are that diff's: with them a line that is not there
 * fails, and without them only GitLab says so.
 */
export const positionOf = Effect.fnUntraced(function* positionOf(
  place: Place,
  pinned: Pinned,
  files: Files
) {
  const { line, old_line, old_path, path, sha, version } = place;
  const range = rangeOf(place, files);
  const reason = isString(range) ? range : whyMissing(place, files);
  if (reason !== undefined) {
    return yield* new LineNotPlaced({
      ...given({ sha, version }),
      head_sha: pinned.newest,
      reason,
    });
  }
  const position: Position & { readonly position_type: "text" } = {
    ...pinned.refs,
    ...given({
      line_range: isString(range) ? undefined : range,
      new_line: line,
      old_line,
    }),
    new_path: path,
    // What the file was called before GitLab says itself, where its diff was read.
    old_path: fileAt(files, path)?.old_path ?? old_path ?? path,
    position_type: "text",
  };
  return position;
});
