// The rules for a worker's interfaces: what a page in iii's console, a view or an app needs from
// the worker it belongs to. A page calls its worker's functions with the worker's own contracts,
// so the contracts must reach a browser: no Node on the way there.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { build } from "rolldown";
import type { RolldownLog } from "rolldown";

import { packages } from "./bundle.ts";
import { pendingFiles, tsFiles } from "./contract-imports.ts";
import { SLOTS } from "./stock-workers.ts";
import { modulesIn, scriptsIn } from "./ui-weight.ts";

const root = path.resolve(import.meta.dirname, "..");

/** Rolldown fails with an error that holds each failure in `errors`. */
const isBuildError = Schema.is(
  Schema.Struct({
    errors: Schema.Array(Schema.Struct({ message: Schema.String })),
  })
);

/** Why src/contracts.ts does not bundle for a browser: modules it cannot reach there, and other errors. */
const browserBlockers = async (contracts: string) => {
  // Every one is collected, so a run names them all; Rolldown leaves each as an import and goes on.
  const missing: RolldownLog[] = [];
  let others: string[] = [];
  try {
    await build({
      input: contracts,
      onLog: (_level, log) => {
        if (log.code === "UNRESOLVED_IMPORT") {
          missing.push(log);
        }
      },
      output: { codeSplitting: false, format: "esm" },
      platform: "browser",
      write: false,
    });
  } catch (error) {
    // A missing file of the repository's own is an error, not a log, with the same code.
    // Its first line says what; the rest draws where.
    others = isBuildError(error)
      ? error.errors.map((one) => one.message.split("\n", 1).join(""))
      : [String(error)];
  }
  return {
    modules: [
      ...new Set(missing.map((log) => log.exporter ?? log.message)),
    ].toSorted(),
    others,
  };
};

// What iii's console serves through its import map (`workerUiExternals` in @iii-dev/console-ui's
// build driver): never in a page's bundle, so never followed here.
const CONSOLE_SHARED = [
  "react",
  "react-dom",
  "lucide-react",
  "@iii-dev/console-ui",
];
const SHARED = packages(...CONSOLE_SHARED);
const BARREL = /^effect(?:\/reactivity)?$/u;

/**
 * The page bundled as the console loads it (the console's shared modules and Effect's barrels
 * left out): its text, and the files of this repository that import Effect through a barrel.
 */
export const pageBundle = async (page: string) => {
  const found = new Set<string>();
  let text = "";
  try {
    const { output } = await build({
      external: SHARED,
      input: page,
      logLevel: "silent",
      output: {
        codeSplitting: false,
        // An id named in a comment is prose, as one in a sentence is.
        comments: false,
        format: "esm",
      },
      platform: "browser",
      plugins: [
        {
          name: "effect-barrels",
          resolveId: {
            filter: { id: BARREL },
            handler: (id, importer) => {
              if (
                importer !== undefined &&
                !path
                  .relative(root, importer)
                  .split(path.sep)
                  .includes("node_modules")
              ) {
                found.add(importer);
              }
              return { external: true, id };
            },
          },
        },
      ],
      transform: { jsx: "react-jsx" },
      // Rolldown does not find what a page's own tsconfig.json extends: it looks beside the link to
      // iii-effect-ui, not beside the file. This one has what a bundle takes from it.
      tsconfig: path.join(root, "tsconfig.base.json"),
      write: false,
    });
    text = output
      .map((file) => (file.type === "chunk" ? file.code : ""))
      .join("\n");
  } catch (error) {
    // A page that does not build is ui/build.mjs's to report; anything else is this check's bug.
    if (!isBuildError(error)) {
      throw error;
    }
  }
  return { barrels: [...found].toSorted(), text };
};

/**
 * The sources a worker's page is built from: page.tsx, a settings form of its own (settings.tsx), and
 * the entry of each file src/index.ts gives consolePage as `script` or in `modules` (`page-body.js` is
 * ui/page-body.tsx). `unread` are those of the call without one.
 */
