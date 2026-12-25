// A page built on the kit with iii's buildWorkerUi: the build passes iii's own checks (scoped
// sheet, known tokens, strict lint, which would end the process otherwise), its sheet holds the
// kit's rules for the classes the page uses and the page's own rule after them, and Base UI's
// portals land in the page's root.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildWorkerUi,
  workerUiExternalsPlugin,
} from "@iii-dev/console-ui/build-worker-ui";
import { build } from "esbuild";
import type { Plugin } from "esbuild";
import { pageModules } from "iii-effect-ui/page-modules";
import { test } from "vitest";

import {
  buildConsoleBlocksPage,
  consoleBlocksPlugin,
  portalPatched,
} from "../src/build.ts";

const root = fileURLToPath(new URL("fixture/", import.meta.url));

/** `pattern` as esbuild takes a filter: Go's regular expressions have no `u` flag. */
const forEsbuild = (pattern: RegExp) =>
  new RegExp(pattern.source, pattern.flags.replace("u", ""));

test("a page on the kit builds with buildWorkerUi, its sheet scoped and themed by the console", async ({
  onTestFinished,
}) => {
  const outdir = await mkdtemp(path.join(tmpdir(), "console-blocks-build-"));
  onTestFinished(async () => {
    await rm(outdir, { force: true, recursive: true });
  });
  await buildConsoleBlocksPage({
    outdir,
    root,
    scope: "fixture",
    watch: false,
  });
  const [css, js] = await Promise.all([
    readFile(path.join(outdir, "styles.css"), "utf-8"),
    readFile(path.join(outdir, "page.js"), "utf-8"),
  ]);
  // shadcn's variables, each a console token, on the page's element.
  assert.match(
    css,
    /\[data-iii-ui=fixture\] \[data-console-blocks\]\{[^}]*--primary:var\(--color-accent\)/u
  );
  // The page's own class names and the blocks' are compiled; nothing it does not use is.
  assert.match(css, /\[data-iii-ui=fixture\] \[data-console-blocks\] \.p-4\{/u);
  assert.match(
    css,
    /\[data-iii-ui=fixture\] \[data-console-blocks\] \.bg-primary\{background-color:var\(--primary\)/u
  );
  assert.match(
    css,
    /\[data-iii-ui=fixture\] \[data-console-blocks\] \.rounded-lg\{border-radius:var\(--radius-lg\)/u
  );
  assert.doesNotMatch(css, /\.grid-cols-12\{/u);
  // The page's own sheet comes after the kit's.
  assert.ok(css.indexOf(".fixture-own") > css.indexOf(".bg-primary"));
  // Base UI's portals go to the page's root, never to document.body.
  assert.match(js, /data-console-blocks-portals/u);
  // No CommonJS module that requires React is left: the console serves React as an ES module.
  assert.doesNotMatch(js, /Dynamic require of/u);
});

test("a class name only in a page's body, which loads when the page is opened, is in the page's sheet", async ({
  onTestFinished,
}) => {
  const outdir = await mkdtemp(path.join(tmpdir(), "console-blocks-opened-"));
  onTestFinished(async () => {
    await rm(outdir, { force: true, recursive: true });
  });
  await buildConsoleBlocksPage({
    outdir,
    plugins: [
      pageModules({ modules: { "page-body.tsx": [] }, scope: "opened" }),
    ],
    root: fileURLToPath(new URL("opened/", import.meta.url)),
    scope: "opened",
    watch: false,
  });
  const [css, js] = await Promise.all([
    readFile(path.join(outdir, "styles.css"), "utf-8"),
    readFile(path.join(outdir, "page.js"), "utf-8"),
  ]);
  assert.doesNotMatch(js, /grid-cols-7/u);
  assert.match(
    css,
    /\[data-iii-ui=opened\] \[data-console-blocks\] \.grid-cols-7\{/u
  );
});

test("a page outside any worker builds from its folder into an out folder, its blocks on the kit's components", async ({
  onTestFinished,
}) => {
  const outdir = await mkdtemp(path.join(tmpdir(), "console-blocks-outside-"));
  onTestFinished(async () => {
    await rm(outdir, { force: true, recursive: true });
  });
  await buildConsoleBlocksPage({
    outdir,
    root: fileURLToPath(new URL("outside/", import.meta.url)),
    scope: "outside",
    watch: false,
  });
  const css = await readFile(path.join(outdir, "styles.css"), "utf-8");
  // The card its own block draws through `@/components/ui/card`, its own class names, and the
  // build resolving `cn` through `@/lib/utils`, which it would fail without.
  assert.match(
    css,
    /\[data-iii-ui=outside\] \[data-console-blocks\] \.bg-card\{background-color:var\(--card\)/u
  );
  assert.match(
    css,
    /\[data-iii-ui=outside\] \[data-console-blocks\] \.tabular-nums\{/u
  );
  assert.match(
    css,
    /\[data-iii-ui=outside\] \[data-console-blocks\] \.text-muted-foreground\{/u
  );
  assert.match(
    css,
    /\[data-iii-ui=outside\] \[data-console-blocks\]\{[^}]*--card:var\(--color-paper-2\)/u
  );
});

test("Base UI's popups go to the page's portal root, and use-sync-external-store is an ES module", async () => {
  const result = await build({
    absWorkingDir: root,
    bundle: true,
    entryPoints: ["page.tsx"],
    format: "esm",
    jsx: "automatic",
    logLevel: "silent",
    metafile: true,
    plugins: [
      workerUiExternalsPlugin(),
      consoleBlocksPlugin({ root, scope: "fixture" }),
    ],
    write: false,
  });
  const js = result.outputFiles.map((file) => file.text).join("\n");
  const inputs = Object.keys(result.metafile.inputs);
  assert.match(js, /\?\? parentPortalNode \?\? portalRoot\("fixture"\)/u);
  assert.ok(inputs.some((file) => file.endsWith("src/portal.ts")));
  assert.ok(inputs.some((file) => file.endsWith("src/sync-external-store.ts")));
  assert.ok(!inputs.some((file) => file.includes("use-sync-external-store/")));
});

test("a page that imports a module its console serves builds, the kit's own bundle leaving it out too", async ({
  onTestFinished,
}) => {
  const outdir = await mkdtemp(path.join(tmpdir(), "console-blocks-external-"));
  onTestFinished(async () => {
    await rm(outdir, { force: true, recursive: true });
  });
  await buildConsoleBlocksPage({
    extraExternal: ["a-module-the-console-serves"],
    outdir,
    root: fileURLToPath(new URL("external/", import.meta.url)),
    scope: "external",
    watch: false,
  });
  const [css, js] = await Promise.all([
    readFile(path.join(outdir, "styles.css"), "utf-8"),
    readFile(path.join(outdir, "page.js"), "utf-8"),
  ]);
  assert.match(
    css,
    /\[data-iii-ui=external\] \[data-console-blocks\] \.mx-2\{/u
  );
  assert.match(js, /from"a-module-the-console-serves"/u);
});

test("a page reached through a link, whose sheet imports another, keeps the kit's sheet and its import", async ({
  onTestFinished,
}) => {
  const scratch = await mkdtemp(path.join(tmpdir(), "console-blocks-link-"));
  onTestFinished(async () => {
    await rm(scratch, { force: true, recursive: true });
  });
  const linked = path.join(scratch, "page");
  await symlink(fileURLToPath(new URL("imports/", import.meta.url)), linked);
  const outdir = path.join(scratch, "out");
  await buildConsoleBlocksPage({
    outdir,
    root: linked,
    scope: "imports",
    watch: false,
  });
  const css = await readFile(path.join(outdir, "styles.css"), "utf-8");
  assert.match(css, /\[data-iii-ui=imports\] \[data-console-blocks\] \.m-1\{/u);
  assert.match(css, /\.imports-more\{/u);
  assert.match(css, /\.imports-own\{/u);
  assert.doesNotMatch(css, /@import/u);
  assert.ok(css.indexOf(".m-1{") < css.indexOf(".imports-more{"));
});

test("Base UI's portal fallback is swapped exactly once, or the build stops", () => {
  const source =
    "const c = (p && p.current) ?? parentPortalNode ?? document.body;";
  const patched = portalPatched(source, "fixture");
  assert.match(
    patched,
    /\?\? parentPortalNode \?\? __consoleBlocksPortalRoot\("fixture"\);/u
  );
  assert.throws(
    () => portalPatched("const c = document.body;", "fixture"),
    /has 0/u
  );
});

test("a build that writes nothing hands back its sheet with the escaped commas rewritten", async () => {
  const result = await build({
    absWorkingDir: root,
    bundle: true,
    entryPoints: ["page.tsx", "styles.css"],
    format: "esm",
    jsx: "automatic",
    logLevel: "silent",
    outdir: "out",
    plugins: [
      workerUiExternalsPlugin(),
      consoleBlocksPlugin({ root, scope: "fixture", sheetEntry: true }),
    ],
    write: false,
  });
  const sheets = result.outputFiles.filter((file) =>
    file.path.endsWith(".css")
  );
  assert.equal(sheets.length, 1);
  const [sheet] = sheets;
  assert.ok(sheet);
  assert.ok(sheet.text.includes(String.raw`\2c `));
  assert.ok(!sheet.text.includes(String.raw`\,`));
  assert.equal(new TextDecoder().decode(sheet.contents), sheet.text);
});

test("a page that imports a sheet from its script builds, that sheet beside the kit's", async ({
  onTestFinished,
}) => {
  const outdir = await mkdtemp(path.join(tmpdir(), "console-blocks-script-"));
  onTestFinished(async () => {
    await rm(outdir, { force: true, recursive: true });
  });
  await buildConsoleBlocksPage({
    outdir,
    root: fileURLToPath(new URL("script-sheet/", import.meta.url)),
    scope: "script-sheet",
    watch: false,
  });
  const [kit, own] = await Promise.all([
    readFile(path.join(outdir, "styles.css"), "utf-8"),
    readFile(path.join(outdir, "page.css"), "utf-8"),
  ]);
  assert.match(
    kit,
    /\[data-iii-ui=script-sheet\] \[data-console-blocks\] \.inline-flex\{/u
  );
  assert.match(own, /\[data-iii-ui=script-sheet\] \.extra\{/u);
});

test("the plugin on its own rewrites the sheet it wrote, wherever the build runs from", async ({
  onTestFinished,
}) => {
  const outdir = await mkdtemp(path.join(tmpdir(), "console-blocks-plugin-"));
  onTestFinished(async () => {
    await rm(outdir, { force: true, recursive: true });
  });
  // Run from the folder above the page's, and with no metafile asked for.
  await build({
    absWorkingDir: path.dirname(root),
    bundle: true,
    entryPoints: ["fixture/page.tsx", "fixture/styles.css"],
    format: "esm",
    jsx: "automatic",
    logLevel: "silent",
    outdir,
    plugins: [
      workerUiExternalsPlugin(),
      consoleBlocksPlugin({ root, scope: "fixture", sheetEntry: true }),
    ],
  });
  const sheet = await readFile(path.join(outdir, "styles.css"), "utf-8");
  assert.ok(sheet.includes(String.raw`\2c `));
  assert.ok(!sheet.includes(String.raw`\,`));
});

test("the plugin on its own bundles as the build does, an external of the build's own left out", async ({
  onTestFinished,
}) => {
  const outdir = await mkdtemp(path.join(tmpdir(), "console-blocks-own-"));
  onTestFinished(async () => {
    await rm(outdir, { force: true, recursive: true });
  });
  const external = fileURLToPath(new URL("external/", import.meta.url));
  await build({
    absWorkingDir: external,
    bundle: true,
    entryPoints: ["page.tsx", "styles.css"],
    external: [
      "a-module-the-console-serves",
      "react",
      "react/jsx-runtime",
      "@iii-dev/console-ui",
    ],
    format: "esm",
    jsx: "automatic",
    logLevel: "silent",
    outdir,
    plugins: [
      consoleBlocksPlugin({
        root: external,
        scope: "external",
        sheetEntry: true,
      }),
    ],
  });
  const sheet = await readFile(path.join(outdir, "styles.css"), "utf-8");
  assert.match(
    sheet,
    /\[data-iii-ui=external\] \[data-console-blocks\] \.mx-2 \{/u
  );
});

const virtualPage = fileURLToPath(new URL("virtual/", import.meta.url));
const labelPlugin = (name: string): Plugin => ({
  name,
  setup: (esbuild) => {
    esbuild.onResolve({ filter: forEsbuild(/^virtual:label$/u) }, () => ({
      namespace: "virtual",
      path: "label.ts",
    }));
    esbuild.onLoad({ filter: forEsbuild(/.*/u), namespace: "virtual" }, () => ({
      contents: 'export const label = "Label";',
      loader: "ts",
    }));
  },
});

test("the page scan keeps a caller's resolver even when its name matches the console's checks", async ({
  onTestFinished,
}) => {
  const outdir = await mkdtemp(path.join(tmpdir(), "console-blocks-resolver-"));
  onTestFinished(async () => {
    await rm(outdir, { force: true, recursive: true });
  });
  await buildConsoleBlocksPage({
    outdir,
    plugins: [labelPlugin("worker-ui-checks")],
    root: virtualPage,
    scope: "virtual",
    watch: false,
  });
  assert.match(await readFile(path.join(outdir, "page.js"), "utf-8"), /Label/u);
  assert.match(
    await readFile(path.join(outdir, "styles.css"), "utf-8"),
    /\.mx-3\{/u
  );
});

test("the standalone plugin leaves the console driver's output checks on the build that writes files", async ({
  onTestFinished,
}) => {
  const outdir = await mkdtemp(path.join(tmpdir(), "console-blocks-driver-"));
  onTestFinished(async () => {
    await rm(outdir, { force: true, recursive: true });
  });
  await buildWorkerUi({
    lint: { disable: ["tailwind-in-worker"], strict: true },
    outdir,
    plugins: [
      consoleBlocksPlugin({
        root: virtualPage,
        scope: "virtual",
        sheetEntry: true,
      }),
      labelPlugin("label"),
    ],
    root: virtualPage,
    scope: "virtual",
    watch: false,
  });
  assert.match(
    await readFile(path.join(outdir, "styles.css"), "utf-8"),
    /\.mx-3\{/u
  );
});

test("the plugin on its own reads a module another plugin serves and a file the build injects", async ({
  onTestFinished,
}) => {
  const outdir = await mkdtemp(path.join(tmpdir(), "console-blocks-virtual-"));
  onTestFinished(async () => {
    await rm(outdir, { force: true, recursive: true });
  });
  await build({
    absWorkingDir: virtualPage,
    bundle: true,
    entryPoints: ["page.tsx", "styles.css"],
    format: "esm",
    inject: ["./injected.ts"],
    jsx: "automatic",
    logLevel: "silent",
    outdir,
    plugins: [
      workerUiExternalsPlugin(),
      labelPlugin("console-blocks"),
      consoleBlocksPlugin({
        root: virtualPage,
        scope: "virtual",
        sheetEntry: true,
      }),
    ],
  });
  const sheet = await readFile(path.join(outdir, "styles.css"), "utf-8");
  assert.match(
    sheet,
    /\[data-iii-ui=virtual\] \[data-console-blocks\] \.mx-3 \{/u
  );
  assert.match(
    sheet,
    /\[data-iii-ui=virtual\] \[data-console-blocks\] \.m-7 \{/u
  );
});

test("a page rule outside <Blocks> that names a variable only the kit declares stops the build", async () => {
  const page = fileURLToPath(new URL("kit-variable/", import.meta.url));
  await assert.rejects(
    build({
      absWorkingDir: page,
      bundle: true,
      entryPoints: ["page.tsx", "styles.css"],
      format: "esm",
      jsx: "automatic",
      logLevel: "silent",
      outdir: "out",
      plugins: [
        workerUiExternalsPlugin(),
        consoleBlocksPlugin({
          root: page,
          scope: "kit-variable",
          sheetEntry: true,
        }),
      ],
      write: false,
    }),
    /\.mine \{ background: var\(--color-card\) \}/u
  );
});
