// The files of a commit: which fields each takes, and what the person reads of them.
import { Schema } from "effect";
import {
  bare,
  cut,
  exact,
  exactList,
  joined,
  line,
  mayGo,
  named,
  nothing,
  own,
  shorter,
  shortestOf,
} from "person-approval/line";
import type { Said, Totals } from "person-approval/line";

import { below, groupings } from "../folders.ts";
import type { Group } from "../folders.ts";
import { readFile } from "../said.ts";
import { FilePath, optional } from "./shapes.ts";

export const Action = Schema.Struct({
  action: Schema.Literals(["create", "update", "delete", "move", "chmod"]),
  base64: optional(
    Schema.Boolean,
    "content is base64, for a file that is not text."
  ),
  content: optional(
    Schema.String,
    "The file's whole new content: for create and update, and for a move that also rewrites it."
  ),
  executable: optional(Schema.Boolean, "For chmod: whether it is executable."),
  file_path: FilePath,
  previous_path: optional(FilePath, "For move: where it was."),
});
export type Change = typeof Action.Type;

/** What a file may have beside its action and its path. */
const FIELDS = ["base64", "content", "executable", "previous_path"] as const;
type Field = (typeof FIELDS)[number];
/** Which of them each action needs, and which it may have; any other would do nothing. */
const TAKES: Readonly<
  Record<
    Change["action"],
    { readonly may: readonly Field[]; readonly needs: readonly Field[] }
  >
> = {
  chmod: { may: [], needs: ["executable"] },
  create: { may: ["base64"], needs: ["content"] },
  delete: { may: [], needs: [] },
  move: { may: ["base64", "content"], needs: ["previous_path"] },
  update: { may: ["base64"], needs: ["content"] },
};

/**
 * A mode as Git writes it before each name in a folder. Gitaly writes a file that has a path below it
 * without its content's id, and Git then takes the next twenty bytes for one: a name with a mode in it
 * can make them end where another name begins, so the folder reads as whole and the file is lost. Git
 * refuses a new folder with any other mode.
 */
const MODE = /(?:100644|100755|120000|40000|160000) /u;

export const wrongAction = (one: Change) => {
  if (MODE.test(one.file_path) || MODE.test(one.previous_path ?? "")) {
    return "a name in file_path or previous_path looks like a piece of Git's own data, a file mode and a blank: give the file another name, or change it with git";
  }
  const { may, needs } = TAKES[one.action];
  const other = FIELDS.find(
    (field) => ![...may, ...needs].includes(field) && Object.hasOwn(one, field)
  );
  if (other !== undefined) {
    return `a file to ${one.action} takes no ${other}` as const;
  }
  const missing = needs.find((field) => !Object.hasOwn(one, field));
  if (missing !== undefined) {
    return `a file to ${one.action} needs ${missing}` as const;
  }
  return one.base64 !== undefined && one.content === undefined
    ? "base64 says how content is written: give content"
    : undefined;
};

/** A branch, a folder or a file, whole: in quotes, or, short of room, without where it needs none. */
export const refSaid = (ref: string) => shorter(exact(ref), bare(ref));

/** What goes into a file, by how it begins: the whole call holds all of it. */
const textSaid = ({ base64, content = "" }: Change) => {
  if (base64 !== true) {
    return cut(content);
  }
  const { size, text } = readFile(content);
  return line`${size} bytes${text === undefined ? nothing : line`, ${cut(text)}`}`;
};

const VERBS = {
  create: own("create"),
  delete: own("delete"),
  make: own("make"),
  move: own("move"),
  update: own("update"),
};
/** What a commit does to a file, and what is said of it after that. */
interface FileSaid {
  readonly verb: keyof typeof VERBS;
  readonly what: Said;
}
const fileSaid = (one: Change, folder: string): FileSaid => {
  const { action, content, executable, file_path, previous_path = "" } = one;
  const file = refSaid(below(folder, file_path));
  if (action === "chmod") {
    return {
      verb: "make",
      what: line`${file} ${executable === true ? nothing : own("not ")}executable`,
    };
  }
  if (action === "delete") {
    return { verb: action, what: file };
  }
  if (action === "move") {
    const rewritten = line` and REWRITE it${mayGo(1, line` as ${textSaid(one)}`)}`;
    return {
      verb: action,
      what: line`${refSaid(below(folder, previous_path))} to ${file}${content === undefined ? nothing : rewritten}`,
    };
  }
  const as = shorter(own(" as"), own(" as"), own(":"));
  return {
    verb: action,
    what: line`${file}${mayGo(1, line`${as} ${textSaid(one)}`)}`,
  };
};

