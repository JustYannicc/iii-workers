// The layer rule: a worker tagged `layer` exports the contracts its backends serve (`./backend`),
// and a worker that imports `<layer>/backend` serves every function they name. The problems are
// plain functions of what they read; the readers below parse a worker's source, a layer's
// package.json and its backend module, so a comment, a stray export or an empty module never
// passes for the real thing. check-worker.ts puts them together.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Option, Predicate, Schema } from "effect";
import { build } from "esbuild";
import { parse } from "yaml";

import { tsFiles } from "./contract-imports.ts";
import { isRecord } from "./worker-shape.ts";

/**
 * Whether the manifest tags the worker `layer`: one door that other vendors' workers sit behind as
 * backends (`messages`, with `messages-<backend>` behind it). Only a layer may take a bare noun.
 */
export const isLayer = (manifestText: string): boolean => {
  const manifest: unknown = parse(manifestText);
  return (
    isRecord(manifest) &&
    Array.isArray(manifest.tags) &&
    manifest.tags.includes("layer")
  );
};

/** A backend's name behind `layer`: the worker's without `<layer>-`; a service worker keeps its own. */
export const backendName = (name: string, layer: string): string =>
  name.startsWith(`${layer}-`) ? name.slice(layer.length + 1) : name;

/** Where a layer's package.json sends `./backend`, and whether that file is there. */
export interface BackendExport {
  readonly target: string;
  readonly file: string;
  readonly exists: boolean;
}

/** The file that lists, by name, the layers no worker of the repository sits behind yet. */
export const LAYERS_WITHOUT_BACKEND = "layers-without-backend.json";

const Listed = Schema.Array(Schema.String);

/** The names in `layers-without-backend.json` under `root`; none when the file is not there. */
export const layersWithoutBackend = (root: string): readonly string[] => {
  const file = path.join(root, LAYERS_WITHOUT_BACKEND);
  return existsSync(file)
    ? Schema.decodeUnknownSync(Listed)(JSON.parse(readFileSync(file, "utf-8")))
    : [];
};

/** What the layer rule knows of one worker tagged `layer`. */
export interface Layer {
  readonly name: string;
  /** Where its package.json sends `./backend`, if it says. */
  readonly exported: BackendExport | undefined;
  /** What its `backendContracts` names for a backend, any backend. */
  readonly contracts: BackendContracts;
  /** The workers that import `<layer>/backend`, by name. */
  readonly backends: readonly string[];
  /** Whether it is in `layers-without-backend.json`. */
  readonly listed: boolean;
}

/**
 * A worker tagged `layer` is one: it exports the contracts its backends serve (`./backend`, to a
 * file that is there, whose `backendContracts` names at least one), and a worker of the repository
 * serves them, unless it is listed in `layers-without-backend.json`. The list is exact: a listed
 * layer that has a backend comes off it.
 */
export const layerProblems = ({
  backends,
  contracts,
  exported,
  listed,
  name,
}: Layer): string[] => {
  const exportProblem =
    exported === undefined
      ? `${name} is tagged layer but exports no backend contracts. Fix: "exports": { "./backend": "./src/backend.ts" }, the contracts every backend of it serves`
      : `${name} exports ./backend as ${exported.target}, which is not there. Fix: point "./backend" at the file that exports backendContracts, or add ${exported.target}`;
  const exportsContracts = exported?.exists === true;
  const contractProblems =
    !exportsContracts || contracts.kind === "ids"
      ? []
      : [
          `${name} is tagged layer, but its ./backend ${contracts.kind === "no-function" ? "exports no backendContracts function" : "makes no contracts with backendContracts"}. Fix: export backendContracts(backend: string) from ./backend, returning the defineFunction contracts every backend of it serves`,
        ];
  const backendProblem = (): string[] => {
    if (backends.length > 0 && listed) {
      return [
        `${name} is listed in ${LAYERS_WITHOUT_BACKEND}, but ${backends.join(", ")} sits behind it. Fix: take ${name} off the list`,
      ];
    }
    if (backends.length === 0 && !listed) {
      return [
        `${name} is tagged layer but no worker sits behind it. Fix: add one that imports ${name}/backend and serves its contracts (${name}-<backend> when it is only a backend, its service's name when it has functions of its own); a layer that lands before its first backend is listed in ${LAYERS_WITHOUT_BACKEND}`,
      ];
    }
    return [];
  };
  return [
    ...(exportsContracts ? [] : [exportProblem]),
    ...contractProblems,
    ...backendProblem(),
  ];
};

