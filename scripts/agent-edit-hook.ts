// Claude Code's hook after an agent writes or edits a file (.claude/settings.json): ultracite's own
// hook, `ultracite fix --hook`, run in the checkout the file belongs to, with that checkout's
// install and config, so a session working in another worktree lints with that worktree's rules.
// It passes quietly, exit 0, for:
//   a file outside a git checkout, or under examples/ or packages/ui-sdk-effect/ (which lint
//   themselves) or .claude/;
//   a file git ignores;
//   a checkout with nothing installed;
//   a payload it cannot read;
//   a file the lint does not cover.
// A finding ultracite cannot fix exits 2, which is how Claude Code hands it back to the agent.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import { Option, Schema } from "effect";

const Payload = Schema.fromJsonString(
  Schema.Struct({
    tool_input: Schema.optional(
      Schema.Struct({ file_path: Schema.optional(Schema.String) })
    ),
  })
);

/** Folders the repository's lint leaves to themselves: the examples and ui-sdk-effect lint on their own. */
const LEFT_OUT = ["examples/", "packages/ui-sdk-effect/", ".claude/"];

/** A path with its symbolic links resolved (`/tmp` is `/private/tmp` on macOS), as far as it exists. */
const real = (file: string): string =>
  existsSync(file)
    ? realpathSync.native(file)
    : path.join(real(path.dirname(file)), path.basename(file));

/** The path to lint, relative to `base`, or undefined when it is outside it or left out. */
export const lintedPath = (
  base: string,
  file: string | undefined
): string | undefined => {
  if (file === undefined || file === "") {
    return undefined;
  }
  const relative = path.relative(real(base), real(path.resolve(base, file)));
  const outside =
    relative === "" || relative.startsWith("..") || path.isAbsolute(relative);
  const left = LEFT_OUT.some((folder) =>
    relative.split(path.sep).join("/").startsWith(folder)
  );
  return outside || left ? undefined : relative;
};

/** What the hook exits with: 0 when ultracite passed or had no file it covers, else 2. */
export const hookExit = (status: number | null, output: string): number =>
  status === 0 || output.includes("No files found to lint") ? 0 : 2;

const git = (cwd: string, args: readonly string[]) =>
  spawnSync("git", ["-C", cwd, ...args], { encoding: "utf-8" });

if (import.meta.main) {
  const raw = readFileSync(0, "utf-8");
  const file = Option.getOrUndefined(Schema.decodeUnknownOption(Payload)(raw))
    ?.tool_input?.file_path;
  if (file === undefined || file === "") {
    process.exit(0);
  }
  const top = git(path.dirname(path.resolve(file)), [
    "rev-parse",
    "--show-toplevel",
  ]);
  const root = top.status === 0 ? top.stdout.trim() : "";
  const relative = root === "" ? undefined : lintedPath(root, file);
  const ultracite = path.join(root, "node_modules", ".bin", "ultracite");
  if (
    relative === undefined ||
    git(root, ["check-ignore", "-q", relative]).status === 0 ||
    !existsSync(ultracite)
  ) {
    process.exit(0);
  }
  const fixed = spawnSync(ultracite, ["fix", "--hook"], {
    cwd: root,
    encoding: "utf-8",
    input: raw,
  });
  const output = `${fixed.stdout}${fixed.stderr}`;
  const status = hookExit(fixed.status, output);
  if (status !== 0) {
    process.stderr.write(output);
  }
  process.exit(status);
}
