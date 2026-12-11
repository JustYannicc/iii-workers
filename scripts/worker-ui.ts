// The rules for a worker's interfaces: what a page in iii's console, a view or an app needs from
// the worker it belongs to. A page calls its worker's functions with the worker's own contracts,
// so the contracts must reach a browser: no Node on the way there.
import { existsSync } from "node:fs";
import path from "node:path";

import { build } from "esbuild";

import { pendingFiles, tsFiles } from "./contract-imports.ts";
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

/** Files of this repository a page reaches that import Effect through a barrel. */
const barrelImporters = async (page: string) => {
  const found = new Set<string>();
  try {
    await build({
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
  } catch (error) {
    // A page that does not build is ui/build.mjs's to report; anything else is this check's bug.
    if (!(isRecord(error) && Array.isArray(error.errors))) {
      throw error;
    }
  }
  return [...found].toSorted();
};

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
  const barrels = existsSync(path.join(dir, "ui/page.tsx"))
    ? await barrelImporters(path.join(dir, "ui/page.tsx"))
    : [];
  return [
    ...imports,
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
