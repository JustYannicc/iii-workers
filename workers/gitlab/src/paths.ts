// A path of GitLab's REST API as its segments, and how GitLab names a project or a group in one.
// Only a path's one canonical form is read here: every segment decoded once and encoded again is
// what came in. So nothing is spelled twice (a letter or a line end behind a %), and what is judged,
// and shown to the person, is what GitLab reads. Pure.
import { API } from "./service.ts";

const PREFIX = `${API}/`;

/** A segment decoded once, or nothing for a % that begins no character. */
const decoded = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return "";
  }
};

const isPlain = (text: string) =>
  text !== "" && text !== "." && text !== ".." && !/\p{Cc}/u.test(text);

/** The path's segments below /api/v4, decoded; undefined when it is not in its canonical form. */
export const segmentsOf = (path: string): readonly string[] | undefined => {
  if (!path.startsWith(PREFIX)) {
    return undefined;
  }
  const segments: string[] = [];
  for (const segment of path.slice(PREFIX.length).split("/")) {
    const text = decoded(segment);
    if (!isPlain(text) || encodeURIComponent(text) !== segment) {
      return undefined;
    }
    segments.push(text);
  }
  return segments;
};

const PART = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/u;
const NO_ENDING = /(?:\.git|\.atom|\.)$/iu;
const DIGITS = /^\d+$/u;

/** The parts of a path by GitLab's own rules for names (lib/gitlab/path_regex.rb), on one line. */
const isNamePath = (value: string) =>
  value.split("/").every((part) => PART.test(part) && !NO_ENDING.test(part));

/** A project by its full path: `group/project`, so never a number, which is its id. */
export const isNamedProject = (value: string) =>
  value.includes("/") && isNamePath(value);

/** A group by its path: a number alone is its id. */
export const isNamedGroup = (value: string) =>
  isNamePath(value) && !DIGITS.test(value);

/** The same, or the id, for a function that only reads. */
export const isProject = (value: string) =>
  DIGITS.test(value) || isNamedProject(value);
export const isGroup = (value: string) =>
  DIGITS.test(value) || isNamePath(value);

const HEADS = "refs/heads/";
/** A branch by its plain name: GitLab reads `refs/heads/main` as `main`, and the two compare as others. */
export const plainBranch = (ref: string) =>
  ref.startsWith(HEADS) ? ref.slice(HEADS.length) : ref;
export const isPlainBranch = (ref: string) => plainBranch(ref) === ref;

/** A path as Git has it: without a / at its start, its end or beside another, and without `./`. */
export const inGit = (path: string) =>
  path
    .split("/")
    .filter((part) => part !== "" && part !== ".")
    .join("/");

/** A path as Git has it, and every folder above it: `a`, `a/b` and `a/b/c`. */
export const beginningsOf = (path: string) => {
  const parts = inGit(path).split("/");
  return parts.map((_, at) => parts.slice(0, at + 1).join("/"));
};
