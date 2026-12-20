// Builds the Obsidian plugin into dist/ (main.js beside manifest.json), as one CommonJS bundle for
// a browser: Obsidian's mobile app has no Node, so neither may the plugin. Then proves it: the
// bundle is run with a browser's globals and a `require` that knows only "obsidian" and refuses
// every other module, and its text may name no Node built-in.
//   pnpm build:plugin
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import path from "node:path";
import vm from "node:vm";

import { build } from "esbuild";

const here = import.meta.dirname;
const out = path.join(here, "dist");

await mkdir(out, { recursive: true });
await build({
  bundle: true,
  entryPoints: [path.join(here, "src", "main.ts")],
  external: ["obsidian"],
  format: "cjs",
  logLevel: "warning",
  outfile: path.join(out, "main.js"),
  platform: "browser",
  target: "es2022",
});
await copyFile(
  path.join(here, "manifest.json"),
  path.join(out, "manifest.json")
);

const bundle = await readFile(path.join(out, "main.js"), "utf-8");
const named = builtinModules.filter(
  (name) =>
    bundle.includes(`require("${name}")`) ||
    bundle.includes(`require("node:${name}")`)
);
if (named.length > 0) {
  throw new Error(
    `the plugin bundle requires Node modules: ${named.join(", ")}`
  );
}
/** Obsidian's classes, as far as loading the bundle needs them: something to extend. */
class Stand {
  readonly obsidian = "stand-in";
}
const refused: string[] = [];
/** What the bundle's CommonJS wrapper fills in: the plugin's class as its default export. */
interface Loaded {
  exports: { default?: unknown };
}
const module: Loaded = { exports: {} };
const requireOnlyObsidian = (name: string) => {
  if (name !== "obsidian") {
    refused.push(name);
    throw new Error(`the plugin bundle required ${name}`);
  }
  // What a class extends must be a class; nothing runs until Obsidian loads the plugin.
  return {
    Notice: Stand,
    Platform: { isMobile: false },
    Plugin: Stand,
    PluginSettingTab: Stand,
    Setting: Stand,
  };
};
// What a browser has, and nothing of Node's (no process, Buffer or require beyond the stand-in).
const web = {
  AbortController,
  TextDecoder,
  TextEncoder,
  URL,
  WebSocket,
  atob,
  btoa,
  clearTimeout,
  console,
  crypto,
  queueMicrotask,
  setTimeout,
};
vm.runInNewContext(bundle, {
  ...web,
  exports: module.exports,
  module,
  require: requireOnlyObsidian,
});
if (refused.length > 0 || module.exports.default === undefined) {
  throw new Error("the plugin bundle does not load in a context without Node");
}
console.log(
  `built ${path.relative(process.cwd(), out)}/main.js (${bundle.length} bytes), no Node modules`
);
