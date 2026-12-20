// The rules for a worker's interfaces: what a page in iii's console, a view or an app needs from
// the worker it belongs to. A page calls its worker's functions with the worker's own contracts,
// so the contracts must reach a browser: no Node on the way there.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { traverseFast } from "@babel/types";
import type { File, ImportDeclaration, JSXElement } from "@babel/types";
import { build } from "esbuild";

import { pendingFiles, tsFiles } from "./contract-imports.ts";
import { parseFile, UnparsedError } from "./source-tree.ts";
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

const KIT_BUILD = /\bbuildConsoleBlocksPage\s*\(/u;
const PLAIN_BUILD = /\bbuildWorkerUi\s*\(/u;
// A static, side-effect or dynamic import of the kit.
const KIT_IMPORT = /(?:from\s+|import\s*\(?\s*)["']console-blocks\//u;
const KIT_ROOT =
  /from\s+["']console-blocks\/react["'][\s\S]*<Blocks\b|<Blocks\b[\s\S]*from\s+["']console-blocks\/react["']/u;
// `strict: true` within the `lint` object (one level of objects inside it, such as `allow`).
const STRICT_LINT = /\blint:\s*\{(?:[^{}]|\{[^{}]*\})*?\bstrict:\s*true\b/u;
// Read as words, so a shorthand property (`{ disable }`, `{ strictTokens }`) counts as written.
const LOOSE_LINT = /\blint\s*:\s*false\b|\bdisable\b/u;
// iii's options that let a global selector, a foreign keyframe or an unknown token through:
// either of the first two at all, and strictTokens unless it is written `true`.
const LOOSE_CHECKS =
  /\b(?:allowUnscopedSelectors|keyframePrefixes)\b|\bstrictTokens\b(?!\s*:\s*true\b)/u;
// Comments out of a script before it is read, so a rule quoted in one counts for nothing.
// A string is read whole first, so `//` inside one (a URL, a define) is no comment.
const COMMENTS =
  /(?<string>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu;

/** `text` with its comments left out and its strings kept whole. */
const uncommented = (text: string) =>
  text.replaceAll(
    COMMENTS,
    (_whole: string, string: string | undefined) => string ?? ""
  );

/**
 * Read from the text, not followed through the page: `<Blocks>` in one file counts for the page.
 * How a page builds: one that draws with console-blocks (any of its files imports the kit)
 * builds with the kit's buildConsoleBlocksPage alone, which compiles the kit's sheet for it and
 * holds iii's checks, and renders its blocks inside the kit's <Blocks>, the only place the kit's
 * rules reach; one on iii's buildWorkerUi lints with `strict: true`, nothing turned off, and loosens none of iii's checks of its sheet. `buildScript` is ui/build.mjs, `sources` the page's own files.
 */
export const pageBuildProblems = (
  buildScript: string,
  sources: readonly string[]
) => {
  const script = uncommented(buildScript);
  const code = sources.map(uncommented);
  const drawsBlocks = code.some((source) => KIT_IMPORT.test(source));
  const noRoot =
    drawsBlocks && !code.some((source) => KIT_ROOT.test(source))
      ? [
          'its page draws with console-blocks but renders no <Blocks>, so the kit\'s rules reach none of its blocks. Fix: draw the blocks inside <Blocks> from "console-blocks/react", as workers/greeter/ui/src/page.tsx does',
        ]
      : [];
  if (KIT_BUILD.test(script) && !PLAIN_BUILD.test(script)) {
    return drawsBlocks
      ? noRoot
      : [
          "ui/build.mjs builds on console-blocks, which lets Tailwind class names through iii's lint, but the page draws no block. Fix: buildWorkerUi({ lint: { strict: true }, root, scope }) for a page of iii's own components",
        ];
  }
  if (drawsBlocks) {
    return [
      ...noRoot,
      'its page draws with console-blocks, but ui/build.mjs does not build with it alone, so the blocks would have no sheet or iii\'s checks could be loosened. Fix: import { buildConsoleBlocksPage } from "console-blocks/build" and call only it, as workers/greeter/ui/build.mjs does',
    ];
  }
  if (!PLAIN_BUILD.test(script)) {
    return [
      "ui/build.mjs calls neither buildWorkerUi nor buildConsoleBlocksPage, so none of iii's checks run on its page. Fix: buildWorkerUi({ lint: { strict: true }, root, scope }), or buildConsoleBlocksPage({ root, scope }) for a page on console-blocks",
    ];
  }
  return [
    ...(STRICT_LINT.test(script) && !LOOSE_LINT.test(script)
      ? []
      : [
          "ui/build.mjs lints its page with less than `lint: { strict: true }`: iii's design rules hold for every page. Fix: buildWorkerUi({ lint: { strict: true }, root, scope }), or build on console-blocks with buildConsoleBlocksPage",
        ]),
    ...(LOOSE_CHECKS.test(script)
      ? [
          "ui/build.mjs loosens iii's checks of its sheet (allowUnscopedSelectors, keyframePrefixes or strictTokens: false), so a rule could reach past the page or name a token the console lacks. Fix: drop the option and scope the rule under the page's [data-iii-ui], as iii's checks ask",
        ]
      : []),
  ];
};

const PAGE_CONVENTION =
  'Use <PageMain><PageScroll>…</PageScroll></PageMain> with only whitespace beside PageScroll. Omit spread props and the children, className and style attributes on both tags. Import both by name in this file.\nimport { PageMain } from "@iii-dev/console-ui";\nimport { PageScroll } from "iii-effect-ui/react";';

// Repository-relative file → reason it needs another shape.
const PAGE_SCROLL_EXCEPTIONS: ReadonlyMap<string, string> = new Map();

const pageTags = new Map([
  ["PageMain", "@iii-dev/console-ui"],
  ["PageScroll", "iii-effect-ui/react"],
]);

const pageImports = (declaration: ImportDeclaration, names: Set<string>) => {
  for (const spec of declaration.specifiers) {
    const local = spec.local.name;
    const imported =
      spec.type === "ImportSpecifier" ? spec.imported : undefined;
    const name =
      imported?.type === "Identifier" ? imported.name : imported?.value;
    if (!pageTags.has(local) && !pageTags.has(name ?? "")) {
      continue;
    }
    if (
      spec.type !== "ImportSpecifier" ||
      name !== local ||
      spec.importKind === "type" ||
      declaration.importKind === "type" ||
      declaration.source.value !== pageTags.get(local)
    ) {
      return false;
    }
    names.add(local);
  }
  return true;
};

const forbiddenProps = new Set(["children", "className", "style"]);
const literalPane = (element: JSXElement) => {
  const children = element.children.filter(
    (child) => child.type !== "JSXText" || child.value.trim() !== ""
  );
  const [only] = children;
  return (
    children.length === 1 &&
    only?.type === "JSXElement" &&
    only.openingElement.name.type === "JSXIdentifier" &&
    only.openingElement.name.name === "PageScroll"
  );
};

// Only literal tags count. Never follow a binding, render a component or inspect CSS.
const followsConvention = (tree: File) => {
  const names = new Set<string>();
  for (const statement of tree.program.body) {
    if (
      statement.type === "ImportDeclaration" &&
      !pageImports(statement, names)
    ) {
      return false;
    }
  }
  const invalid = traverseFast(tree, (node) => {
    if (node.type === "ImportDeclaration") {
      return traverseFast.skip;
    }
    // A reference outside JSX could alias, shadow or re-export one of the two tags.
    if (
      (node.type === "Identifier" && pageTags.has(node.name)) ||
      (node.type === "JSXMemberExpression" &&
        (pageTags.has(node.property.name) ||
          (node.object.type === "JSXIdentifier" &&
            pageTags.has(node.object.name)))) ||
      (node.type === "ExportAllDeclaration" &&
        (node.source.value === "@iii-dev/console-ui" ||
          node.source.value === "iii-effect-ui/react"))
    ) {
      return traverseFast.stop;
    }
    if (node.type !== "JSXElement") {
      return;
    }
    const { name, attributes } = node.openingElement;
    if (name.type !== "JSXIdentifier" || !pageTags.has(name.name)) {
      return;
    }
    const invalidTag =
      !names.has(name.name) ||
      attributes.some(
        (attr) =>
          attr.type === "JSXSpreadAttribute" ||
          (attr.name.type === "JSXIdentifier" &&
            forbiddenProps.has(attr.name.name))
      ) ||
      (name.name === "PageMain" && !literalPane(node));
    return invalidTag ? traverseFast.stop : undefined;
  });
  return !invalid;
};

export const pageScrollProblems = (
  scripts: readonly (
    | string
    | { readonly path: string; readonly text: string }
  )[]
) =>
  scripts.flatMap((source) => {
    const file = isRecord(source) ? source : { path: "page.tsx", text: source };
    if (PAGE_SCROLL_EXCEPTIONS.has(file.path)) {
      return [];
    }
    const tree = parseFile(file.path, file.text);
    if (tree instanceof UnparsedError) {
      return [tree.message];
    }
    return followsConvention(tree) ? [] : [`${file.path}: ${PAGE_CONVENTION}`];
  });

// Build output and installed packages, which are no page's own files.
const NOT_OWN = /(?:^|[\\/])(?:dist|node_modules)(?:[\\/]|$)/u;
// What the console draws: the page's own files, its fixtures (previews outside the console) left out.
const NOT_DRAWN = /(?:^|[\\/])(?:dist|node_modules|fixtures)(?:[\\/]|$)/u;

/** The page's own files under ui/ of one kind, outside the folders `skip` names. */
const pageFiles = (ui: string, kind: RegExp, skip = NOT_OWN) =>
  readdirSync(ui, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        kind.test(entry.name) &&
        !skip.test(path.relative(ui, entry.parentPath))
    )
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      return {
        path: path.relative(root, file),
        text: readFileSync(file, "utf-8"),
      };
    });

/** The page's own files under ui/: what its build lints, without its build output. */
const pageSources = (ui: string): string[] =>
  pageFiles(ui, /\.(?:tsx?|css)$/u).map((file) => file.text);

export const pageScrollProblemsIn = (ui: string) =>
  pageScrollProblems(pageFiles(ui, /\.[jt]sx?$/u, NOT_DRAWN));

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
  const buildFile = path.join(dir, "ui/build.mjs");
  const builds = existsSync(buildFile)
    ? pageBuildProblems(
        readFileSync(buildFile, "utf-8"),
        pageSources(path.join(dir, "ui"))
      )
    : [];
  const scrolls = pageScrollProblemsIn(path.join(dir, "ui"));
  // A stock layer's slot this worker serves (SLOTS) is its own function, under the layer's id.
  const foreign = foreignIds(text, worker).filter(
    (id) => SLOTS.get(id) !== worker
  );
  return [
    ...imports,
    ...builds,
    ...scrolls,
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
