// Builds a worker's page on the kit with iii's own driver, buildWorkerUi, which still checks the
// result: every rule scoped, design tokens known, the source linted strictly. What the kit adds
// is one esbuild plugin:
//
// - Before each build it bundles the page once without writing, to learn which files the page
//   really uses, reads Tailwind's class names from those alone, and compiles theme.css for them,
//   put under the page's [data-iii-ui="<worker>"] (scope.ts).
// - It makes that sheet the first import of the page's own styles.css, so dist/styles.css holds
//   both, the kit's first, and writes each escaped comma of a class name there as its hex escape
//   (scope.ts' commasEscaped). A build whose page sheet it never saw fails.
// - Base UI draws a popup (a sheet, a select, a menu) in a portal on document.body, outside the
//   page's element, where the page's scoped rules cannot reach it. Base UI has no setting for the
//   default container, so the plugin swaps its one `document.body` fallback for a root of the
//   page's own (portal.ts), the way iii's console keeps a worker's scope around its own portals.
//   The build fails when that line is not there exactly once, as after a Base UI upgrade.
// - It resolves use-sync-external-store's CommonJS shims, which Base UI imports, to ES modules
//   (sync-external-store.ts): their require("react") cannot reach the console's React.
import { existsSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  buildWorkerUi,
  workerUiExternalsPlugin,
} from "@iii-dev/console-ui/build-worker-ui";
import type { BuildWorkerUiOptions } from "@iii-dev/console-ui/build-worker-ui";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { build } from "esbuild";
import type { BuildOptions, OutputFile, Plugin } from "esbuild";

import {
  commasEscaped,
  declaredIn,
  kitVariablesOutside,
  scopeCss,
} from "./scope.ts";

const here = import.meta.dirname;
const theme = path.join(here, "theme.css");
const portal = path.join(here, "portal.ts");
const syncExternalStore = path.join(here, "sync-external-store.ts");

/** The line of Base UI's FloatingPortal that falls back to document.body. */
const FALLBACK = "?? parentPortalNode ?? document.body";
// esbuild's filters are Go regular expressions, which take no JavaScript flags.
const forEsbuild = (pattern: RegExp) =>
  new RegExp(pattern.source, pattern.flags.replace("u", ""));
const FLOATING_PORTAL = forEsbuild(
  /[\\/]@base-ui[\\/]react[\\/]floating-ui-react[\\/]components[\\/]FloatingPortal\.m?js$/u
);
const CSS_FILE = forEsbuild(/\.css$/u);
/** The kit's compiled sheet, as the page's sheet imports it. */
const KIT_SHEET = "console-blocks:kit.css";
const KIT_SHEET_FILTER = forEsbuild(/^console-blocks:kit\.css$/u);
// Every entry point of use-sync-external-store: the package, /shim, and /with-selector of each.
const SYNC_EXTERNAL_STORE = forEsbuild(
  /^use-sync-external-store(?:\/shim)?(?:\/index\.js|\/with-selector(?:\.js)?)?$/u
);
const SOURCE = /\.(?:[cm]?[jt]sx?)$/u;
/** A file of the kit's own, wherever it is installed. */
const KIT_FILE = /[\\/]console-blocks[\\/]src[\\/]/u;

/** The page's own build's options that decide what its bundle reads, which the bundle without writing takes too. */
const RESOLVING = [
  "absWorkingDir",
  "alias",
  "conditions",
  "define",
  "external",
  "format",
  "inject",
  "jsx",
  "jsxDev",
  "jsxFactory",
  "jsxFragment",
  "jsxImportSource",
  "loader",
  "mainFields",
  "nodePaths",
  "packages",
  "platform",
  "preserveSymlinks",
  "resolveExtensions",
  "target",
  "tsconfig",
  "tsconfigRaw",
] as const;
type Bundling = Pick<BuildOptions, (typeof RESOLVING)[number] | "plugins">;

/** The `keys` of `options` that are set. */
const picked = <Key extends keyof BuildOptions>(
  options: BuildOptions,
  keys: readonly Key[]
): Partial<Pick<BuildOptions, Key>> => {
  const found: Partial<Pick<BuildOptions, Key>> = {};
  for (const key of keys) {
    const value = options[key];
    if (value !== undefined) {
      found[key] = value;
    }
  }
  return found;
};

