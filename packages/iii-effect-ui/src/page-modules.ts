// The build's part of `pageFromModule`: an esbuild plugin for ui/build.mjs that builds a page's body
// beside page.js, keeps the two apart, and has an open tab take a changed body.
//
// From JustYannicc/workers 44c09afe6a, packages/console-ui/page-modules.mjs (Apache-2.0), typed, with
// the plugin at the end in place of a change to buildWorkerUi. That a body is held only against the
// scripts that load it, and other bodies, is in JustYannicc/workers 24bf4578b3 too. Replaced by buildWorkerUi's own
// `pageModules` option once that is published in `@iii-dev/console-ui`.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Metafile, Plugin } from "esbuild";

/** Each body's entry, from ui/, and the modules (files from ui/, or packages) it may share with page.js. */
export type PageModules = Readonly<Record<string, readonly string[]>>;
type Outputs = Metafile["outputs"];
type Output = Outputs[string];

/** iii's bundled helpers keep no state of their own, or keep it on `window`. */
const OWN_HELPERS = /(?:^|\/)(?:packages|@iii-dev)\/console-ui\//u;
const INSTALLED = /.*node_modules\/(?<name>(?:@[^/]+\/)?[^/]+)/u;
const STAMPS = /(?:\n\/\/ page module .*)+\n?$/u;

/** `zod` for a file of an installed package, else the path from the ui/ folder. */
const moduleName = (input: string) =>
  INSTALLED.exec(input)?.groups?.name ?? input;

const modulesOf = ({ inputs }: Output) =>
  new Set(
    Object.entries(inputs)
      // esbuild's own runtime is `<runtime>`; a file that only re-exports adds 0 bytes.
      .filter(
        ([input, { bytesInOutput }]) =>
          bytesInOutput > 0 &&
          !input.startsWith("<") &&
          !OWN_HELPERS.test(input)
      )
      .map(([input]) => moduleName(input))
  );

/**
 * Every module that a page's body has in common with another of `outputs` and that `modules` does
 * not list, one message per bundle. Such a module is downloaded twice, and its state exists twice.
 */
export const sharedModuleProblems = (
  outputs: Outputs,
  modules: PageModules
): string[] => {
  const bundles = Object.entries(outputs)
    .filter(([file]) => file.endsWith(".js"))
    .map(([file, output]) => ({
      entry: output.entryPoint,
      file,
      holds: modulesOf(output),
    }));
  return Object.entries(modules).flatMap(([entry, listed]) => {
    const body = bundles.find((bundle) => bundle.entry === entry);
    if (!body) {
      return [`pageModules names ${entry}, which this build has no bundle for`];
    }
    return bundles.flatMap((other) => {
      const both = [...body.holds].filter(
        (name) =>
          other !== body && other.holds.has(name) && !listed.includes(name)
      );
      return both.length === 0
        ? []
        : [
            `${other.file} and ${body.file} both contain:\n${both.map((name) => `  ${name}`).join("\n")}\nThe page belongs in ${entry} alone. List a module under pageModules only if it keeps no state: each bundle has its own copy.`,
          ];
    });
  });
};

/**
 * The scripts that load a page's body, with the body's hash as a last comment. The console runs a
 * script again only when its bytes change; without this, a changed body would reach no open tab.
 */
export const stampPageModules = (
  files: Iterable<readonly [name: string, text: string]>,
  {
    modules,
    outputs,
    scope,
  }: {
    readonly modules: PageModules;
    readonly outputs: Outputs;
    readonly scope: string;
  }
) => {
  const texts = new Map(
    [...files].map(([file, text]) => [file, text.replace(STAMPS, "")])
  );
  const stamps = new Map<string, string>();
  const problems: string[] = [];
  for (const entry of Object.keys(modules)) {
    const body = [...texts].find(
      ([file]) => outputs[file]?.entryPoint === entry
    );
    // sharedModuleProblems reports one the build does not have.
    if (body) {
      const [bodyFile, bodyText] = body;
      const asset = `${scope}/${path.basename(bodyFile)}`;
      const hash = createHash("sha256")
        .update(bodyText)
        .digest("hex")
        .slice(0, 16);
      const loaders = [...texts].filter(
        ([file, text]) =>
          file !== bodyFile && file.endsWith(".js") && text.includes(asset)
      );
      if (loaders.length === 0) {
        problems.push(
          `no script loads ${asset}: pass it to pageFromModule as a literal`
        );
      }
      for (const [file] of loaders) {
        stamps.set(
          file,
          `${stamps.get(file) ?? ""}\n// page module ${asset} ${hash}`
        );
      }
    }
  }
  return {
    problems,
    stamped: [...stamps].map(
      ([file, stamp]) =>
        [file, `${texts.get(file)?.trimEnd()}${stamp}\n`] as const
    ),
  };
};

/**
 * Builds each of `modules` as an entry of its own, for `plugins` of iii's `buildWorkerUi` or of
 * console-blocks' `buildConsoleBlocksPage`. A body is held against the scripts that load it, not
 * against the worker's settings form, which the console loads by itself with a copy of its own.
 */
export const pageModules = ({
  modules,
  scope,
}: {
  readonly modules: PageModules;
  /** The worker's name, the first segment of its assets' paths. */
  readonly scope: string;
}): Plugin => ({
  name: "page-modules",
  setup: (build) => {
    const { initialOptions } = build;
    const { absWorkingDir: root = process.cwd(), entryPoints } = initialOptions;
    if (!Array.isArray(entryPoints)) {
      throw new TypeError(
        "pageModules needs the build's entryPoints as a list"
      );
    }
    initialOptions.metafile = true;
    Object.assign(initialOptions, {
      entryPoints: [...entryPoints, ...Object.keys(modules)],
    });
    build.onEnd(async ({ errors, metafile }) => {
      // The kit first bundles the page without writing it, for the class names in it and in the body.
      const wroteNothing = initialOptions.write === false;
      if (errors.length > 0 || metafile === undefined || wroteNothing) {
        return {};
      }
      const { outputs } = metafile;
      const files = await Promise.all(
        Object.keys(outputs).map(
          async (file) =>
            [file, await readFile(path.resolve(root, file), "utf-8")] as const
        )
      );
      const { problems, stamped } = stampPageModules(files, {
        modules,
        outputs,
        scope,
      });
      await Promise.all(
        stamped.map(async ([file, text]) => {
          await writeFile(path.resolve(root, file), text);
        })
      );
      const loaded = new Set(stamped.map(([file]) => file));
      const together = Object.fromEntries(
        Object.entries(outputs).filter(
          ([file, { entryPoint = "" }]) =>
            loaded.has(file) || entryPoint in modules
        )
      );
      return {
        errors: [...problems, ...sharedModuleProblems(together, modules)].map(
          (text) => ({ text })
        ),
      };
    });
  },
});
