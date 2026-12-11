// The shape every worker here keeps: iii's conventions (docs/iii-way.md) plus the ones we chose.
// Each rule takes what it reads as plain values and returns the problems it finds, one sentence
// each, so the rules can be tested without a worker on disk. check-worker.ts reads the workers.
import { readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "yaml";

import { STOCK_NAMESPACES } from "./stock-workers.ts";

/** A function a worker registers, as the engine sees it. */
export interface Registered {
  readonly id: string;
  readonly description: string;
  readonly requestFormat: unknown;
  readonly responseFormat: unknown;
  readonly private: boolean;
  /** Plumbing kept out of default listings (`metadata: { internal: true }`): a hook, a route's target. */
  readonly hidden: boolean;
}

/** The keys iii's manifest reference, the registry and iii's own workers use. */
const MANIFEST_KEYS = new Set([
  "iii",
  "name",
  "language",
  "deploy",
  "manifest",
  "bin",
  "description",
  "license",
  "repo",
  "tags",
  "config",
  "dependencies",
  "experimental",
  "iii_engine_version",
  "scripts",
  "runtime",
  "env",
  "resources",
]);
const NAME = /^[a-z0-9][a-z0-9_-]*$/u;
const ID = /^[a-z0-9][a-z0-9-]*(?:::[a-z0-9][a-z0-9-]*)+$/u;
// What `registry publish` needs to show a schema instead of "unknown" (iii's interface check).
const TYPED = [
  "type",
  "properties",
  "$ref",
  "allOf",
  "anyOf",
  "oneOf",
  "enum",
  "items",
  "const",
];

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A JSON file's object, or {} when it holds something else. Throws when it is not JSON. */
export const readJson = (file: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(readFileSync(file, "utf-8"));
  return isRecord(value) ? value : {};
};

export const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** The engine range a worker on `iii-sdk` `sdk` declares: that minor and no other. */
export const engineRange = (sdk: string): string => {
  const [major, minor] = sdk.split(".").map(Number);
  return `>=${major}.${minor}.0 <${major}.${Number(minor) + 1}.0`;
};

/** A rule over a parsed manifest: the problem it finds, or undefined. */
type ManifestRule = (
  manifest: Record<string, unknown>,
  pkg: Record<string, unknown>
) => string | undefined;

const fixed =
  (key: string, value: string): ManifestRule =>
  (manifest) =>
    manifest[key] === value
      ? undefined
      : `iii.worker.yaml ${key} is not ${value}. Fix: set \`${key}: ${value}\``;

const isTagList = (tags: unknown) =>
  Array.isArray(tags) &&
  tags.length > 0 &&
  tags.every((tag) => typeof tag === "string" && tag === tag.toLowerCase()) &&
  new Set(tags).size === tags.length;

const isDependencyMap = (dependencies: unknown) =>
  dependencies === undefined ||
  (isRecord(dependencies) &&
    Object.entries(dependencies).every(
      ([key, range]) => NAME.test(key) && typeof range === "string"
    ));

const scriptsOf = (manifest: Record<string, unknown>) =>
  isRecord(manifest.scripts) ? manifest.scripts : {};

/** The type check of one project, as a package's `typecheck` script runs it. */
export const TYPECHECK = "tsc --noEmit -p tsconfig.json";

/**
 * A package's projects, from its `typecheck` script: `tsc --noEmit -p <tsconfig>`, `&&` for
 * more. `pnpm typecheck` (scripts/typecheck.ts) reads them to run tsc and tsrs on each.
 */
export const projectsOf = (script: string): string[] | undefined => {
  const projects = script
    .split(" && ")
    .map((command) => /^tsc --noEmit -p (?<p>\S+)$/u.exec(command)?.groups?.p);
  return projects.every((project) => project !== undefined)
    ? projects
    : undefined;
};

/** The worker's own project first, then any inside the worker (a UI). */
const isTypecheck = (script: string) => {
  const [first, ...rest] = projectsOf(script) ?? [];
  return (
    first === "tsconfig.json" &&
    rest.every((project) => /^(?:[\w-]+\/)+tsconfig\.json$/u.test(project))
  );
};

const MANIFEST_RULES: readonly ManifestRule[] = [
  fixed("iii", "v1"),
  fixed("language", "javascript"),
  fixed("deploy", "bundle"),
  fixed("manifest", "package.json"),
  (manifest, pkg) =>
    text(manifest.name) === pkg.name
      ? undefined
      : `iii.worker.yaml name ${text(manifest.name)} is not package.json name ${text(pkg.name)}. Fix: make them the same`,
  (manifest) =>
    NAME.test(text(manifest.name))
      ? undefined
      : `name ${text(manifest.name)} is not lowercase letters, digits, - and _. Fix: rename it; the registry refuses it`,
  (manifest) => {
    const description = text(manifest.description);
    return description !== "" && !description.includes("\n")
      ? undefined
      : "iii.worker.yaml description is not one line. Fix: one sentence saying what the worker does";
  },
  (manifest, pkg) =>
    text(manifest.license) !== "" && manifest.license === pkg.license
      ? undefined
      : "iii.worker.yaml license is missing or differs from package.json. Fix: `license: Apache-2.0` in both",
  (manifest) =>
    text(manifest.repo).startsWith("https://")
      ? undefined
      : "iii.worker.yaml repo is not an https:// address. Fix: `repo: https://github.com/JustYannicc/iii-workers`",
  (manifest) =>
    isTagList(manifest.tags)
      ? undefined
      : "iii.worker.yaml has no tags (iii requires a non-empty list). Fix: `tags:` with a few distinct lowercase words, such as the service and what it does",
  (manifest) =>
    text(scriptsOf(manifest).start) === ""
      ? "iii.worker.yaml has no scripts.start; the registry refuses it. Fix: `scripts:` / `start: node dist/index.js`"
      : undefined,
  (manifest) =>
    "setup" in scriptsOf(manifest)
      ? "iii.worker.yaml has scripts.setup; the registry refuses it in a bundle. Fix: remove it"
      : undefined,
  (manifest) =>
    isDependencyMap(manifest.dependencies)
      ? undefined
      : 'iii.worker.yaml dependencies is not a map of worker name to version range. Fix: `<worker>: "latest"` per line',
  (_manifest, pkg) =>
    /^\d+\.\d+\.\d+$/u.test(text(pkg.version))
      ? undefined
      : "package.json version is not MAJOR.MINOR.PATCH. Fix: such as 0.0.1",
  (_manifest, pkg) =>
    isRecord(pkg.exports) && "./contracts" in pkg.exports
      ? undefined
      : 'package.json does not export ./contracts, so callers cannot import them. Fix: `"exports": { "./contracts": "./src/contracts.ts" }`',
  (_manifest, pkg) =>
    isRecord(pkg.scripts) && isTypecheck(text(pkg.scripts.typecheck))
      ? undefined
      : `package.json typecheck is not \`tsc --noEmit -p <tsconfig>\`, so pnpm typecheck finds no project of it to check with tsc and tsrs. Fix: \`"typecheck": "${TYPECHECK}"\``,
];

/** The repository's files a worker's `project` extends, as paths from the repository's root. */
const extendedFiles = (project: string, extended: unknown): string[] =>
  (Array.isArray(extended) ? extended : [extended])
    .filter(
      (entry): entry is string =>
        typeof entry === "string" && entry.startsWith(".")
    )
    .map((entry) =>
      path.posix.normalize(
        path.posix.join("workers/w", path.posix.dirname(project), entry)
      )
    );

/**
 * The worker's projects (`tsconfig.json` in a folder of the worker, such as `ui/`) that its
 * `typecheck` does not name, so neither tsc nor Effect's diagnostics look at them.
 */
export const unnamedProjects = (
  found: readonly string[],
  named: readonly string[]
): string[] =>
  found
    .filter((project) => !named.includes(project))
    .map(
      (project) =>
        `${project} is a project its typecheck script does not name, so pnpm typecheck never checks it. Fix: add \` && tsc --noEmit -p ${project}\` to "typecheck"`
    );

/**
 * One of a worker's projects (`tsconfig.json`, or another its `typecheck` names, such as a page's
 * `ui/tsconfig.json`) takes Effect's diagnostics, and sets no `plugins` of its own, which would
 * replace them. The worker's own extends the base; another may extend another config beside
 * `tsconfig.effect.json`, as a page does iii's console config.
 */
export const tsconfigProblems = (
  project: string,
  tsconfig: Record<string, unknown> | undefined
): string[] => {
  if (tsconfig === undefined) {
    return [
      `${project} cannot be read as plain JSON (missing, a comment or a trailing comma). Fix: keep it as workers/greeter has it`,
    ];
  }
  const extended = extendedFiles(project, tsconfig.extends);
  const own = project === "tsconfig.json";
  const reaches = own
    ? extended.includes("tsconfig.base.json")
    : extended.some(
        (file) =>
          file === "tsconfig.base.json" || file === "tsconfig.effect.json"
      );
  const fix = own
    ? '`"extends": "../../tsconfig.base.json"`'
    : '`"extends": ["<its own base>", "../../../tsconfig.effect.json"]`, as workers/greeter/ui/tsconfig.json has it';
  return [
    ...(reaches
      ? []
      : [
          `${project} does not extend ${own ? "the repository's" : "tsconfig.effect.json"}, so Effect's diagnostics do not run on it. Fix: ${fix}`,
        ]),
    ...(isRecord(tsconfig.compilerOptions) &&
    "plugins" in tsconfig.compilerOptions
      ? [
          `${project} sets compilerOptions.plugins, which replaces Effect's and turns its diagnostics off. Fix: remove it; keep a diagnostic on purpose with @effect-diagnostics-next-line (AGENTS.md)`,
        ]
      : []),
  ];
};

/** `iii.worker.yaml` against `package.json` and the engine range of the pinned SDK. */
export const manifestProblems = (
  manifestText: string,
  pkg: Record<string, unknown>,
  engine: string
): string[] => {
  const manifest: unknown = parse(manifestText);
  if (!isRecord(manifest)) {
    return [
      "iii.worker.yaml is not a YAML mapping. Fix: copy the shape of workers/greeter/iii.worker.yaml",
    ];
  }
  const unknownKeys = Object.keys(manifest)
    .filter((key) => !MANIFEST_KEYS.has(key))
    .map(
      (key) =>
        `iii.worker.yaml has key ${key}, which iii does not know. Fix: remove it or correct its spelling`
    );
  return [
    ...unknownKeys,
    ...[...MANIFEST_RULES, fixed("iii_engine_version", engine)].flatMap(
      (rule) => rule(manifest, pkg) ?? []
    ),
  ];
};

/** Every function: an id under the worker's prefix, a description, typed formats. */
export const functionProblems = (
  registered: readonly Registered[],
  prefixes: readonly string[]
): string[] => {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const fn of registered) {
    if (seen.has(fn.id)) {
      problems.push(
        `${fn.id} is registered twice. Fix: give one of them another id`
      );
    }
    seen.add(fn.id);
    if (!ID.test(fn.id)) {
      problems.push(
        `${fn.id} is not lowercase kebab-case segments joined by ::. Fix: such as ${prefixes[0]}::items::list`
      );
    }
    const namespace = fn.id.split("::")[0] ?? "";
    if (
      STOCK_NAMESPACES.has(namespace) ||
      /^(?:provider|judge)-/u.test(namespace)
    ) {
      problems.push(
        `${fn.id} is in ${namespace}::, which a stock iii worker owns. Fix: call that worker, or plug into it as docs/iii-way.md's layer map says; never stand in for it`
      );
    }
    if (!prefixes.some((prefix) => fn.id.startsWith(`${prefix}::`))) {
      problems.push(
        `${fn.id} does not start with ${prefixes.join(":: or ")}::. Fix: rename it under the worker's own prefix`
      );
    }
    if (fn.description.trim() === "") {
      problems.push(
        `${fn.id} has no description. Fix: a sentence on its contract saying what it does and when to call it`
      );
    }
    for (const [which, format] of [
      ["request", fn.requestFormat],
      ["response", fn.responseFormat],
    ] as const) {
      if (!isRecord(format) || !TYPED.some((key) => key in format)) {
        problems.push(
          `${fn.id} has no typed ${which} schema; the registry would show "unknown". Fix: a Schema.Struct with its fields`
        );
      }
    }
  }
  return problems;
};