/**
 * The source files a bundle of `entry` (a path from `root`) reads, outside node_modules but for
 * the kit's own: where its class names are. The kit's files count wherever it is installed;
 * other packages' code would only add class names nobody draws.
 * `bundling` is what the page's own build resolves with (its externals, aliases, loaders,
 * defines, injected files and plugins, iii's externals plugin among them, and its working
 * directory), so the page bundles here as it does there.
 */
export const sourcesOf = async (
  root: string,
  entry: string,
  bundling: Bundling
) => {
  const cwd = bundling.absWorkingDir ?? process.cwd();
  const result = await build({
    format: "esm",
    jsx: "automatic",
    ...bundling,
    absWorkingDir: cwd,
    bundle: true,
    entryPoints: [path.resolve(root, entry)],
    logLevel: "silent",
    metafile: true,
    // Nothing is written; a page that imports a sheet from its script needs a place to say.
    outdir: path.join(root, "console-blocks-unwritten"),
    write: false,
  });
  // A module a plugin serves from a namespace of its own (`virtual:thing`) is no file to read.
  return Object.keys(result.metafile.inputs)
    .filter(
      (file) =>
        SOURCE.test(file) &&
        (!file.includes("node_modules") || KIT_FILE.test(file))
    )
    .map((file) => path.resolve(cwd, file))
    .filter((file) => existsSync(file));
};

/**
 * theme.css compiled for the class names in `files`, put under `scope`, and the files Tailwind
 * read to compile it, for a watch to follow.
 */
export const kitCss = async (scope: string, files: readonly string[]) => {
  const read = new Set([theme]);
  const compiler = await compile(await readFile(theme, "utf-8"), {
    base: here,
    onDependency: (file) => {
      read.add(file);
    },
  });
  // Tailwind's own scanner, given each file's text (scanFiles reads only files under sources).
  const scanner = new Scanner({});
  const texts = await Promise.all(
    files.map(async (file) => ({
      content: await readFile(file, "utf-8"),
      extension: path.extname(file).slice(1),
    }))
  );
  const candidates = new Set(
    texts.flatMap((text) =>
      scanner.getCandidatesWithPositions(text).map((found) => found.candidate)
    )
  );
  return {
    css: scopeCss(compiler.build([...candidates]), scope),
    read: [...read, ...files],
  };
};

/** Base UI's FloatingPortal with its document.body fallback swapped for the page's root. */
export const portalPatched = (source: string, scope: string) => {
  const found = source.split(FALLBACK).length - 1;
  if (found !== 1) {
    throw new Error(
      `console-blocks: Base UI's FloatingPortal has ${found} \`${FALLBACK}\`, not 1; read build.ts before changing Base UI's version`
    );
  }
  const root = `__consoleBlocksPortalRoot(${JSON.stringify(scope)})`;
  return `import { portalRoot as __consoleBlocksPortalRoot } from ${JSON.stringify(portal)};\n${source.replace(FALLBACK, `?? parentPortalNode ?? ${root}`)}`;
};

export interface KitPluginOptions {
  /** The page's `data-iii-ui` scope: the worker's name. */
  readonly scope: string;
  /** The page's source folder (a worker's ui/, or a page's folder anywhere). */
  readonly root: string;
  /** Its entry, relative to `root`. Default `page.tsx`. */
  readonly page?: string;
  /** Its own sheet, relative to `root`. Default `styles.css`. */
  readonly styles?: string;
  /** Whether the build has the sheet among its entries, so it fails when the sheet goes unseen. */
  readonly sheetEntry?: boolean;
}

/**
 * A sheet esbuild kept in memory, its escaped commas rewritten as on disk. `hash` stays esbuild's,
 * of the bytes before the rewrite, which name the same classes.
 */
const rewritten = (file: OutputFile): OutputFile => {
  const text = commasEscaped(file.text);
  return {
    contents: new TextEncoder().encode(text),
    hash: file.hash,
    path: file.path,
    text,
  };
};

