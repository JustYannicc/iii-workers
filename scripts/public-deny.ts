// The syntax of the private deny list check:public reads: one rule per line, a literal (matched
// without case) or a `/regex/flags`, optionally followed by paths the rule does not apply to:
//   some words
//   /some\s+regex/i
//   /some\s+regex/i !workers/one/** !docs/one.md
// An exemption is whitespace, `!` and a glob (node:path matchesGlob) relative to the checkout root;
// the rule ends at the first whitespace followed by `!` (a regex at its first `/flags` followed by
// the end of the line or by one), so a literal cannot hold " !". Exemptions apply to files only: a
// title, a description or a commit message is checked against every rule. A glob's only wildcards
// are `*` and `**`. A malformed exemption (empty, absolute, not starting with a plain folder or
// file name, with an empty or `.` part, with `..` anywhere, with braces, brackets, parentheses or
// another glob operator, or words after the exemptions) is an error, never a wider allow: `!**/?*`
// would exempt every file, and so would `!a/{..,y}/*`, which the matcher expands and collapses.
import path from "node:path";

import { matches } from "./public-rule.ts";
import type { Rule } from "./public-rule.ts";

const REGEX = /^\/(?<source>.+?)\/(?<flags>[a-z]*)(?<rest>(?:\s+!.*)?)$/u;
const PLAIN = /^(?<source>.*?)(?<rest>(?:\s+!.*)?)$/u;

const PROBLEMS: readonly [string, (glob: string) => boolean][] = [
  ["an empty path", (glob) => glob === ""],
  ["an absolute path", (glob) => /^(?:\/|[A-Za-z]:)/u.test(glob)],
  [
    "a path with an empty or . part",
    (glob) => glob.split("/").some((part) => ["", "."].includes(part)),
  ],
  // The matcher expands `{..,y}` and then collapses `a/../`, which leaves the folder named first.
  ["a path with ..", (glob) => glob.includes("..")],
  [
    "a path with a glob operator other than * and **",
    (glob) => /[?[\]{}()!+@,|\\]/u.test(glob),
  ],
  // A first part with a wildcard (`*`, `**/x`) can reach every file.
  [
    "a path that does not start with a plain folder or file name",
    (glob) => (glob.split("/")[0] ?? "").includes("*"),
  ],
];

const exemption = (token: string, entry: string): string => {
  const glob = token.slice(1);
  const problem = token.startsWith("!")
    ? PROBLEMS.find(([, test]) => test(glob))?.[0]
    : "words after the exemptions; each must be !<glob>";
  if (problem !== undefined) {
    throw new Error(`deny rule "${entry}": exemption "${token}" is ${problem}`);
  }
  return glob;
};

/** A line of the deny list, as a rule. Throws on a malformed one. */
export const denyRule = (entry: string): Rule => {
  const regex = REGEX.exec(entry)?.groups;
  const { source = "", rest = "" } = regex ?? PLAIN.exec(entry)?.groups ?? {};
  if (source === "") {
    throw new Error(
      `deny rule "${entry}": nothing to match before the exemptions`
    );
  }
  const exempt = rest
    .trim()
    .split(/\s+/u)
    .filter((token) => token !== "")
    .map((token) => exemption(token, entry));
  // A regex without g or y, which would make exec start where the last match ended.
  const pattern =
    regex === undefined
      ? new RegExp(source.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "iu")
      : new RegExp(source, (regex.flags ?? "").replaceAll(/[gy]/gu, ""));
  return {
    ...(exempt.length === 0
      ? {}
      : {
          exempts: (file: string) =>
            exempt.some((glob) => path.posix.matchesGlob(file, glob)),
        }),
    test: matches(pattern),
    why: "on the local deny list",
  };
};
