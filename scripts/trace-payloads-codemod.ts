// Move every worker onto `iii-effect/private`, which sets III_DISABLE_TRACE_PAYLOADS whatever the
// environment says: one that sets it by hand (`??=`, `||=` or `=`), and one that left it out.
// Safe to run again: it changes only a worker that still sets the switch itself or lacks the
// import, so a branch that lands later with either is converted the same way.
//   node scripts/trace-payloads-codemod.ts                # every worker, then format
//   node scripts/trace-payloads-codemod.ts notify home    # those workers
//   node scripts/trace-payloads-codemod.ts --check        # list what would change; exit 1 if any
// - A top-level line `process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";` goes, with the comment
//   above it; the comment moves to the top of src/index.ts, above `import "iii-effect/private";`.
// - A module that did nothing else (a `src/private.ts`, perhaps with `payloadsOffTraces`) is
//   deleted, and every import of it in the worker, tests included, imports `iii-effect/private`;
//   a test's text naming it (`"must import ./private.ts"`) and a README file-table row
//   naming only that file go; a row or prose naming it with others is left for a person.
// - The helper's import goes before every other import of src/index.ts, in every worker that does
//   not say why its payloads stay on (`// Trace payloads stay on: <why>`): payloads are off unless
//   a worker says otherwise.
// - Anything else that touches the switch (an indented or conditional line, a read) is listed for
//   a person to convert, and the script exits 1: `pnpm check:worker` names the same lines. Read
//   the moved comments afterwards: one written for the line may not fit the import. A lint
//   directive above the line goes with it, since the line it covered is gone.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { tsFiles } from "./contract-imports.ts";
import {
  HELPER,
  HELPER_COMMENT,
  HELPER_IMPORT,
  helperFirst,
  optOutReason,
  switchLines,
} from "./trace-payloads.ts";

const root = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const check = args.includes("--check");
const named = args.filter((arg) => !arg.startsWith("-"));
const unknown = args.filter((arg) => arg.startsWith("-") && arg !== "--check");
if (unknown.length > 0) {
  console.error(
    `Unknown option ${unknown.join(", ")}; the one option is --check`
  );
  process.exit(1);
}