/** The files of a group one after the other. */
const filesSaid = ({ files, folder }: Group<Change>) => {
  const said = files.map((file) => fileSaid(file, folder));
  return joined(
    said.map(({ verb, what }, at) => {
      const whole = line`${VERBS[verb]} ${what}`;
      // Said once of several in a row where room is short.
      return said[at - 1]?.verb === verb ? shorter(whole, what) : whole;
    })
  );
};

/** The files by the folders these groups share: `in src/engine: update a.ts, b.ts`. */
const groupsSaid = (groups: readonly Group<Change>[]): Said => {
  const [only] = groups;
  if (groups.length === 1 && only !== undefined) {
    return only.folder === ""
      ? line`: ${filesSaid(only)}`
      : line` in ${refSaid(only.folder)}: ${filesSaid(only)}`;
  }
  const all = groups.map(
    (group) =>
      line`${group.folder === "" ? own("at the top") : line`in ${refSaid(group.folder)}`}: ${filesSaid(group)}`
  );
  return line`: ${joined(all, own("; "))}`;
};

/** Whether the names of the files alone, without their folders, are longer than a line. */
const isCrowded = (files: readonly Change[]) => {
  let length = 0;
  for (const { file_path } of files) {
    length += file_path.length - file_path.lastIndexOf("/") - 1;
    if (length > 256) {
      return true;
    }
  }
  return false;
};

/** Every file whole: as it is, or, where room is short, by the folders they share if that is shorter. */
export const allSaid = (files: readonly Change[]): Said => {
  // No way to say them has room then, so none is made: a commit may hold thousands.
  if (isCrowded(files)) {
    return exactList(files.map(({ file_path }) => file_path));
  }
  const [asIs = nothing, ...shared] = groupings(files).map(groupsSaid);
  return shorter(asIs, shortestOf(asIs, ...shared));
};

const pathOf = ({ file_path, previous_path }: Change) =>
  previous_path === undefined ? file_path : `${previous_path} to ${file_path}`;

/**
 * The files by what becomes of them, what is lost first, each once however often it is given. What goes
 * into them is not named.
 */
export const partsOf = (actions: readonly Change[]): Totals["parts"] => {
  // By both paths: `x to x` can be said of many different moves.
  const paths = (is: (one: Change) => boolean) => {
    const those = actions.filter(is);
    return [
      ...new Map(
        those.map((one) => [
          JSON.stringify([one.previous_path, one.file_path]),
          pathOf(one),
        ])
      ).values(),
    ];
  };
  const does = (...which: readonly Change["action"][]) =>
    paths((one) => which.includes(one.action));
  const moved = (isRewritten: boolean) =>
    paths(
      (one) =>
        one.action === "move" && (one.content !== undefined) === isRewritten
    );
  const kinds = [
    {
      all: ["file deleted", "files deleted"],
      names: does("delete"),
      later: "deleted",
    },
    { all: ["file moved", "files moved"], names: moved(false), later: "moved" },
    {
      all: ["file moved and rewritten", "files moved and rewritten"],
      names: moved(true),
      later: "moved and rewritten",
    },
    {
      all: ["file changed", "files changed"],
      names: does("update", "chmod"),
      later: "changed",
    },
    { all: ["new file", "new files"], names: does("create"), later: "new" },
  ] as const;
  // What is counted is said once: `3 files deleted, 20 changed, 2 new`.
  const there = kinds.filter(({ names }) => names.length > 0);
  return there.map(({ all: [one, others], names, later }, at) =>
    at === 0 ? named(names, one, others) : named(names, later, later)
  );
};
