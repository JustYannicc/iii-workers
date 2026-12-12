/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-return -- Vite and Tailwind are loaded from the caller’s console checkout. */
// Build a local fixture page using the real ADE console components.
// Usage: node ui/fixtures/preview.mjs <ADE web checkout> <destination>
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { resolve } = path;
const [adeWeb, destination] = process.argv.slice(2);
if (adeWeb === undefined || destination === undefined) {
  throw new Error("Pass the ADE web checkout and the fixture output directory");
}

const ade = resolve(adeWeb);
const output = resolve(destination);
const requireAde = createRequire(resolve(ade, "package.json"));
const { build } = await import(pathToFileURL(requireAde.resolve("vite")));
const { default: tailwind } = await import(
  pathToFileURL(requireAde.resolve("@tailwindcss/vite"))
);
const ui = resolve(import.meta.dirname, "..");
const requireGateway = createRequire(resolve(ui, "../package.json"));
const requireUi = (specifier) =>
  requireGateway.resolve(`@iii-dev/console-ui/${specifier}`);
const fromAde = (file) => resolve(ade, "src", file);
const fromUi = (file) => resolve(ui, file);

const consoleExports = [
  ["ui/Badge", "Badge"],
  ["ui/Button", "Button"],
  ["ui/ConfirmDialog", "useConfirm"],
  ["ui/EmptyState", "EmptyState"],
  ["ui/Input", "Input"],
  ["ui/LiveRegion", "LiveRegion"],
  ["ui/ModeToggle", "SegmentedControl"],
  ["ui/PageChrome", "PageShell, PageMain, PageHeader"],
  ["ui/Skeleton", "Skeleton"],
  ["ui/StatusDot", "StatusDot"],
  ["ui/StatusPanel", "StatusPanel"],
  ["ui/Surface", "Card"],
  ["shadcn/button", "Button as ShadcnButton"],
];

const files = {
  fixture: `import ${JSON.stringify(fromAde("index.css"))};
    import ${JSON.stringify(fromUi("styles.css"))};
    import ${JSON.stringify(fromUi("fixtures/preview.tsx"))};`,
  console: `${consoleExports
    .map(
      ([file, names]) =>
        `export { ${names} } from ${JSON.stringify(fromAde(`components/${file}.tsx`))};`
    )
    .join("\n")}
    export { default as uiClasses } from ${JSON.stringify(requireUi("ui-classes"))};`,
};

await mkdir(output, { recursive: true });
await build({
  root: ade,
  base: "./",
  configFile: false,
  publicDir: false,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [
    {
      name: "gateway-fixture",
      enforce: "pre",
      /** @param {string} id The module specifier passed by Vite. */
      resolveId(id) {
        if (id === resolve(ade, "gateway-fixture.tsx")) {
          return "\0fixture";
        }
        if (id === "@iii-dev/console-ui") {
          return "\0console";
        }
        if (id.startsWith("@iii-dev/console-ui/")) {
          return requireUi(id.slice("@iii-dev/console-ui/".length));
        }
        return null;
      },
      load(id) {
        switch (id) {
          case "\0fixture": {
            return files.fixture;
          }
          case "\0console": {
            return files.console;
          }
          default: {
            return null;
          }
        }
      },
    },
    tailwind(),
  ],
  resolve: { alias: { "@": fromAde("") }, dedupe: ["react", "react-dom"] },
  esbuild: { jsx: "automatic" },
  build: {
    emptyOutDir: false,
    outDir: output,
    cssCodeSplit: false,
    lib: {
      entry: resolve(ade, "gateway-fixture.tsx"),
      formats: ["es"],
      fileName: () => "port.js",
      cssFileName: "port",
    },
  },
});

await writeFile(
  resolve(output, "port.html"),
  `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Gateway Models fixture</title>
<script>
  const theme = new URLSearchParams(location.search).get("theme") || "light";
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
</script>
<link href="./port.css" rel="stylesheet">
<style>html, body, [data-iii-ui="gateway"] { height: 100%; margin: 0; }</style>
<div data-iii-ui="gateway"></div>
<script type="module" src="./port.js"></script>`
);
