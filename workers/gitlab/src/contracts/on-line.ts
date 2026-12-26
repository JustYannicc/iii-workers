// A line of a diff as a page names it, the same for every service that has merge requests, and as the
// other fields of a comment here name it.
import { Schema } from "effect";

import { closed } from "./asking.ts";
import { FilePath, Iid, optional, Sha } from "./shapes.ts";

export const Line = Schema.Struct({
  head_sha: Sha.annotate({
    description: "The head commit of the diff the line was read in, whole.",
  }),
  new_line: optional(
    Iid,
    "The line in the new version of the file: for an added line alone, for an unchanged one with old_line."
  ),
  old_line: optional(
    Iid,
    "The line in the old version of the file: for a removed line alone, for an unchanged one with new_line."
  ),
  old_path: optional(FilePath, "For a renamed file: its path before."),
  outdated: optional(
    Schema.Boolean,
    "As a thread that was read says it. true is refused: its numbers belong to another diff."
  ),
  path: FilePath,
  start_new_line: optional(
    Iid,
    "For several lines: the first, as new_line says one. It has to stand in the same part of the diff as the last."
  ),
  start_old_line: optional(
    Iid,
    "For several lines: the first, as old_line says one."
  ),
  version: optional(
    Schema.String.check(Schema.isPattern(/^[1-9]\d{0,14}$/u)),
    "Which version of the diff the line was read in, as it came with it."
  ),
});
/** The same as an input that names any other field it is given. */
export const OnLine = closed(Line);
export type LineSeen = typeof Line.Type;

/** The first of several lines. */
export interface Start {
  readonly new_line?: number;
  readonly old_line?: number;
}

/** A place on a diff in the fields a comment takes one by one. */
export interface PlaceFields {
  readonly line?: number;
  readonly old_line?: number;
  readonly old_path?: string;
  readonly path?: string;
  readonly sha?: string;
  readonly start?: Start;
  readonly version?: number;
}

const startOf = ({ start_new_line, start_old_line }: LineSeen): Start => ({
  ...(start_new_line !== undefined && { new_line: start_new_line }),
  ...(start_old_line !== undefined && { old_line: start_old_line }),
});

/** The same place in the fields a comment takes one by one; nothing for a comment on no line. */
export const placeIn = (on: LineSeen | undefined): PlaceFields => {
  if (on === undefined) {
    return {};
  }
  const start = startOf(on);
  return {
    path: on.path,
    sha: on.head_sha,
    ...(on.new_line !== undefined && { line: on.new_line }),
    ...(on.old_line !== undefined && { old_line: on.old_line }),
    ...(on.old_path !== undefined && { old_path: on.old_path }),
    ...(on.version !== undefined && { version: Number(on.version) }),
    ...(Object.keys(start).length > 0 && { start }),
  };
};

const isAfter = (start: number | undefined, end: number | undefined) =>
  start !== undefined && end !== undefined && start > end;

/** Why a comment cannot go there, whatever GitLab has. */
export const wrongLine = (on: LineSeen | undefined) => {
  if (on === undefined) {
    return;
  }
  if (on.outdated === true) {
    return "on is of a thread whose lines are gone, so its numbers belong to another diff: take the line from the diff as it is now";
  }
  if (on.new_line === undefined && on.old_line === undefined) {
    return "on needs new_line, old_line or both";
  }
  return isAfter(on.start_new_line, on.new_line) ||
    isAfter(on.start_old_line, on.old_line)
    ? "on starts after the line it ends on"
    : undefined;
};

/** Which line it begins on, as the person reads it: `18`, or `18 before` where it is gone since. */
export const numbered = ({ new_line, old_line }: Start) =>
  new_line === undefined ? `${old_line ?? ""} before` : String(new_line);
