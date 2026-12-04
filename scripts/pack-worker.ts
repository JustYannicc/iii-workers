// Build the bundle the iii registry accepts for one worker:
// a .tar.gz with iii.worker.yaml, README.md, package.json and dist/index.js at its root.
//   pnpm pack-worker hello
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

import { build } from "esbuild";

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
const required = ["iii.worker.yaml", "README.md", "package.json"];
if (!existsSync(path.join(dir, "skills/SKILL.md"))) {
  fail(
    `workers/${folder}/skills/SKILL.md is missing; agents read it to decide when to use the worker`
  );
}
for (const file of required) {
  if (!existsSync(path.join(dir, file))) {
    fail(`workers/${folder}/${file} is missing; the registry needs it`);
  }
}

const manifest = readFileSync(path.join(dir, "iii.worker.yaml"), "utf-8");
const manifestName = /^name:\s*(?<value>\S+)/mu.exec(manifest)?.groups?.value;

const packageJson: unknown = JSON.parse(
  readFileSync(path.join(dir, "package.json"), "utf-8")
);
const stringField = (key: string): string | undefined => {
  const value: unknown = Object.entries(packageJson ?? {}).find(
    ([entryKey]) => entryKey === key
  )?.[1];
  return typeof value === "string" ? value : undefined;
};
const name = stringField("name");
const version = stringField("version");
if (name === undefined || version === undefined) {
  fail(`workers/${folder}/package.json needs a name and a version`);
}
if (manifestName !== name) {
  fail(
    `name differs: iii.worker.yaml says ${manifestName}, package.json says ${name}`
  );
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
  entryPoints: [path.join(dir, "src/index.ts")],
  external: ["bufferutil", "utf-8-validate"],
  format: "esm",
  outfile: path.join(out, "dist/index.js"),
  platform: "node",
  target: "node24",
});
for (const file of required) {
  cpSync(path.join(dir, file), path.join(out, file));
}
// The agent-permissions file travels with the worker when it has one.
const permissions = "iii-permissions.yaml";
if (existsSync(path.join(dir, permissions))) {
  cpSync(path.join(dir, permissions), path.join(out, permissions));
}

const tarball = path.join(dir, `${name}-${version}.tar.gz`);
execFileSync("tar", ["-czf", tarball, "-C", out, "."], {
  env: { ...process.env, COPYFILE_DISABLE: "1" },
});
console.log(tarball);
