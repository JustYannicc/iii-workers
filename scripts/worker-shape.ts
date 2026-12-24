// The shape every worker here keeps: iii's conventions (docs/iii-way.md) plus the ones we chose.
// Each rule takes what it reads as plain values and returns the problems it finds, one sentence
// each, so the rules can be tested without a worker on disk. check-worker.ts reads the workers.
import { readFileSync } from "node:fs";

import { Predicate } from "effect";
import { parse } from "yaml";

import { routerPrefix, SLOTS, STOCK_NAMESPACES } from "./stock-workers.ts";

/** A function a worker registers, as the engine sees it. */
export interface Registered {
  readonly id: string;
  readonly description: string;
  readonly requestFormat: unknown;
  readonly responseFormat: unknown;
  readonly private: boolean;
  /** Plumbing kept out of default listings (`metadata: { internal: true }`): a hook, a route's target. */
  readonly hidden: boolean;
  /** Its `visibility` leaves out the model (`["app"]`): MCP hosts list it for the app's views only. */
  readonly appOnly?: boolean;
  /** Who may call it, as its contract says (`callers`); absent when it says nothing. */
  readonly callers?: string | undefined;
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
// Under a router provider's `provider::<id>::`, the router's own names keep their snake_case.
const ROUTER_ID = /^[a-z0-9][a-z0-9_-]*(?:::[a-z0-9][a-z0-9_-]*)+$/u;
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

/** Only the 0.28 migration accepts the previous engine. Later upgrades need their own proof. */
export const engineRange = (sdk: string): string => {
  const [major, minor] = sdk.split(".").map(Number);
  if (major === 0 && minor === 28) {
    return ">=0.27.0 <0.29.0";
  }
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

/**
 * How a worker's `dev` starts: III_URL checked against this worktree's scratch engine first, by a
 * module node loads before the worker on every start, watch restarts included.
 */
export const DEV_GUARD = "--import ../../scripts/engine-check.ts";
/** Whether node loads the check before anything else it runs. */
export const isGuardedDev = (dev: string): boolean =>
  dev.startsWith(`node ${DEV_GUARD} `);
export const guardedDev = (dev: string): string =>
  isGuardedDev(dev) ? dev : dev.replace(/^node /u, `node ${DEV_GUARD} `);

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
  (manifest) => {
    const start = text(scriptsOf(manifest).start);
    if (start === "") {
      return "iii.worker.yaml has no scripts.start; the registry refuses it. Fix: `scripts:` / `start: node dist/index.js`";
    }
    return start === "node dist/index.js"
      ? undefined
      : "iii.worker.yaml scripts.start differs from the bundle preflight. Fix: use `start: node dist/index.js`";
  },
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
  (_manifest, pkg) => {
    const dev = text(isRecord(pkg.scripts) ? pkg.scripts.dev : undefined);
    return dev !== "" && !isGuardedDev(dev)
      ? "package.json scripts.dev starts the worker without checking that III_URL is this worktree's scratch engine. Fix: `node scripts/guard-dev.ts` adds `--import ../../scripts/engine-check.ts` to it"
      : undefined;
  },
  (_manifest, pkg) =>
    isRecord(pkg.exports) && "./contracts" in pkg.exports
      ? undefined
      : 'package.json does not export ./contracts, so callers cannot import them. Fix: `"exports": { "./contracts": "./src/contracts.ts" }`',
  (_manifest, pkg) =>
    isRecord(pkg.scripts) && isTypecheck(text(pkg.scripts.typecheck))
      ? undefined
      : `package.json typecheck is not \`tsc --noEmit -p <tsconfig>\`, so pnpm typecheck finds no project of it to check with tsc and tsrs. Fix: \`"typecheck": "${TYPECHECK}"\``,
];

/**
 * The worker's projects (a `tsconfig.json` in a folder of the worker, such as `ui/`) that its
 * `typecheck` does not name, so neither tsc nor Effect's diagnostics look at them.
 */
export const unnamedProjects = (
  found: readonly string[],
  named: readonly string[]
): string[] =>
  found.flatMap((project) =>
    named.includes(project)
      ? []
      : [
          `${project} is a project its typecheck script does not name, so pnpm typecheck never checks it. Fix: add \` && tsc --noEmit -p ${project}\` to "typecheck"`,
        ]
  );

/** A tsconfig as the type check reads it: the files it extends, resolved, and whether it sets plugins. */
export interface LoadedTsconfig {
  readonly extends: readonly string[];
  /** The `extends` entries that name no file, as the type check would fail on them. */
  readonly unresolved: readonly string[];
  readonly setsPlugins: boolean;
}

/** A project's `extends` chain: every file it reaches, and the one its `plugins` come from. */
export interface TsconfigChain {
  readonly reaches: ReadonlySet<string>;
  readonly pluginsFrom: string | undefined;
  readonly unresolved: readonly string[];
}

/**
 * Follow `file`'s `extends` as TypeScript does: a file's own `plugins` win, else the last entry of
 * its `extends` whose chain has some. `load` gives a file's resolved `extends`, or undefined when it
 * cannot be read; a cycle stops.
 */
export const tsconfigChain = (
  file: string,
  load: (file: string) => LoadedTsconfig | undefined,
  seen: ReadonlySet<string> = new Set()
): TsconfigChain | undefined => {
  const loaded = load(file);
  if (loaded === undefined || seen.has(file)) {
    return undefined;
  }
  const inner = new Set([...seen, file]);
  const chains = loaded.extends.flatMap(
    (parent) => tsconfigChain(parent, load, inner) ?? []
  );
  return {
    pluginsFrom: loaded.setsPlugins
      ? file
      : chains.findLast((chain) => chain.pluginsFrom !== undefined)
          ?.pluginsFrom,
    reaches: new Set([file, ...chains.flatMap((chain) => [...chain.reaches])]),
    unresolved: [
      ...loaded.unresolved,
      ...chains.flatMap((chain) => chain.unresolved),
    ],
  };
};

/**
 * One of a worker's projects (`tsconfig.json`, or another its `typecheck` names, such as a page's
 * `ui/tsconfig.json`) takes Effect's plugins from `effect` (tsconfig.effect.json) and nowhere
 * else; the worker's own also reaches `base` (tsconfig.base.json) for the repository's options.
 */
export const tsconfigProblems = (
  project: string,
  chain: TsconfigChain | undefined,
  files: { readonly base: string; readonly effect: string }
): string[] => {
  if (chain === undefined) {
    return [
      `${project} cannot be read (missing, or not JSON with comments). Fix: keep it as workers/greeter has it`,
    ];
  }
  const own = project === "tsconfig.json";
  const problems: string[] = chain.unresolved.map(
    (entry) =>
      `${project} extends ${entry}, which names no file, so its chain cannot be read. Fix: correct the path, or export the file from its package`
  );
  if (problems.length > 0) {
    return problems;
  }
  if (own && !chain.reaches.has(files.base)) {
    problems.push(
      `${project} does not extend the repository's, so the type check runs without its options and Effect's diagnostics. Fix: \`"extends": "../../tsconfig.base.json"\``
    );
  } else if (chain.pluginsFrom === undefined) {
    problems.push(
      `${project} does not reach tsconfig.effect.json, so Effect's diagnostics do not run on it. Fix: for a page, extend "iii-effect-ui/tsconfig.page.json", as workers/greeter/ui/tsconfig.json does; otherwise add "${"../".repeat(project.split("/").length + 1)}tsconfig.effect.json" to its "extends", or to that of the config it extends`
    );
  } else if (chain.pluginsFrom !== files.effect) {
    problems.push(
      `${project} takes compilerOptions.plugins from ${chain.pluginsFrom}, which replace Effect's and turn its diagnostics off. Fix: remove them; keep a diagnostic on purpose with @effect-diagnostics-next-line (AGENTS.md)`
    );
  }
  return problems;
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

/** Its id: under the worker's prefix, in kebab-case, never in a namespace a stock worker owns. */
const idProblems = (id: string, prefixes: readonly string[]): string[] => {
  // A stock layer's function this worker serves as the layer's backend keeps the layer's id.
  if (SLOTS.get(id) === prefixes[0]) {
    return [];
  }
  const problems: string[] = [];
  // A model provider's functions are named as llm-router calls them (stock-workers.ts).
  const routed = routerPrefix(prefixes[0] ?? "");
  const routerOwn =
    routed !== undefined &&
    prefixes.includes(routed) &&
    id.startsWith(`${routed}::`);
  if (!(routerOwn ? ROUTER_ID : ID).test(id)) {
    problems.push(
      `${id} is not lowercase kebab-case segments joined by ::. Fix: such as ${prefixes[0]}::items::list`
    );
  }
  const namespace = id.split("::")[0] ?? "";
  // A worker named `provider-<x>` or `judge-<x>` owns its own name's namespace: the name rule
  // refuses the names of iii's own (templates.ts, STOCK).
  if (
    !routerOwn &&
    (STOCK_NAMESPACES.has(namespace) ||
      (namespace !== prefixes[0] && /^(?:provider|judge)-/u.test(namespace)))
  ) {
    problems.push(
      `${id} is in ${namespace}::, which a stock iii worker owns. Fix: call that worker, or plug into it as docs/iii-way.md's layer map says; never stand in for it`
    );
  }
  if (!prefixes.some((prefix) => id.startsWith(`${prefix}::`))) {
    problems.push(
      `${id} does not start with ${prefixes.join(":: or ")}::. Fix: rename it under the worker's own prefix`
    );
  }
  return problems;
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
    problems.push(...idProblems(fn.id, prefixes));
    // visibility only hides a function from the model; any worker, an agent's session and iii
    // call still reach it. A function marked for views says whether that matters.
    // A private function already refuses every caller but its worker.
    if (fn.appOnly === true && !fn.private && fn.callers === undefined) {
      problems.push(
        `${fn.id} is marked visibility: ["app"], which hides it from the model and refuses nobody: any worker, an agent's session and iii call still reach it. Fix: callers: "app" on its contract, so serve refuses every caller but the worker and its console page (mcp-apps never offers it to views); or callers: "any" when another worker, or a view through mcp-apps, calls it`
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
export const matches = (pattern: string, id: string) =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&"))
      .join(".*")}$`,
    "u"
  ).test(id);

/** One permission rule in the unconditional subset this checker understands. */
export const ruleOf = (
  rule: unknown
): { readonly pattern: string; readonly deny: boolean } | undefined => {
  if (typeof rule === "string") {
    return { deny: rule.startsWith("!"), pattern: rule.replace(/^!/u, "") };
  }
  if (
    isRecord(rule) &&
    Object.keys(rule).every((key) =>
      ["function", "action", "rule_id"].includes(key)
    ) &&
    (rule.rule_id === undefined ||
      rule.rule_id === null ||
      Predicate.isString(rule.rule_id)) &&
    typeof rule.function === "string" &&
    (rule.action === "allow" || rule.action === "deny")
  ) {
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
        `iii-permissions.yaml rule ${index + 1} is not an id, '!id', or an unconditional { function, action } with action allow or deny. Fix: use one of those forms. Only an optional string rule_id is supported alongside function and action`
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
  // An event needs no deny: it is private, so only its worker calls it. One it has does not fail,
  // but the console gives every chat a deployment's denies as its own, and a chat may not observe
  // what it may not call. So a watch's `on-event`, beside its `watch`, which a chat has to observe,
  // must have none, and being private is all that guards it.
  const isWatchEvent = (id: string) =>
    id.endsWith("::on-event") &&
    ids.includes(id.replace(/on-event$/u, "watch"));
  for (const fn of registered) {
    if (isWatchEvent(fn.id)) {
      if (!fn.private) {
        problems.push(
          `${fn.id} is a watch's event and not private: anyone could call it and fake a change. Fix: \`private: true\` on its contract`
        );
      }
      if (denied(fn.id)) {
        problems.push(
          `iii-permissions.yaml denies ${fn.id}, so no chat could observe its watch. Fix: remove the rule; being private keeps it from being called`
        );
      }
    } else if (fn.hidden && fn.id.endsWith("::poll") && !denied(fn.id)) {
      problems.push(
        `iii-permissions.yaml does not deny ${fn.id}, which only the worker's own clock calls. Fix: add \`- "!${fn.id}"\``
      );
    }
  }
  return problems;
};
