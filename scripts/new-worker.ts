// Start a worker from the template: copy workers/hello to workers/<name> and rename it, so the
// copy passes every check and packs as signalbox-<name> with functions <name>::<verb>.
//   pnpm new-worker inbox ["What it does, in one sentence."]
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const [name, given] = process.argv.slice(2);
if (name === undefined || !/^[a-z][a-z0-9-]*$/u.test(name)) {
  console.error(
    'usage: pnpm new-worker <name> ["description"]   (name: lowercase letters, digits and dashes)'
  );
  process.exit(2);
}
// Until it is rewritten the copy greets, so the default description says so truthfully.
const trimmed = given?.trim() ?? "";
const description =
  trimmed === ""
    ? `Greets a name; the starting point of signalbox-${name}.`
    : trimmed;
if (description.includes('"') || description.includes("\n")) {
  console.error("the description is one line without double quotes");
  process.exit(2);
}

const root = path.resolve(import.meta.dirname, "..");
const template = path.join(root, "workers/hello");
const target = path.join(root, "workers", name);
if (existsSync(target)) {
  console.error(`workers/${name} already exists`);
  process.exit(1);
}

const skipped = new Set(["node_modules", "build"]);
cpSync(template, target, {
  filter: (source) =>
    !skipped.has(path.basename(source)) && !source.endsWith(".tar.gz"),
  recursive: true,
});

const templateDescription = /^description:\s*(?<value>.+)$/mu.exec(
  readFileSync(path.join(template, "iii.worker.yaml"), "utf-8")
)?.groups?.value;
if (templateDescription === undefined) {
  console.error("workers/hello/iii.worker.yaml has no description");
  process.exit(1);
}

// Every place the template states its name and description: package, functions, paths, settings
// entry, manifest and worker layer.
const renames: [RegExp | string, string][] = [
  [templateDescription, description],
  [/signalbox-hello/gu, `signalbox-${name}`],
  [/\bhello::/gu, `${name}::`],
  [/workers\/hello\b/gu, `workers/${name}`],
];
const rename = (relative: string) => {
  for (const entry of readdirSync(path.join(target, relative), {
    withFileTypes: true,
  })) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) {
      rename(child);
    } else if (/\.(?:ts|md|ya?ml|json)$/u.test(entry.name)) {
      const file = path.join(target, child);
      let text = readFileSync(file, "utf-8");
      for (const [from, to] of renames) {
        text = text.replaceAll(from, to);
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
console.log(`workers/${name} is signalbox-${name}, a renamed copy of the greeting template that
passes every check as it is. To make it yours, change:
  src/contracts.ts        the functions: ids ${name}::<verb>, typed input, output, failures
  src/greet.ts            their handlers (rename the file to what it does)
  src/settings.ts         what a person may tune, each with a default and a description
  src/index.ts            the functions served, and the worker's description
  tests/                  tests of the new handlers on testLayer
  iii.worker.yaml         description and tags (the description also in src/index.ts)
  README.md               the registry page: functions, settings, failures, permissions
  skills/SKILL.md         when an agent should use it (read iii's skill-doc rules first)
  iii-permissions.yaml    which functions agents may call without approval
pnpm pack-worker ${name} fails while README.md or SKILL.md document a function the contracts lack.`);
