// Writes ../src/generated with the pinned shadcn CLI, from ../registry-source, on this machine.
//   node generate.ts            (pnpm generate) writes it from what registry-source holds
//   node generate.ts --record   (pnpm record) fetches what registry-source lacks first
// The CLI runs in a scratch copy of the package, laid out as in the repository, with package
// managers that install nothing; only its src/generated is kept. tests/generated.test.ts runs the
// same and compares.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { blocks, components } from "./items.ts";
import { serveRegistry } from "./registry.ts";
import type { Registry } from "./registry.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const kit = path.join(here, "..");
const repository = path.join(kit, "..", "..");
const cli = path.join(here, "node_modules", ".bin", "shadcn");

/** What the CLI reads, copied into `scratch` where the repository has them. */
const project = async (scratch: string) => {
  const copy = path.join(scratch, "packages", "console-blocks");
  await mkdir(path.join(copy, "regenerate"), { recursive: true });
  // As [the kit's file, where the CLI reads it]: the CLI finds where each of components.json's
  // aliases goes through tsconfig.json's paths, which the generated files' project has.
  const fromKit = [
    ["components.json", "components.json"],
    ["package.json", "package.json"],
    ["tsconfig.generated.json", "tsconfig.json"],
    ["regenerate/cli.css", "regenerate/cli.css"],
  ] as const;
  // That tsconfig extends the repository's base, which extends Effect's diagnostics.
  const fromRepository = ["tsconfig.base.json", "tsconfig.effect.json"];
  await Promise.all([
    ...fromKit.map(async ([file, as]) => {
      await cp(path.join(kit, file), path.join(copy, as));
    }),
    ...fromRepository.map(async (file) => {
      await cp(path.join(repository, file), path.join(scratch, file));
    }),
  ]);
  return copy;
};

/** A folder of package managers that install nothing, for the CLI's dependency step. */
const stubManagers = async (scratch: string) => {
  const stubs = path.join(scratch, "bin");
  await mkdir(stubs);
  await Promise.all(
    ["npm", "pnpm", "yarn", "bun"].map(async (manager) => {
      const stub = path.join(stubs, manager);
      await writeFile(stub, "#!/bin/sh\nexit 0\n");
      await chmod(stub, 0o755);
    })
  );
  return stubs;
};

/** Runs the pinned CLI with `args` in `cwd`; fails with its output when it fails. */
const shadcn = async (
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv
) => {
  const child = spawn(cli, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const keep = (chunk: Buffer) => {
    output += chunk.toString();
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  await once(child, "exit");
  if (child.exitCode !== 0) {
    throw new Error(`shadcn ${args.join(" ")} failed:\n${output}`);
  }
};

/**
 * Runs `shadcn add` for every item in items.ts against `registry`, in a scratch copy of the
 * package, and hands its src/generated to `use` before the scratch copy goes.
 */
export const generated = async <A>(
  registry: Registry,
  use: (folder: string) => Promise<A>
) => {
  const scratch = await mkdtemp(path.join(tmpdir(), "console-blocks-"));
  try {
    const [copy, stubs] = await Promise.all([
      project(scratch),
      stubManagers(scratch),
    ]);
    const env = {
      ...process.env,
      // Pro blocks need this token; none is ever passed to the CLI here.
      DASHBOARDBLOCKS_TOKEN: "",
      PATH: `${stubs}${path.delimiter}${process.env.PATH ?? ""}`,
      REGISTRY_URL: registry.shadcn,
    };
    const items = [
      ...blocks.map((name) => registry.block(name)),
      ...components,
    ];
    await shadcn(["add", ...items, "--yes"], copy, env);
    return await use(path.join(copy, "src", "generated"));
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
};

const main = async () => {
  const registry = await serveRegistry({
    record: process.argv.includes("--record"),
  });
  try {
    const target = path.join(kit, "src", "generated");
    await generated(registry, async (folder) => {
      await rm(target, { force: true, recursive: true });
      await cp(folder, target, { recursive: true });
    });
    await cp(path.join(here, "LICENSE.md"), path.join(target, "LICENSE.md"));
    console.log(
      `src/generated written; the CLI read:\n${[...registry.requested].toSorted().join("\n")}`
    );
  } finally {
    registry.close();
  }
};

if (import.meta.main) {
  await main();
}