/** A permission rule's pattern names `id`: the id itself, or a glob with `*` anywhere. */
const matches = (pattern: string, id: string) =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&"))
      .join(".*")}$`,
    "u"
  ).test(id);

/** One rule of iii's two forms: `id` / `'!id'`, or `{ function, action }`. */
const ruleOf = (
  rule: unknown
): { readonly pattern: string; readonly deny: boolean } | undefined => {
  if (typeof rule === "string") {
    return { deny: rule.startsWith("!"), pattern: rule.replace(/^!/u, "") };
  }
  if (isRecord(rule) && typeof rule.function === "string") {
    return { deny: rule.action === "deny", pattern: rule.function };
  }
  return undefined;
};

/** `iii-permissions.yaml`: iii's shape, only the worker's own functions, plumbing denied. */
export const permissionProblems = (
  permissionsText: string,
  registered: readonly Registered[],
  reloadHook: string | undefined
): string[] => {
  const policy: unknown = parse(permissionsText);
  if (
    !isRecord(policy) ||
    policy.version !== 1 ||
    !Array.isArray(policy.rules)
  ) {
    return [
      "iii-permissions.yaml is not `version: 1` with a `rules:` list. Fix: copy the shape of workers/greeter/iii-permissions.yaml",
    ];
  }
  const problems: string[] = [];
  const rules = policy.rules.map(ruleOf);
  const ids = registered.map((fn) => fn.id);
  for (const [index, rule] of rules.entries()) {
    if (rule === undefined) {
      problems.push(
        `iii-permissions.yaml rule ${index + 1} is neither an id, '!id', nor { function, action }. Fix: write it in one of those forms`
      );
    } else if (!ids.some((id) => matches(rule.pattern, id))) {
      problems.push(
        `iii-permissions.yaml names ${rule.pattern}, which the worker does not register. Fix: correct the id or remove the line`
      );
    }
  }
  // First match wins, as iii reads the file.
  const denied = (id: string) =>
    rules.find((rule) => rule !== undefined && matches(rule.pattern, id))
      ?.deny === true;
  if (reloadHook !== undefined && !denied(reloadHook)) {
    problems.push(
      `iii-permissions.yaml does not deny ${reloadHook}, which iii requires of every worker with settings. Fix: add \`- "!${reloadHook}"\` as the first rule`
    );
  }
  for (const fn of registered) {
    if (fn.private && !denied(fn.id)) {
      problems.push(
        `iii-permissions.yaml does not deny the event function ${fn.id}. Fix: add \`- "!${fn.id}"\``
      );
    }
  }
  return problems;
};
