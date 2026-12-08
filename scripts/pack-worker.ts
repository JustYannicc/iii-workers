// Build the bundle the iii registry accepts for one worker: a .tar.gz with iii.worker.yaml,
// README.md, package.json, skills/ and dist/index.js at its root.
//   pnpm pack-worker hello
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";

import { tarball } from "./tarball.ts";

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const [folder] = process.argv.slice(2);
if (folder === undefined || folder === "") {
  console.error("usage: pnpm pack-worker <worker-folder>");
  process.exit(2);
}

const root = path.resolve(import.meta.dirname, "..");
const dir = path.join(root, "workers", folder);
const read = (file: string) => readFileSync(path.join(dir, file), "utf-8");

for (const file of [
  "iii.worker.yaml",
  "README.md",
  "package.json",
  "skills/SKILL.md",
]) {
  if (!existsSync(path.join(dir, file))) {
    fail(
      `workers/${folder}/${file} is missing; the registry and agents need it`
    );
  }
}

const packageJson: unknown = JSON.parse(read("package.json"));
const field = (key: string): string | undefined => {
  const value: unknown =
    typeof packageJson === "object" && packageJson !== null
      ? Object.entries(packageJson).find(([entry]) => entry === key)?.[1]
      : undefined;
  return typeof value === "string" ? value : undefined;
};
const name = field("name");
const version = field("version");
if (name === undefined || version === undefined) {
  fail(`workers/${folder}/package.json needs a name and a version`);
}

// The package name is the worker's name; every other place that states it must agree.
const manifest = read("iii.worker.yaml");
const stated = [
  ["iii.worker.yaml name", /^name:\s*(?<value>\S+)/mu.exec(manifest)],
  [
    "skills/SKILL.md name",
    /^name:\s*(?<value>\S+)/mu.exec(read("skills/SKILL.md")),
  ],
  ["README.md title", /^#\s+(?<value>\S+)/mu.exec(read("README.md"))],
] as const;
for (const [where, match] of stated) {
  if (match?.groups?.value !== name) {
    fail(
      `name differs: package.json says ${name}, ${where} says ${match?.groups?.value}`
    );
  }
}

// What a copy of the template must not keep: its name, its function prefix, its description.
// Other workers' names are fine (a worker documents the workers it calls).
const template = path.join(root, "workers/hello");
const templateDescription = /^description:\s*(?<value>.+)$/mu.exec(
  readFileSync(path.join(template, "iii.worker.yaml"), "utf-8")
)?.groups?.value;
const textFiles = (relative: string): string[] =>
  readdirSync(path.join(dir, relative), { withFileTypes: true }).flatMap(
    (entry) => {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        return ["node_modules", "build", "dist"].includes(entry.name)
          ? []
          : textFiles(child);
      }
      return /\.(?:ts|md|ya?ml|json|html)$/u.test(entry.name) ? [child] : [];
    }
  );
if (name !== "signalbox-hello") {
  for (const file of textFiles(".")) {
    const text = read(file);
    for (const leftover of ["signalbox-hello", "`hello::", '"hello::']) {
      if (text.includes(leftover)) {
        fail(
          `workers/${folder}/${file} still names the template (${leftover.replace(/^[`"]/u, "")}); this worker is ${name}`
        );
      }
    }
    if (
      templateDescription !== undefined &&
      text.includes(templateDescription)
    ) {
      fail(
        `workers/${folder}/${file} still has the template's description; describe what ${name} does`
      );
    }
  }
}

// Every function README.md and SKILL.md document under this worker's prefix is in its contracts:
// the registry page and the skill describe what the worker offers, not what the template did.
const prefix = `${String(name).replace(/^signalbox-/u, "")}::`;
const contracts: unknown = await import(
  pathToFileURL(path.join(dir, "src/contracts.ts")).href
);
const specs = Object.values(
  typeof contracts === "object" && contracts !== null ? contracts : {}
).flatMap((value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  "id" in value &&
  typeof value.id === "string" &&
  "input" in value &&
  "output" in value
    ? [value]
    : []
);
const offered = new Set(specs.map((spec) => spec.id));

// Every view a contract names is a file in views/; each goes into the bundle as text.
const viewNames = new Set(
  specs.flatMap((spec) =>
    "view" in spec &&
    typeof spec.view === "object" &&
    spec.view !== null &&
    "name" in spec.view &&
    typeof spec.view.name === "string"
      ? [spec.view.name]
      : []
  )
);
const views: Record<string, string> = {};
for (const view of viewNames) {
  const file = `views/${view}.html`;
  if (!existsSync(path.join(dir, file))) {
    fail(
      `workers/${folder}/${file} is missing; a function in src/contracts.ts names view "${view}"`
    );
  }
  views[view] = read(file);
}
for (const file of ["README.md", "skills/SKILL.md"]) {
  for (const match of read(file).matchAll(
    /`(?<id>[a-z0-9-]+::[a-z0-9:_-]+)`/gu
  )) {
    const id = match.groups?.id ?? "";
    if (id.startsWith(prefix) && !offered.has(id)) {
      fail(
        `workers/${folder}/${file} documents ${id}, which src/contracts.ts does not define`
      );
    }
  }
}
if (/^\s+setup:/mu.test(manifest)) {
  fail("scripts.setup is not allowed in a registry bundle");
}

const out = path.join(dir, "build");
rmSync(out, { force: true, recursive: true });
mkdirSync(path.join(out, "dist"), { recursive: true });

// One self-contained file, so the bundle needs no install step.
await build({
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  bundle: true,
  // The views, read above: iii-effect serves them from here instead of from views/.
  define: { __IIIEFFECT_VIEWS__: JSON.stringify(views) },
  entryPoints: [path.join(dir, "src/index.ts")],
  // Optional native speed-ups of the WebSocket library; it runs without them.
  external: ["bufferutil", "utf-8-validate"],
  format: "esm",
  outfile: path.join(out, "dist/index.js"),
  platform: "node",
  target: "node24",
});
for (const file of ["iii.worker.yaml", "README.md"]) {
  cpSync(path.join(dir, file), path.join(out, file));
}
// Agents read SKILL.md from the bundle; `registry publish --skills` publishes the same folder.
cpSync(path.join(dir, "skills"), path.join(out, "skills"), { recursive: true });
// The bundle's manifest: everything is in dist/index.js, so it declares no dependencies, and no
// `workspace:` range that only this repository can resolve.
writeFileSync(
  path.join(out, "package.json"),
  `${JSON.stringify(
    {
      description: /^description:\s*(?<value>.+)$/mu.exec(manifest)?.groups
        ?.value,
      license: field("license"),
      name,
      private: true,
      type: "module",
      version,
    },
    null,
    2
  )}\n`
);
// The agent-permissions file travels with the worker when it has one.
const permissions = "iii-permissions.yaml";
if (existsSync(path.join(dir, permissions))) {
  cpSync(path.join(dir, permissions), path.join(out, permissions));
}

// The same code packs to the same bytes, so a checksum says whether the code changed.
const bundle = path.join(dir, `${name}-${version}.tar.gz`);
writeFileSync(bundle, tarball(out));
console.log(bundle);