const SET =
  /^process\.env(?:\.III_DISABLE_TRACE_PAYLOADS|\[\s*["']III_DISABLE_TRACE_PAYLOADS["']\s*\])\s*(?:\?\?=|\|\|=|=)\s*["'](?:1|true)["'];?\s*$/u;
// What gitlab's and obsidian's private modules exported besides the line; the helper has it too.
const READER =
  /^(?:\/\*\*[^]*?\*\/\s*)?export const payloadsOffTraces = \(\) =>\s*process\.env\.III_DISABLE_TRACE_PAYLOADS === "1";\s*$/u;
const isComment = (line: string) => /^\s*(?:\/\/|\/\*|\*)/u.test(line);
const DIRECTIVE = /\b(?:oxlint|eslint)-disable/u;
// One that covers only the line after it; a file-level one stays where it is, on line 1.
const NEXT_LINE_DIRECTIVE = /\b(?:oxlint|eslint)-disable-next-line\b/u;
const HELPER_LINE =
  /^\s*import\s*["']iii-effect\/private["'];?\s*(?:\/\/.*)?$/u;
const escape = (text: string) =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, "\\$&");

/** The comment block directly above line `index`. */
const commentAbove = (lines: readonly string[], index: number) => {
  let start = index;
  while (start > 0 && isComment(lines[start - 1] ?? "")) {
    start -= 1;
  }
  return start;
};

/** Whether `text` does nothing but set the switch, and perhaps export the old reader. */
const onlySetsSwitch = (text: string) => {
  const code = text
    .split("\n")
    .filter((line) => line.trim() !== "" && !isComment(line));
  const [first, ...rest] = code;
  return (
    first !== undefined &&
    SET.test(first) &&
    (rest.length === 0 || READER.test(rest.join("\n")))
  );
};

/**
 * `text` with every import of `target` (static, side-effect or dynamic, relative to `file`)
 * importing the helper instead, and, in a test that reads the entry's source, the entry's
 * `import "./<target>"` as the text it now has.
 */
const rewriteImportsOf = (
  file: string,
  text: string,
  target: string,
  src: string
) => {
  const imports = text.replaceAll(
    /(?<before>\bfrom\s*|\bimport\s*\(\s*|^\s*import\s*)(?<quote>["'])(?<spec>\.{1,2}\/[^"'\n]+?)\k<quote>/gmu,
    (whole, before: string, quote: string, spec: string) =>
      path.resolve(path.dirname(file), spec) === target
        ? `${before}${quote}${HELPER}${quote}`
        : whole
  );
  if (file.startsWith(`${src}${path.sep}`)) {
    return imports;
  }
  const fromEntry = `./${path.relative(src, target).split(path.sep).join("/")}`;
  // A module of the test's own by that name is what it imports.
  if (existsSync(path.resolve(path.dirname(file), fromEntry))) {
    return imports;
  }
  // The entry's `import "./private.ts"` a test looks for, and its messages that name the module.
  return imports.replaceAll(
    new RegExp(`(?<![\\w./])${escape(fromEntry)}(?![\\w/])`, "gu"),
    HELPER
  );
};

/**
 * Puts the helper's import before the first import of `text`, with the comment it already had and
 * `comment` above it. An import of it already there moves up with its comment, or none.
 */
const withHelperImport = (text: string, comment: readonly string[]) => {
  const lines = text.split("\n");
  const existing = lines.findIndex((line) => HELPER_LINE.test(line));
  // `import { payloadsOffTraces } from "iii-effect/private"` already runs it; a type-only one does not.
  if (
    existing === -1 &&
    /^import\s+(?!type\b)[^;]*\bfrom\s*["']iii-effect\/private["']/mu.test(text)
  ) {
    return text;
  }
  let block = [...comment];
  if (existing !== -1) {
    const start = commentAbove(lines, existing);
    block = [...lines.slice(start, existing), ...block];
    lines.splice(start, existing - start + 1);
  }
  const first = lines.findIndex((line) => /^import[\s{"']/u.test(line));
  // Above the lint directives that cover the first import, so they still cover it.
  let at = first;
  while (at > 0 && NEXT_LINE_DIRECTIVE.test(lines[at - 1] ?? "")) {
    at -= 1;
  }
  // With no import at all, below a shebang.
  const top = lines[0]?.startsWith("#!") === true ? 1 : 0;
  lines.splice(
    first === -1 ? top : at,
    0,
    // A new import says why it is there; one the worker had keeps what it had.
    ...(block.length > 0 || existing !== -1 ? block : [HELPER_COMMENT]),
    HELPER_IMPORT
  );
  return lines.join("\n");
};

const rel = (file: string) => path.relative(root, file);

interface Result {
  readonly changed: readonly string[];
  readonly byHand: readonly string[];
}

/** The worker's `src/` files with the switch's lines taken out, and what was taken. */
const takeSetLines = (files: Map<string, string>, entry: string) => {
  const deleted: string[] = [];
  const moved: string[] = [];
  let removed = 0;
  for (const [file, text] of files) {
    if (file !== entry && onlySetsSwitch(text)) {
      deleted.push(file);
      continue;
    }
    const lines = text.split("\n");
    const at = lines.findIndex((line) => SET.test(line));
    if (at === -1) {
      continue;
    }
    const start = commentAbove(lines, at);
    moved.push(
      ...lines.slice(start, at).filter((line) => !DIRECTIVE.test(line))
    );
    lines.splice(start, at - start + 1);
    removed += 1;
    // The blank line the statement stood between.
    if (lines[start] === "" && (start === 0 || lines[start - 1] === "")) {
      lines.splice(start, 1);
    }
    files.set(file, lines.join("\n"));
  }
  for (const file of deleted) {
    files.delete(file);
  }
  return { deleted, moved, removed };
};

/** The README without its file-table rows for the deleted modules (`| \`src/private.ts\` | … |`). */
const readmeWithout = (dir: string, deleted: readonly string[]) => {
  let text = readFileSync(path.join(dir, "README.md"), "utf-8");
  for (const gone of deleted) {
    const name = escape(path.relative(dir, gone).split(path.sep).join("/"));
    text = text.replaceAll(
      new RegExp(`^\\|\\s*\`${name}\`\\s*\\|.*\\n`, "gmu"),
      ""
    );
  }
  return text;
};

const convert = (dir: string): Result => {
  const src = path.join(dir, "src");
  const entry = path.join(src, "index.ts");
  if (!existsSync(entry)) {
    return { byHand: [], changed: [] };
  }
  const files = new Map(
    tsFiles(src).map((file) => [file, readFileSync(file, "utf-8")])
  );
  const { deleted, moved, removed } = takeSetLines(files, entry);
  const everyFile = [
    ...files.keys(),
    ...tsFiles(path.join(dir, "tests")),
    ...tsFiles(path.join(dir, "live")),
  ];
  const next = new Map<string, string>();
  for (const file of new Set(everyFile)) {
    let text = files.get(file) ?? readFileSync(file, "utf-8");
    for (const gone of deleted) {
      text = rewriteImportsOf(file, text, gone, src);
    }
    next.set(file, text);
  }
  const readme = path.join(dir, "README.md");
  if (deleted.length > 0 && existsSync(readme)) {
    next.set(readme, readmeWithout(dir, deleted));
  }
  const entryText = next.get(entry) ?? "";
  const unsaid =
    optOutReason(entryText) === undefined && !helperFirst(entryText);
  if (deleted.length > 0 || removed > 0 || unsaid) {
    next.set(entry, withHelperImport(next.get(entry) ?? "", moved));
  }
  const changed = [...next].filter(
    ([file, text]) => !existsSync(file) || readFileSync(file, "utf-8") !== text
  );
  const after = next.get(entry) ?? "";
  const byHand = [
    ...[...next]
      .filter(([file]) => file.startsWith(`${src}${path.sep}`))
      .flatMap(([file, text]) => {
        const lines = text.split("\n");
        return switchLines(text).map(
          (line) => `${rel(file)}:${line}: ${lines[line - 1]?.trim() ?? ""}`
        );
      }),
    // A named import of the helper that is not first is left as it was.
    ...(optOutReason(after) === undefined && !helperFirst(after)
      ? [`${rel(entry)}: import iii-effect/private first`]
      : []),
  ];
  if (!check) {
    for (const [file, text] of changed) {
      writeFileSync(file, text);
    }
    for (const file of deleted) {
      rmSync(file);
    }
  }
  return {
    byHand,
    changed: [
      ...changed.map(([file]) => rel(file)),
      ...deleted.map((file) => `${rel(file)} (deleted)`),
    ],
  };
};

const folders =
  named.length > 0
    ? named.map((name) =>
        name.replace(/^(?:\.\/)?workers\//u, "").replace(/\/$/u, "")
      )
    : readdirSync(path.join(root, "workers"));
const missing = folders.filter(
  (folder) => !existsSync(path.join(root, "workers", folder, "src", "index.ts"))
);
if (named.length > 0 && missing.length > 0) {
  console.error(`No worker with a src/index.ts: ${missing.join(", ")}`);
  process.exit(1);
}
const results = folders.map((folder) =>
  convert(path.join(root, "workers", folder))
);
const changed = results.flatMap((result) => result.changed);
const byHand = results.flatMap((result) => result.byHand);
for (const file of changed) {
  console.log(check ? `would change ${file}` : `changed ${file}`);
}
for (const line of byHand) {
  console.error(`convert by hand: ${line}`);
}
if (!check && changed.length > 0) {
  execFileSync(
    "pnpm",
    ["exec", "oxfmt", ...changed.filter((file) => file.endsWith(".ts"))],
    {
      cwd: root,
      stdio: "inherit",
    }
  );
}
if (byHand.length > 0 || (check && changed.length > 0)) {
  process.exit(1);
}
console.log(
  changed.length === 0
    ? "Every worker keeps its payloads out of traces, or says why not."
    : `${changed.length} files converted.`
);