/** Names in `layers-without-backend.json` that are no layer of the repository. */
export const listProblems = (
  listed: readonly string[],
  layers: readonly string[]
): string[] =>
  listed.flatMap((name) =>
    layers.includes(name)
      ? []
      : [
          `${LAYERS_WITHOUT_BACKEND} lists ${name}, which is no worker tagged layer. Fix: take ${name} off the list`,
        ]
  );

/** Names `now` lists that `before` did not: what a change added to `layers-without-backend.json`. */
export const addedToList = (
  before: readonly string[],
  now: readonly string[]
): readonly string[] => now.filter((name) => !before.includes(name));

/** Why a layer names nothing for a backend. */
type Nothing = "no-export" | "no-file" | "no-function" | "no-contracts";

/**
 * What a layer's `backendContracts("<backend>")` names: the ids, or why there are none: its
 * package.json exports no `./backend`, or to no file; the module has no `backendContracts`
 * function; or the function makes no contracts.
 */
export type BackendContracts =
  | { readonly kind: "ids"; readonly ids: readonly string[] }
  | { readonly kind: Nothing };

const why = (name: string, layer: string, kind: Nothing): string => {
  if (kind === "no-export") {
    return `${name} sits behind the layer ${layer}, whose package.json exports no ./backend. Fix: "exports": { "./backend": "./src/backend.ts" } in ${layer}, a file that exports backendContracts`;
  }
  if (kind === "no-file") {
    return `${name} sits behind the layer ${layer}, whose package.json sends ./backend to a file that is not there. Fix: point ${layer}'s "./backend" at the file that exports backendContracts`;
  }
  if (kind === "no-function") {
    return `${name} sits behind the layer ${layer}, whose ./backend exports no backendContracts function. Fix: export backendContracts(backend: string) from ${layer}'s ./backend, the contracts every backend serves`;
  }
  return `${name} sits behind the layer ${layer}, whose backendContracts("${backendName(name, layer)}") makes no contracts, so nothing says what ${name} serves. Fix: return the defineFunction contracts every backend of ${layer} serves`;
};

/**
 * A backend of a layer serves every function the layer's `backendContracts("<backend>")` names:
 * the generic ids the layer calls. `registered` are the worker's own ids.
 */
export const backendProblems = (
  name: string,
  layer: string,
  contracts: BackendContracts,
  registered: readonly string[]
): string[] => {
  if (contracts.kind !== "ids") {
    return [why(name, layer, contracts.kind)];
  }
  const missing = contracts.ids.filter((id) => !registered.includes(id));
  return missing.length === 0
    ? []
    : [
        `${name} does not serve ${missing.join(", ")}, which the layer ${layer} calls on every backend. Fix: export them from src/contracts.ts (backendContracts("${backendName(name, layer)}") from ${layer}/backend) and implement each; one the network cannot do refuses with NotSupported`,
      ];
};

/**
 * The modules the `.ts` files under `dir` import when they run: import and export declarations
 * and dynamic imports, as esbuild parses them. A comment or a string naming a module is no import,
 * and neither is a whole `import type`, which is erased before the code runs: a backend imports
 * its layer's `backendContracts` as a value to serve them. (`import { type A }` stays, as
 * `verbatimModuleSyntax` keeps it.)
 */
export const runtimeImports = async (
  dir: string
): Promise<ReadonlySet<string>> => {
  const files = tsFiles(dir);
  if (files.length === 0) {
    return new Set();
  }
  const { metafile } = await build({
    absWorkingDir: dir,
    bundle: true,
    entryPoints: files,
    external: ["*"],
    format: "esm",
    logLevel: "silent",
    metafile: true,
    outdir: "out",
    platform: "node",
    write: false,
  });
  return new Set(
    Object.values(metafile.inputs).flatMap((input) =>
      input.imports.map((one) => one.path)
    )
  );
};

/** Whether a worker whose source imports `imports` serves `layer` as a backend. */
export const servesLayer = (
  imports: ReadonlySet<string>,
  layer: string
): boolean => imports.has(`${layer}/backend`);

/** A package.json `exports` value: a path, conditions to choose among, or fallbacks in order. */
type Target =
  | string
  | null
  | readonly Target[]
  | { readonly [condition: string]: Target };