/** Standalone esbuild callers supply their own resolvers, possibly through a build driver. */
export const consoleBlocksPlugin = (options: KitPluginOptions): Plugin =>
  kitPlugin(options);

// Standalone builds can include a driver's output checks. They need the files on disk.
const forScan = (plugin: Plugin): Plugin => ({
  name: plugin.name,
  setup: async (esbuild) => {
    await plugin.setup({
      ...esbuild,
      onEnd() {
        // Leave output hooks on the real build. The scan writes nothing.
      },
    });
  },
});

const kitPlugin = (
  {
    page = "page.tsx",
    root,
    scope,
    sheetEntry = false,
    styles = "styles.css",
  }: KitPluginOptions,
  scanPlugins?: Plugin[]
): Plugin => ({
  name: "console-blocks",
  setup: function setup(esbuild) {
    // onEnd finds the sheets it rewrites in the metafile, whoever runs the build.
    esbuild.initialOptions.metafile = true;
    let css = "";
    let read: readonly string[] = [];
    let kitOnly: ReadonlySet<string> = new Set();
    /** Refuses a sheet whose own rules outside `Blocks` name a variable only the kit declares. */
    const holdKitVariables = (sheets: readonly string[]) => {
      const outside = sheets.flatMap((text) =>
        kitVariablesOutside(text, kitOnly)
      );
      if (outside.length > 0) {
        throw new Error(
          `console-blocks: these rules outside <Blocks> name a variable the kit declares only within it, so they get no value:\n${outside.join("\n")}\nFix: name the console's own token (@iii-dev/console-ui/token-names), or write the rule within Blocks, [data-iii-ui="${scope}"] [data-console-blocks] …`
        );
      }
    };
    const bundling: Bundling = {
      ...picked(esbuild.initialOptions, RESOLVING),
      plugins:
        scanPlugins ??
        (esbuild.initialOptions.plugins ?? [])
          .filter((plugin) => plugin.setup !== setup)
          .map(forScan),
    };
    esbuild.onStart(async () => {
      ({ css, read } = await kitCss(
        scope,
        await sourcesOf(root, page, bundling)
      ));
      kitOnly = declaredIn(css);
    });
    // The page's sheet by its real path, as esbuild names what it loads, so a root reached
    // through a symbolic link still finds it.
    const sheet = existsSync(path.resolve(root, styles))
      ? realpathSync(path.resolve(root, styles))
      : path.resolve(root, styles);
    let sheetLoaded = false;
    esbuild.onStart(() => {
      sheetLoaded = false;
    });
    // The kit's sheet is the page sheet's first import, so the page's own @imports stay at the
    // top with it, and its own rules come after the kit's.
    esbuild.onLoad({ filter: CSS_FILE }, async (file) => {
      if (file.path !== sheet) {
        return;
      }
      sheetLoaded = true;
      return {
        contents: `@import ${JSON.stringify(KIT_SHEET)};\n${await readFile(sheet, "utf-8")}`,
        loader: "css",
        resolveDir: path.dirname(sheet),
      };
    });
    esbuild.onResolve({ filter: KIT_SHEET_FILTER }, () => ({
      namespace: "console-blocks",
      path: KIT_SHEET,
    }));
    esbuild.onLoad(
      { filter: KIT_SHEET_FILTER, namespace: "console-blocks" },
      () => ({
        contents: css,
        loader: "css",
        watchFiles: [...read],
      })
    );
    // Before buildWorkerUi's checks, which run after this plugin's onEnd, read the sheet.
    esbuild.onEnd(async (result) => {
      if (sheetEntry && result.errors.length === 0 && !sheetLoaded) {
        throw new Error(
          `console-blocks: ${sheet}, the page's sheet, was not among what the build loaded, so the kit's sheet is in none of its output`
        );
      }
      // A build that writes nothing (`write: false`) hands its sheets back in `outputFiles`.
      if (esbuild.initialOptions.write === false) {
        result.outputFiles = result.outputFiles?.map((file) =>
          file.path.endsWith(".css") ? rewritten(file) : file
        );
        holdKitVariables(
          (result.outputFiles ?? [])
            .filter((file) => file.path.endsWith(".css"))
            .map((file) => file.text)
        );
        return;
      }
      // The metafile names outputs from the build's working directory.
      const cwd = esbuild.initialOptions.absWorkingDir ?? process.cwd();
      const sheets = Object.keys(result.metafile?.outputs ?? {}).filter(
        (file) => file.endsWith(".css")
      );
      holdKitVariables(
        await Promise.all(
          sheets.map(async (file) => {
            const written = path.resolve(cwd, file);
            const text = commasEscaped(await readFile(written, "utf-8"));
            await writeFile(written, text);
            return text;
          })
        )
      );
    });
    // Base UI's use-sync-external-store, as an ES module (sync-external-store.ts says why).
    esbuild.onResolve({ filter: SYNC_EXTERNAL_STORE }, () => ({
      path: syncExternalStore,
    }));
    esbuild.onLoad({ filter: FLOATING_PORTAL }, async (file) => ({
      contents: portalPatched(await readFile(file.path, "utf-8"), scope),
      loader: "js",
      resolveDir: path.dirname(file.path),
    }));
  },
});