export const pageEntries = (dir: string) => {
  const ui = path.join(dir, "ui");
  const index = readFileSync(path.join(dir, "src/index.ts"), "utf-8");
  const usual = ["page.js", "settings.js"];
  const entries: string[] = [];
  const unread: string[] = [];
  for (const file of new Set([
    ...usual,
    ...scriptsIn(index),
    ...modulesIn(index),
  ])) {
    const source = [".tsx", ".ts"]
      .map((kind) => path.join(ui, file.replace(/\.js$/u, kind)))
      .find((one) => existsSync(one));
    if (source !== undefined) {
      entries.push(source);
    } else if (!usual.includes(file)) {
      unread.push(file);
    }
  }
  return { entries, unread };
};

// Function ids a page may hold besides its own worker's: the browser-side handlers a page
// registers itself, by the console's convention (`iii::`) and by iii-effect-ui's.
const HANDLER_NAMESPACES = new Set(["iii", "iii-effect-ui"]);

/**
 * Function ids in a page's bundle that belong to another worker: string literals that are an id
 * whole, as a contract's `id` or a call's first argument is, including one Rolldown folded from a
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

// iii's PageMain, opening (not self-closing), with its attributes; and what follows it.
const PAGE_MAIN =
  /<PageMain\b(?<attributes>[^>]*?)(?<!\/)>(?<after>\s*<?[\w.]*)/gu;
const CLASS_NAME = /\bclassName\s*=\s*["'](?<names>[^"']+)["']/u;

/** Whether a page's stylesheet makes the class scroll: its rule sets overflow(-y) to auto or scroll. */
const scrollsByClass = (name: string, sheets: readonly string[]) => {
  const rule = new RegExp(
    `\\.${name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\s*\\{(?<body>[^}]*)\\}`,
    "gu"
  );
  return sheets.some((sheet) =>
    [...sheet.matchAll(rule)].some((match) =>
      /\boverflow(?:-y)?\s*:\s*(?:auto|scroll)\b/u.test(
        match.groups?.body ?? ""
      )
    )
  );
};

/**
 * Whether a page's content can scroll in the console. iii's PageMain fills the pane and clips what
 * overflows it (`overflow: hidden`), so what is directly inside it must scroll: `<PageScroll>`
 * from iii-effect-ui/react, or a PageMain whose own class the page's stylesheet makes scroll, as
 * the pages on iii's own components did before PageScroll. `scripts` are the page's TypeScript
 * files, `sheets` its CSS; read from the text, comments left out.
 */