const AnyTarget: Schema.Codec<Target> = Schema.Union([
  Schema.String,
  Schema.Null,
  Schema.Array(Schema.suspend((): Schema.Codec<Target> => AnyTarget)),
  Schema.Record(
    Schema.String,
    Schema.suspend((): Schema.Codec<Target> => AnyTarget)
  ),
]);
const Manifest = Schema.Struct({ exports: AnyTarget });

// The conditions Node matches when this script imports a module.
const CONDITIONS = new Set(["import", "node", "default"]);

/**
 * The path a target comes to under Node's conditions, as Node's PACKAGE_TARGET_RESOLVE picks it:
 * a list's first entry that resolves; a conditions object's first matching key, in order, that
 * comes to anything, where `null` blocks the rest (not exported). `null` is that block, `undefined`
 * no match.
 */
const resolveTarget = (target: Target): string | null | undefined => {
  if (target === null || Predicate.isString(target)) {
    return target;
  }
  if (Array.isArray(target)) {
    return target.map(resolveTarget).find((found) => Predicate.isString(found));
  }
  return Object.entries(target)
    .filter(([condition]) => CONDITIONS.has(condition))
    .map(([, next]) => resolveTarget(next))
    .find((found) => found !== undefined);
};

/**
 * What a package.json `exports` sends `subpath` (`./backend`) to: a subpath map's exact entry,
 * resolved. Subpath patterns (`./*`) are not followed: a layer names `./backend` itself.
 */
export const exportTarget = (
  exports: Target,
  subpath: string
): string | undefined => {
  const subpaths =
    exports !== null &&
    !Predicate.isString(exports) &&
    !Array.isArray(exports) &&
    Object.keys(exports).some((key) => key.startsWith("."));
  if (!subpaths) {
    // A string, a list or conditions export the package's root only.
    return subpath === "." ? (resolveTarget(exports) ?? undefined) : undefined;
  }
  const entry = Object.entries(exports).find(([key]) => key === subpath);
  return entry === undefined
    ? undefined
    : (resolveTarget(entry[1]) ?? undefined);
};

/** Where the package in `dir` sends `./backend`, from its package.json; none when it does not say. */
export const backendExport = (dir: string): BackendExport | undefined => {
  const json: unknown = JSON.parse(
    readFileSync(path.join(dir, "package.json"), "utf-8")
  );
  const target = Option.getOrUndefined(
    Option.flatMapNullishOr(
      Schema.decodeUnknownOption(Manifest)(json),
      (manifest) => exportTarget(manifest.exports, "./backend")
    )
  );
  if (target === undefined) {
    return undefined;
  }
  const file = path.resolve(dir, target);
  return { exists: existsSync(file), file, target };
};

/** A layer's `./backend` module, as far as the rule needs it. */
const BackendModule = Schema.Struct({
  backendContracts: Schema.declare(
    (value): value is (backend: string) => object => Predicate.isFunction(value)
  ),
});
/** What `backendContracts` returns: contracts by name, among whatever else it holds. */
const Made = Schema.Record(Schema.String, Schema.Unknown);
/** A contract as `defineFunction` returns it. */
const isContract = Schema.is(
  Schema.Struct({
    description: Schema.String,
    id: Schema.String,
    input: Schema.Unknown,
    json: Schema.Unknown,
    output: Schema.Unknown,
  })
);

/** The ids the layer in `dir` names for `backend`, by importing its `./backend` and calling it. */
export const backendContractsOf = async (
  dir: string,
  backend: string
): Promise<BackendContracts> => {
  const exported = backendExport(dir);
  if (exported === undefined) {
    return { kind: "no-export" };
  }
  if (!exported.exists) {
    return { kind: "no-file" };
  }
  const module: unknown = await import(pathToFileURL(exported.file).href);
  const decoded = Schema.decodeUnknownOption(BackendModule)(module);
  if (Option.isNone(decoded)) {
    return { kind: "no-function" };
  }
  const made = Schema.decodeUnknownOption(Made)(
    decoded.value.backendContracts(backend)
  );
  const ids = Object.values(Option.getOrElse(made, () => ({}))).flatMap(
    (contract) => (isContract(contract) ? [contract.id] : [])
  );
  return ids.length === 0 ? { kind: "no-contracts" } : { ids, kind: "ids" };
};
