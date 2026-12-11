// src/generated/ui is the pinned shadcn CLI's own output, unedited: the CLI is run here as the
// README's "Regenerate the shadcn files" runs it, but against registry-source/, the registry
// items it fetched, served from this process. Its output must equal the committed files byte for
// byte. Nothing leaves the machine: the registry is on 127.0.0.1, and the package manager the CLI
// calls to install dependencies is a stub that does nothing.
//
// The CLI does more than rewrite the items' imports to components.json's aliases: it swaps their
// icon placeholders for lucide's icons, drops the style's `cn-*` marker classes, reprints some
// calls, and strips "use client" (rsc is false) from some files and not others depending on the
// order it handles them in. So this runs the CLI rather than redoing its rewrite by hand.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const example = fileURLToPath(new URL("..", import.meta.url));
const source = path.join(example, "registry-source");
const cli = path.join(example, "node_modules", ".bin", "shadcn");

/** The README's regeneration, one `shadcn add` per line, in its order. */
const batches = [
  ["select", "switch", "dialog", "skeleton", "alert"],
  ["input", "calendar"],
];

/** Answers /r/<path> with registry-source/<path>, as ui.shadcn.com serves its registry. */
const answer = async (request: IncomingMessage, response: ServerResponse) => {
  const wanted = (request.url ?? "").replace(/^\/r\//u, "");
  const file = path.join(source, path.normalize(wanted));
  try {
    if (!file.startsWith(source + path.sep)) {
      throw new Error(`outside registry-source: ${wanted}`);
    }
    response.end(await readFile(file));
  } catch {
    response.writeHead(404).end();
  }
};

/** Serves registry-source on a free port of 127.0.0.1. */
const serveRegistry = async () => {
  const server = createServer((request, response) => {
    void answer(request, response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(typeof address === "object" && address !== null);
  return {
    close: () => {
      server.close();
    },
    url: `http://127.0.0.1:${address.port}/r`,
  };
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
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  await once(child, "exit");
  assert.equal(child.exitCode, 0, output);
};

/** The files in `folder` by name, as text. */
const files = async (folder: string) => {
  const listed = await readdir(folder);
  const read = await Promise.all(
    listed
      .toSorted()
      .map(async (name): Promise<[string, string]> => [
        name,
        await readFile(path.join(folder, name), "utf-8"),
      ])
  );
  return Object.fromEntries(read);
};

/** A copy of the example's CLI inputs in `scratch`, laid out as in the repository. */
const project = async (scratch: string) => {
  const copy = path.join(scratch, "examples", "shadcn-atoms");
  await mkdir(path.join(copy, "src"), { recursive: true });
  const inputs = [
    "components.json",
    "package.json",
    "tsconfig.json",
    "src/index.css",
  ];
  await Promise.all([
    // tsconfig.json extends ../../tsconfig.base.json.
    cp(
      path.join(example, "..", "..", "tsconfig.base.json"),
      path.join(scratch, "tsconfig.base.json")
    ),
    ...inputs.map(async (file) => {
      await cp(path.join(example, file), path.join(copy, file));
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

await test("src/generated/ui is what the pinned shadcn CLI writes from registry-source", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "shadcn-regenerate-"));
  const registry = await serveRegistry();
  try {
    const [copy, stubs] = await Promise.all([
      project(scratch),
      stubManagers(scratch),
    ]);
    const env = {
      ...process.env,
      PATH: `${stubs}${path.delimiter}${process.env.PATH ?? ""}`,
      REGISTRY_URL: registry.url,
    };
    for (const names of batches) {
      // In order: what the CLI writes depends on it.
      // oxlint-disable-next-line no-await-in-loop
      await shadcn(["add", ...names, "--yes"], copy, env);
    }
    const [written, committed] = await Promise.all([
      files(path.join(copy, "src", "generated", "ui")),
      files(path.join(example, "src", "generated", "ui")),
    ]);
    assert.deepEqual(
      committed,
      written,
      "src/generated/ui is not the CLI's output: see the README's Regenerate section"
    );
  } finally {
    registry.close();
    await rm(scratch, { force: true, recursive: true });
  }
});