export const pageScrollProblems = (
  scripts: readonly string[],
  sheets: readonly string[]
) => {
  const css = sheets.map((sheet) => sheet.replaceAll(/\/\*[\s\S]*?\*\//gu, ""));
  const unscrolled = scripts.flatMap((script) =>
    [...uncommented(script).matchAll(PAGE_MAIN)].filter((match) => {
      if (/^\s*<PageScroll\b/u.test(match.groups?.after ?? "")) {
        return false;
      }
      const names =
        CLASS_NAME.exec(match.groups?.attributes ?? "")?.groups?.names ?? "";
      return !names
        .split(/\s+/u)
        .some((name) => name !== "" && scrollsByClass(name, css));
    })
  );
  return unscrolled.length === 0
    ? []
    : [
        `its page puts what it draws straight inside <PageMain>, which clips what overflows the pane (overflow: hidden), so what lies below the window cannot be reached. Fix: put it inside <PageScroll> from "iii-effect-ui/react", directly in <PageMain>, as workers/greeter/ui/src/page.tsx does`,
      ];
};

// A page's root, with its attributes; and what makes a read's last answer show on the next visit.
// An arrow function among them (`=>`) does not end them.
const CONSOLE_PAGE = /<ConsolePage\b(?<attributes>(?:[^>]|(?<==)>)*)>/gu;
const FORGETS = /\bremember=\{false\}/u;
const REMEMBERS = /\bquery\s*\(|\bremember\s*[:,}]/u;
const FROM_KIT = /from\s+["']iii-effect-ui["']/u;
const DATES = /<LastUpdate\b|\b(?:useStanding|standingOf)\s*\(/u;

/**
 * Whether a page says that what it shows is from an earlier visit. `query` keeps its last answer
 * for the next one, so a page that reads with it dates that answer (`<LastUpdate>`, or its own words
 * from `useStanding` or `standingOf`), or keeps nothing (`<ConsolePage remember={false}>`). Read
 * from the text, comments left out: that the line is there, not where or for which read.
 */
export const lastDataProblems = (scripts: readonly string[]) => {
  const code = scripts.map(uncommented);
  const keeps = code.some((script) =>
    [...script.matchAll(CONSOLE_PAGE)].some(
      (match) => !FORGETS.test(match.groups?.attributes ?? "")
    )
  );
  const reads = code.some(
    (script) => FROM_KIT.test(script) && REMEMBERS.test(script)
  );
  return keeps && reads && !code.some((script) => DATES.test(script))
    ? [
        'its page shows what it read on an earlier visit as if it were live: a query\'s last answer is there at once when the person comes back. Fix: <LastUpdate onRetry={…} result={…} /> from "iii-effect-ui/react" first in <PageScroll>, as workers/greeter/ui/src/page.tsx does, or <ConsolePage remember={false}> to keep nothing',
      ]
    : [];
};

// Build output and installed packages, which are no page's own files.
const NOT_OWN = /(?:^|[\\/])(?:dist|node_modules)(?:[\\/]|$)/u;
// What the console draws: the page's own files, its fixtures (previews outside the console) left out.
const NOT_DRAWN = /(?:^|[\\/])(?:dist|node_modules|fixtures)(?:[\\/]|$)/u;

/** The page's own files under ui/ of one kind, outside the folders `skip` names. */
const pageFiles = (ui: string, kind: RegExp, skip = NOT_OWN): string[] =>
  readdirSync(ui, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        kind.test(entry.name) &&
        !skip.test(path.relative(ui, entry.parentPath))
    )
    .map((entry) =>
      readFileSync(path.join(entry.parentPath, entry.name), "utf-8")
    );

/** The page's own files under ui/: what its build lints, without its build output. */
const pageSources = (ui: string): string[] => pageFiles(ui, /\.(?:tsx?|css)$/u);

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
  const { entries, unread } = pageEntries(dir);
  const bundles = await Promise.all(entries.map(pageBundle));
  const barrels = [
    ...new Set(bundles.flatMap((bundle) => bundle.barrels)),
  ].toSorted();
  const text = bundles.map((bundle) => bundle.text).join("\n");
  const worker = path.basename(dir);
  const buildFile = path.join(dir, "ui/build.mjs");
  const builds = existsSync(buildFile)
    ? pageBuildProblems(
        readFileSync(buildFile, "utf-8"),
        pageSources(path.join(dir, "ui"))
      )
    : [];
  const scrolls = pageScrollProblems(
    pageFiles(path.join(dir, "ui"), /\.tsx?$/u, NOT_DRAWN),
    pageFiles(path.join(dir, "ui"), /\.css$/u, NOT_DRAWN)
  );
  const dated = lastDataProblems(
    pageFiles(path.join(dir, "ui"), /\.tsx?$/u, NOT_DRAWN)
  );
  // A stock layer's slot this worker serves (SLOTS) is its own function, under the layer's id.
  const foreign = foreignIds(text, worker).filter(
    (id) => SLOTS.get(id) !== worker
  );
  return [
    ...imports,
    ...builds,
    ...scrolls,
    ...dated,
    ...unread.map(
      (file) =>
        `src/index.ts gives consolePage ${file}, but there is no ui/${file.replace(/\.js$/u, ".tsx")} to read other workers' function ids from. Fix: name the file after its entry in ui/`
    ),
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
