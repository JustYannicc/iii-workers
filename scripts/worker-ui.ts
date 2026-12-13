// The rules for a worker's interfaces: what a page in iii's console, a view or an app needs from
// the worker it belongs to. A page calls its worker's functions with the worker's own contracts,
// so the contracts must reach a browser: no Node on the way there.
import { existsSync } from "node:fs";
import path from "node:path";

import { build } from "esbuild";

import { pendingFiles, tsFiles } from "./contract-imports.ts";
import { SLOTS } from "./stock-workers.ts";
import { isRecord } from "./worker-shape.ts";

const root = path.resolve(import.meta.dirname, "..");

/** The module an esbuild error could not resolve, if that is what it says. */
const unresolved = (text: string) =>
  /Could not resolve "(?<module>[^"]+)"/u.exec(text)?.groups?.module;

/** Why src/contracts.ts does not bundle for a browser: modules it cannot reach there, and other errors. */
const browserBlockers = async (contracts: string) => {
  try {
    await build({
      bundle: true,
      entryPoints: [contracts],
      format: "esm",
      logLevel: "silent",
      platform: "browser",
      write: false,
    });
    return { modules: [], others: [] };
  } catch (error) {
    // esbuild fails with a BuildFailure, whose `errors` each have a `text`.
    const found: unknown[] =
      isRecord(error) && Array.isArray(error.errors) ? error.errors : [error];
    const texts = found.map((one) =>
      isRecord(one) && typeof one.text === "string" ? one.text : String(one)
    );
    return {
      modules: [
        ...new Set(
          texts.flatMap((text) => {
            const module = unresolved(text);
            return module === undefined ? [] : [module];
          })
        ),
      ].toSorted(),
      others: texts.filter((text) => unresolved(text) === undefined),
    };
  }
};

// What iii's console serves through its import map (`workerUiExternals` in @iii-dev/console-ui's
// build driver): never in a page's bundle, so never followed here.
const CONSOLE_SHARED = [
  "react",
  "react-dom",
  "lucide-react",
  "@iii-dev/console-ui",
];
const shared = (specifier: string) =>
  CONSOLE_SHARED.some(
    (name) => specifier === name || specifier.startsWith(`${name}/`)
  );
// What the plugin below looks at: Effect's barrels and the console's shared modules. esbuild runs
// a plugin's filter as a Go regular expression, which has no `u` flag.
// oxlint-disable-next-line require-unicode-regexp
const FOLLOWED = new RegExp(`^(?:effect|${CONSOLE_SHARED.join("|")})(?:/|$)`);

/**
 * The page bundled as the console loads it (the console's shared modules and Effect's barrels
 * left out): its text, and the files of this repository that import Effect through a barrel.
 */
const pageBundle = async (page: string) => {
  const found = new Set<string>();
  let text = "";
  try {
    const result = await build({
      bundle: true,
      entryPoints: [page],
      format: "esm",
      jsx: "automatic",
      logLevel: "silent",
      platform: "browser",
      plugins: [
        {
          name: "effect-barrels",
          setup: (bundler) => {
            bundler.onResolve({ filter: FOLLOWED }, (args) => {
              if (shared(args.path)) {
                return { external: true, path: args.path };
              }
              if (/^effect(?:\/reactivity)?$/u.test(args.path)) {
                if (
                  !path
                    .relative(root, args.importer)
                    .split(path.sep)
                    .includes("node_modules")
                ) {
                  found.add(args.importer);
                }
                return { external: true, path: args.path };
              }
              return null;
            });
          },
        },
      ],
      write: false,
    });
    text = result.outputFiles.map((file) => file.text).join("\n");
  } catch (error) {
    // A page that does not build is ui/build.mjs's to report; anything else is this check's bug.
    if (!(isRecord(error) && Array.isArray(error.errors))) {
      throw error;
    }
  }
  return { barrels: [...found].toSorted(), text };
};

// Function ids a page may hold besides its own worker's: the browser-side handlers a page
// registers itself, by the console's convention (`iii::`) and by iii-effect-ui's.
const HANDLER_NAMESPACES = new Set(["iii", "iii-effect-ui"]);

/**
 * Function ids in a page's bundle that belong to another worker: string literals that are an id
 * whole, as a contract's `id` or a call's first argument is, including one esbuild folded from a
 * concatenation of literals and one inside an object. An id named inside a sentence (a
 * description that says what observes what) is prose, not a contract or a call. An id built
 * while the page runs (a template literal with a variable, `join("::")`) is not seen: this stops
 * a careless import, and the rule that a page calls its own worker's functions only is the
 * AGENTS.md line, not this check.
 */
export const foreignIds = (text: string, worker: string) =>
  [
    ...new Set(
      [
        ...text.matchAll(
          /(?<quote>["'`])(?<id>(?<space>[a-z0-9][a-z0-9-]*)::[A-Za-z][A-Za-z0-9:_-]*)\k<quote>/gu
        ),
      ]
        .filter(
          (match) =>
            match.groups?.space !== worker &&
            !HANDLER_NAMESPACES.has(match.groups?.space ?? "")
        )
        .map((match) => match.groups?.id ?? "")
    ),
  ].toSorted();

/** The problems of a worker's interfaces; a worker without ui/ has only the import rule. */
export const uiProblems = async (dir: string) => {
  const imports = pendingFiles(tsFiles(path.join(dir, "src"))).map(
    (file) =>
      `${path.relative(dir, file)} imports from "iii-effect" what "iii-effect/contract" has. Fix: node scripts/contract-imports.ts`
  );
  if (!existsSync(path.join(dir, "ui"))) {
    return imports;
  }
  const { modules, others } = await browserBlockers(
    path.join(dir, "src/contracts.ts")
  );
  const { barrels, text } = existsSync(path.join(dir, "ui/page.tsx"))
    ? await pageBundle(path.join(dir, "ui/page.tsx"))
    : { barrels: [], text: "" };
  const worker = path.basename(dir);
  // A stock layer's slot this worker serves (SLOTS) is its own function, under the layer's id.
  const foreign = foreignIds(text, worker).filter(
    (id) => SLOTS.get(id) !== worker
  );
  return [
    ...imports,
    ...(foreign.length === 0
      ? []
      : [
          `its page holds other workers' function ids (${foreign.slice(0, 5).join(", ")}${foreign.length > 5 ? ", …" : ""}): a page calls its own worker's functions only, and carries no other worker's contracts. Fix: import what the page needs from a module that defines no other worker's functions (a service's failures and account field: "connect/service-contract")`,
        ]),
    ...(barrels.length === 0
      ? []
      : [
          `its page reaches Effect through a barrel in ${barrels.map((file) => path.relative(dir, file)).join(", ")}, which carries all of each module into the page. Fix: node scripts/effect-imports.ts on those files (import * as Schema from "effect/Schema")`,
        ]),
    ...(modules.length === 0
      ? []
      : [
          `its page cannot import src/contracts.ts: in a browser it reaches ${modules.join(", ")}. Fix: contracts import from "iii-effect/contract" and other contract modules, never from a module that needs Node`,
        ]),
    ...(others.length === 0
      ? []
      : [
          `src/contracts.ts does not bundle for its page: ${others.join("; ")}`,
        ]),
  ];
};
