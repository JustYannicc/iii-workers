// Copy a template worker to workers/<name> and rename it, so the copy passes every check as it
// is. Used by new-worker (from workers/hello) and new-service (from workers/example).
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export const root = path.resolve(import.meta.dirname, "..");

/** A worker name: lowercase letters, digits and dashes. */
export const isName = (name: string | undefined): name is string =>
  name !== undefined && /^[a-z][a-z0-9-]{0,31}$/u.test(name);

/** Stop with a message for the person running the script. */
export const stop = (message: string, code = 2): never => {
  console.error(message);
  process.exit(code);
};

/** One line it is safe to put into YAML and TypeScript strings as it is. */
export const oneLine = (text: string, what: string): string => {
  if (/["\n]|: | #|^[-?:,[\]{}#&*!|>'%@`]/u.test(text)) {
    stop(
      `the ${what} is one line without double quotes, ": " or " #", and does not start with punctuation`
    );
  }
  return text;
};

/** The description in a template's manifest, which every copy replaces. */
const descriptionOf = (template: string): string => {
  const found = /^description:\s*(?<value>.+)$/mu.exec(
    readFileSync(
      path.join(root, "workers", template, "iii.worker.yaml"),
      "utf-8"
    )
  )?.groups?.value;
  return (
    found ?? stop(`workers/${template}/iii.worker.yaml has no description`, 1)
  );
};

/**
 * Copy workers/<template> to workers/<name>, put `description` where the template's stood, and
 * apply `renames` to every TypeScript, Markdown, YAML and JSON file. Then link and format it.
 */
export const scaffold = (options: {
  readonly template: string;
  readonly name: string;
  readonly description: string;
  readonly renames: readonly (readonly [RegExp | string, string])[];
}) => {
  const { name, template } = options;
  const source = path.join(root, "workers", template);
  const target = path.join(root, "workers", name);
  if (existsSync(target)) {
    stop(`workers/${name} already exists`, 1);
  }
  const renames: (readonly [RegExp | string, string])[] = [
    [descriptionOf(template), options.description],
    ...options.renames,
  ];
  const skipped = new Set(["node_modules", "build"]);
  cpSync(source, target, {
    filter: (from) =>
      !skipped.has(path.basename(from)) && !from.endsWith(".tar.gz"),
    recursive: true,
  });
  const rename = (relative: string) => {
    for (const entry of readdirSync(path.join(target, relative), {
      withFileTypes: true,
    })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        rename(child);
      } else if (/\.(?:ts|md|ya?ml|json|html)$/u.test(entry.name)) {
        const file = path.join(target, child);
        let text = readFileSync(file, "utf-8");
        for (const [from, to] of renames) {
          // A function, so a $ in a name or description is taken as it is.
          text = text.replaceAll(from, () => to);
        }
        writeFileSync(file, text);
      }
    }
  };
  rename(".");
  // A new worker starts at its first version.
  const packageFile = path.join(target, "package.json");
  writeFileSync(
    packageFile,
    readFileSync(packageFile, "utf-8").replace(
      /"version": "[^"]+"/u,
      '"version": "0.0.1"'
    )
  );
  // Link the workspace packages for the new folder, and format it: renaming shifts table columns.
  execFileSync("pnpm", ["install", "--offline", "--reporter=silent"], {
    cwd: root,
    stdio: "inherit",
  });
  execFileSync("pnpm", ["exec", "oxfmt", `workers/${name}`], {
    cwd: root,
    stdio: "inherit",
  });
};
