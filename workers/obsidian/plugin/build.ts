// Builds the Obsidian plugin into dist/ (main.js beside manifest.json), as one CommonJS bundle for
// a browser: Obsidian's mobile app has no Node, so the plugin may not need it there. Then proves
// it: the bundle is run with a browser's globals and a `require` that knows only "obsidian" and
// refuses every other module; the only Node modules its text names are those of `ws`, the desktop
// app's socket (src/socket.ts), which nothing asks for until the desktop app does; and the
// plugin's sync core, bundled the same way, runs a whole sync in that context against an in-memory
// vault, its pushed bytes and blob ids checked against Node's own SHA-1 from outside.
//   pnpm build:plugin
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

import { build } from "rolldown";
import type { BuildOptions, Plugin } from "rolldown";

import { licencesOnly, refuseUnresolved } from "../../../scripts/bundle.ts";

const here = import.meta.dirname;
const out = path.join(here, "dist");

/** The Node modules `ws` is made of, all of which Obsidian's desktop app has. */
const SOCKET_MODULES = [
  "buffer",
  "crypto",
  "events",
  "http",
  "https",
  "net",
  "querystring",
  "stream",
  "tls",
  "url",
  "util",
  "zlib",
];

await mkdir(out, { recursive: true });
const options = {
  // A Node module is one nothing answers in a browser, so importing one fails the build.
  onLog: refuseUnresolved,
  platform: "browser",
  transform: { target: "es2022" },
  // Its `paths` are for the type check: they would put the types of `ws` where `ws` belongs.
  tsconfig: false,
} satisfies BuildOptions;

/** The Node modules the plugin asks for: those of `ws`, and any other file's with its name. */
const askedBySocket: string[] = [];
const asking: string[] = [];
const whoAsks: Plugin = {
  buildEnd() {
    for (const file of this.getModuleIds()) {
      const module = this.getModuleInfo(file);
      const asked = [
        ...(module?.importedIds ?? []),
        ...(module?.dynamicallyImportedIds ?? []),
      ].filter((id) => builtinModules.includes(id.replace(/^node:/u, "")));
      if (file.includes("/node_modules/ws/")) {
        askedBySocket.push(...asked);
      } else {
        asking.push(...asked.map((id) => `${id} in ${file}`));
      }
    }
  },
  name: "who-asks",
};

await build({
  ...options,
  // `ws` tries the last two, native speed-ups, and goes on without them.
  external: ["obsidian", ...SOCKET_MODULES, "bufferutil", "utf-8-validate"],
  input: path.join(here, "src", "main.ts"),
  output: {
    codeSplitting: false,
    comments: licencesOnly,
    // Obsidian reads the plugin's class at `exports.default`.
    exports: "named",
    file: path.join(out, "main.js"),
    format: "cjs",
    // The sources are ES modules, which are strict; CommonJS is only when it says so.
    strict: true,
  },
  plugins: [whoAsks],
  // For a browser `ws` is a stub that throws; the desktop app takes the real one.
  resolve: { alias: { ws: createRequire(import.meta.url).resolve("ws") } },
  transform: {
    ...options.transform,
    // The SDK's `WebSocket` is the one src/socket.ts chooses.
    inject: { WebSocket: [path.join(here, "src", "socket.ts"), "WebSocket"] },
  },
});
await copyFile(
  path.join(here, "manifest.json"),
  path.join(out, "manifest.json")
);

const bundle = await readFile(path.join(out, "main.js"), "utf-8");
const named = builtinModules.filter(
  (name) =>
    (!SOCKET_MODULES.includes(name) && bundle.includes(`require("${name}")`)) ||
    bundle.includes(`require("node:${name}")`)
);
if (named.length > 0) {
  throw new Error(
    `the plugin bundle requires Node modules: ${named.join(", ")}`
  );
}
// And those of `ws` only from `ws`, so no code a phone runs can ask for one.
if (asking.length > 0) {
  throw new Error(`the plugin asks for Node modules: ${asking.join(", ")}`);
}
if (!askedBySocket.includes("http")) {
  throw new Error("the plugin bundle lacks `ws`, the desktop app's socket");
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
    Modal: Stand,
    Notice: Stand,
    Platform: { isDesktopApp: false, isMobile: true },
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
// A whole sync inside the same context: blob ids (Web Crypto), base64 (btoa), text detection
// (TextDecoder) and the core's own steps, with nothing of Node's to lean on.
const SELF_CHECK = `
import { createSync } from "./src/sync.ts";
import { emptyState } from "./src/types.ts";
globalThis.selfCheck = async () => {
  const pushed = [];
  const disk = new Map([
    ["Note.md", new TextEncoder().encode("\\uFEFFa note\\n")],
    ["photo.png", new Uint8Array([0, 1, 2, 255])],
  ]);
  const head = "0".repeat(40);
  const remote = {
    changes: async () => ({ changes: [], head, next: null }),
    conflicts: async () => ({ conflicts: [] }),
    hello: async () => ({ head: null }),
    push: async (input) => {
      pushed.push(input);
      return { commit: "1".repeat(40), conflict: null, head: "2".repeat(40), status: "landed" };
    },
    read: async () => { throw new Error("nothing to read"); },
    status: async () => ({ landing: null }),
  };
  const vault = {
    list: () => [...disk.keys()],
    read: async (path) => disk.get(path),
    trash: async () => false,
    write: async () => false,
  };
  let saved = emptyState;
  const report = await createSync({
    device: { id: "check", name: "check" },
    maxFileBytes: 1000000,
    operation: () => "check-operation",
    remote,
    store: { load: async () => saved, save: async (state) => { saved = state; } },
    vault,
  }).run();
  return JSON.stringify({ edits: pushed.flatMap((push) => push.edits), files: saved.files, pushed: report.pushed });
};
`;
const checkFile = path.join(here, "self-check.ts");
const checked = await build({
  ...options,
  input: checkFile,
  output: { codeSplitting: false, format: "iife" },
  plugins: [
    {
      load: (id) => (id === checkFile ? SELF_CHECK : null),
      name: "self-check",
      resolveId: (id) => (id === checkFile ? id : null),
    },
  ],
  write: false,
});
const checkBundle = checked.output[0].code;
/** The check's context: a browser's globals, and the function the check bundle leaves there. */
interface CheckContext {
  selfCheck?: () => Promise<string>;
}
const context: CheckContext & typeof web = { ...web };
vm.runInNewContext(checkBundle, context);
const gitBlob = (bytes: Uint8Array) =>
  createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
const note = new TextEncoder().encode("\uFEFFa note\n");
const expected = JSON.stringify({
  edits: [
    { content: "\uFEFFa note\n", path: "Note.md" },
    { content: "AAEC/w==", encoding: "base64", path: "photo.png" },
  ],
  // Kept by identity, as the vault compares names; sent by the device's own spelling.
  files: {
    "note.md": { at: "1".repeat(40), blob: gitBlob(note) },
    "photo.png": {
      at: "1".repeat(40),
      blob: gitBlob(Uint8Array.from([0, 1, 2, 255])),
    },
  },
  pushed: 2,
});
const answer = context.selfCheck === undefined ? "" : await context.selfCheck();
if (answer !== expected) {
  throw new Error(
    `the sync core did not sync in a context without Node: ${answer}`
  );
}
console.log(
  `built ${path.relative(process.cwd(), out)}/main.js (${bundle.length} bytes): loads and syncs without Node`
);