export type ConsoleBlocksPageOptions = Omit<
  BuildWorkerUiOptions,
  "allowUnscopedSelectors" | "keyframePrefixes" | "lint" | "strictTokens"
> & {
  /** The page's source folder: page.tsx and styles.css, or the `entryPoints` given. */
  readonly root: string;
  /** Where page.js and styles.css go: absolute, or relative to `root`. Default `dist`. */
  readonly outdir?: string;
  /** What the lint allows besides; it is always strict. */
  readonly lint?: {
    readonly allow?: NonNullable<
      Exclude<BuildWorkerUiOptions["lint"], false>
    >["allow"];
  };
};

/** The page's script and sheet among `entryPoints`, relative to the page's folder. */
const entriesOf = (entryPoints: readonly string[]) => {
  const page = entryPoints.find((entry) => !entry.endsWith(".css"));
  const styles = entryPoints.find((entry) => entry.endsWith(".css"));
  if (page === undefined || styles === undefined) {
    throw new Error(
      `console-blocks: entryPoints needs a page and a .css sheet, not ${entryPoints.join(", ")}`
    );
  }
  return { page, styles };
};

/**
 * buildWorkerUi for a page on the kit: from the page's source folder (`root`) into `outdir`,
 * strict as ever, with the kit's sheet and portal root, and without iii's `tailwind-in-worker`
 * warning, since a page on the kit is drawn with Tailwind's class names the way the blocks are.
 * The page may be any folder, a worker of this repository's ui/ or a page a worker elsewhere
 * serves from a folder.
 */
export const buildConsoleBlocksPage = async (
  options: ConsoleBlocksPageOptions
) => {
  const lint: Exclude<BuildWorkerUiOptions["lint"], false | undefined> = {
    disable: ["tailwind-in-worker"],
    strict: true,
  };
  if (options.lint?.allow !== undefined) {
    lint.allow = options.lint.allow;
  }
  const entryPoints = options.entryPoints ?? ["page.tsx", "styles.css"];
  // The page's folder by its real path: esbuild names what it reads and writes from there, and
  // a folder reached through a symbolic link would otherwise lose the kit's sheet.
  const root = realpathSync(options.root);
  const plugins = options.plugins ?? [];
  return await buildWorkerUi({
    ...options,
    // iii's checks as they stand, whatever a caller passes: every rule scoped (no selector left
    // global, keyframes named for the worker), every token known.
    allowUnscopedSelectors: [],
    entryPoints,
    keyframePrefixes: [options.scope, `${options.scope}-ui`],
    lint,
    // Relative to the root as given, a symbolic link included, as the option says.
    outdir: path.resolve(options.root, options.outdir ?? "dist"),
    root,
    strictTokens: true,
    plugins: [
      // Only resolution belongs in the scan. Leave the driver's output checks on the real build.
      kitPlugin(
        {
          root,
          scope: options.scope,
          sheetEntry: true,
          ...entriesOf(entryPoints),
        },
        [workerUiExternalsPlugin(options.extraExternal), ...plugins]
      ),
      ...plugins,
    ],
  });
};
