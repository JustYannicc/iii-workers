// Fail when a worker departs from the shape docs/iii-way.md agrees on: iii's manifest, function,
// permission and skill conventions, and ours. The rules are in worker-shape.ts and worker-docs.ts.
//   pnpm check:worker            every folder in workers/
//   pnpm check:worker hello      one
//   pnpm check:worker --only a b   reads every folder, and reports only what names one of these
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Option, Result, Schema } from "effect";
import { parse as parseJsonc } from "jsonc-parser";
import type { ParseError } from "jsonc-parser";

import { registration } from "../packages/iii-effect/src/contract.ts";
import {
  configChangeId,
  connectionsId,
  settingsContentId,
  settingsStatusId,
  uiContentId,
} from "../packages/iii-effect/src/ids.ts";
import { jsonFormat } from "../packages/iii-effect/src/json-format.ts";
import { settingsFormat } from "../packages/iii-effect/src/settings-entry.ts";
import { viewReaderId } from "../packages/iii-effect/src/view-spec.ts";
import { matchesGlob } from "../workers/agent-guard/src/globs.ts";
import { DEFAULT_DENY } from "../workers/agent-guard/src/settings.ts";
import { administersProblems, deniedFirst } from "./administers.ts";
import { offeredToAgents } from "./approved-by.ts";
import {
  callerBoundProblems,
  malformedUnbound,
  readUnbound,
  unboundProblems,
} from "./caller-bound.ts";
import {
  byHandOf,
  connectionLogoProblems,
  networksOf,
} from "./connection-logos.ts";
import {
  connectionSourceProblems,
  readPendingSources,
  servicesOf,
  withoutReadProblems,
} from "./connection-sources.ts";
import { connectionsProblems } from "./connections-needs.ts";
import { tsFiles } from "./contract-imports.ts";
import {
  ALLOW_FILE,
  allowedAt,
  answerSchema,
  credentialFields,
  credentialProblems,
  grownAllowed,
  ownContracts,
  readAllowed,
  staleAllowed,
} from "./credentials.ts";
import type { Allowed } from "./credentials.ts";
import { doorOfferProblems } from "./door-offer.ts";
import { engineFieldFindings } from "./engine-field.ts";
import { exitCleanUpProblems } from "./exit-clean-up.ts";
import { forgetsRemovedProblems } from "./forgets-removed.ts";
import { generatedRegistrations } from "./generated-registrations.ts";
import { keepsProblems } from "./keeps.ts";
import {
  keyGuardProblems,
  malformedModes,
  readModes,
} from "./key-guard-modes.ts";
import {
  backendContractsOf,
  backendExport,
  backendName,
  backendProblems,
  isLayer,
  layerProblems,
  layersWithoutBackend,
  listProblems,
  runtimeImports,
  servesLayer,
} from "./layers.ts";
import { askedOf, leftMain } from "./left-main.ts";
import { lineHeldProblems } from "./line-held.ts";
import { lintDirectiveProblems } from "./lint-directives.ts";
import {
  loggedFailureProblems,
  packageLogProblems,
} from "./logged-failures.ts";
import { readBaseline } from "./on-behalf-baseline.ts";
import {
  ON_BEHALF_DIR,
  baselineProblems,
  goneWorkers,
  listedIn,
  sendsOrSpendsCount,
} from "./on-behalf-ratchet.ts";
import { onBehalfProblems, unmarkedWrites } from "./on-behalf.ts";
import type { ActsFor } from "./on-behalf.ts";
import { pathTemplateProblems } from "./path-templates.ts";
import { RAISE_PENDING } from "./raise-pending.ts";
import { refusingMarkProblems } from "./refusing-rule.ts";
import { PENDING_FILE, readPending } from "./request-paths-pending.ts";
import { requestPathProblems } from "./request-paths.ts";
import { secretAnswerProblems, secretDoorProblems } from "./secret-answers.ts";
import { readPendingChecks, serviceCheckProblems } from "./service-checks.ts";
import { pendingLimitsOf, serviceLimitProblems } from "./service-limits.ts";
import pendingSettings from "./settings-pending.json" with { type: "json" };
import { settingsProblems } from "./settings-problems.ts";
import { importsOf as importsIn } from "./source-tree.ts";
import { isOwnId, ownerOf, ownPrefixes } from "./stock-workers.ts";
import {
  goneUnits,
  packageProblems,
  readList,
  swallowedLoopProblems,
} from "./swallowed-loops.ts";
import { LAYER_NOUNS, STOCK } from "./templates.ts";
import { toolStepProblems } from "./tool-steps.ts";
import { traceHeaderProblems } from "./trace-headers.ts";
import { tracePayloadProblems } from "./trace-payloads.ts";
import {
  formWeightProblems,
  pageWeightProblems,
  raisedWeights,
  readWeights,
  WEIGHT_FILE,
  weightsAt,
} from "./ui-weight.ts";
import type { Weights } from "./ui-weight.ts";
import { jsonWriteProblems } from "./web-json.ts";
import { kitProblems } from "./web-sessions-kit.ts";
import {
  actsFor,
  calleeMarks,
  definedOutside,
  isInternal,
  namedContracts,
} from "./worker-contracts.ts";
import {
  eventProblems,
  isEventId,
  raiseProblems,
  readmeProblems,
  skillProblems,
  unknownIds,
} from "./worker-docs.ts";
import {
  engineRange,
  functionProblems,
  isRecord,
  manifestProblems,
  permissionProblems,
  projectsOf,
  readJson,
  text,
  tsconfigChain,
  tsconfigProblems,
  unnamedProjects,
} from "./worker-shape.ts";
import type { LoadedTsconfig, Registered } from "./worker-shape.ts";
import { uiProblems } from "./worker-ui.ts";
import { sweepProblems, workflowSweeps } from "./workflow-sweep.ts";
import {
  contractModules,
  writeBeforeQuestionProblems,
  writesAmong,
} from "./write-before-question.ts";

const root = path.resolve(import.meta.dirname, "..");
const realRoot = realpathSync(root);
const rootPackage = readJson(path.join(root, "package.json"));
const sdk = text(
  isRecord(rootPackage.devDependencies)
    ? rootPackage.devDependencies["iii-sdk"]
    : undefined
);

/**
 * The `tsconfig.json` files in the worker's folders, at any depth (a page's `ui/`), as worker
 * paths. A link is not followed, so another package's files never count.
 */
const nestedProjects = (dir: string, at = dir): string[] =>
  readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
    // node_modules holds other packages; a link (not a directory here) is not followed.
    if (!entry.isDirectory() || entry.name === "node_modules") {
      return [];
    }
    const folder = path.join(at, entry.name);
    const project = path.join(folder, "tsconfig.json");
    return [
      ...(existsSync(project)
        ? [path.relative(dir, project).replaceAll(path.sep, "/")]
        : []),
      ...nestedProjects(dir, folder),
    ];
  });

/** The file a tsconfig path names: itself, or with `.json`. */
const tsconfigAt = (candidate: string) =>
  [candidate, `${candidate}.json`].find(
    (file) => existsSync(file) && statSync(file).isFile()
  );

/** A package's tsconfig: its `tsconfig` field for a bare name, else what Node resolves. */
const packageTsconfig = (dir: string, entry: string): string | undefined => {
  const require = createRequire(path.join(dir, "tsconfig.json"));
  const bare = /^(?:@[^/]+\/)?[^/@]+$/u.test(entry);
  try {
    if (bare) {
      const manifest = require.resolve(`${entry}/package.json`);
      const field = text(readJson(manifest).tsconfig);
      return tsconfigAt(
        path.join(
          path.dirname(manifest),
          field === "" ? "tsconfig.json" : field
        )
      );
    }
    // Node's resolver, as TypeScript's, follows the package's `exports`.
    return require.resolve(entry);
  } catch {
    return undefined;
  }
};

/** A file `entry` names from `dir`, as TypeScript finds an `extends`, at its real path. */
const resolveExtends = (dir: string, entry: string): string | undefined => {
  const file =
    entry.startsWith(".") || path.isAbsolute(entry)
      ? tsconfigAt(path.resolve(dir, entry))
      : packageTsconfig(dir, entry);
  return file === undefined ? undefined : realpathSync(file);
};

const fromRoot = (file: string) => path.relative(realRoot, file);

/** A tsconfig, read as TypeScript reads one: JSON with comments and trailing commas. */
const loadTsconfig = (file: string): LoadedTsconfig | undefined => {
  if (!existsSync(file)) {
    return undefined;
  }
  const errors: ParseError[] = [];
  const value: unknown = parseJsonc(readFileSync(file, "utf-8"), errors, {
    allowTrailingComma: true,
  });
  if (errors.length > 0 || !isRecord(value)) {
    return undefined;
  }
  const entries: unknown[] = Array.isArray(value.extends)
    ? value.extends
    : [value.extends];
  const named = entries.filter(
    (entry): entry is string => typeof entry === "string"
  );
  const resolved = named.map((entry) => ({
    entry,
    file: resolveExtends(path.dirname(file), entry),
  }));
  return {
    extends: resolved.flatMap(({ file: parent }) => parent ?? []),
    unresolved: resolved.flatMap(({ entry, file: parent }) =>
      parent === undefined ? [`${entry} (from ${fromRoot(file)})`] : []
    ),
    setsPlugins:
      isRecord(value.compilerOptions) && "plugins" in value.compilerOptions,
  };
};

/** One of the worker's projects, its chain given as paths from the repository's root. */
const chainOf = (dir: string, project: string) => {
  const chain = tsconfigChain(
    path.join(realpathSync(dir), project),
    loadTsconfig
  );
  return chain === undefined
    ? undefined
    : {
        pluginsFrom:
          chain.pluginsFrom === undefined
            ? undefined
            : fromRoot(chain.pluginsFrom),
        reaches: new Set([...chain.reaches].map(fromRoot)),
        unresolved: chain.unresolved,
      };
};

const REQUIRED = [
  "iii.worker.yaml",
  "README.md",
  "package.json",
  "skills/SKILL.md",
  "iii-permissions.yaml",
  "src/contracts.ts",
  "src/index.ts",
  "tsconfig.json",
];

// The writes that said nothing of whom they act for before every write had to.
const baseline = readBaseline();
// The private workers whose request paths still hold values, until they move to params.
const pending = readPending(root);
// The services nothing can prove an account of yet, each with why.
const pendingChecks = readPendingChecks();
// The services that do not yet say where a person gets what they ask for.
const pendingSources = readPendingSources();
// The files where a call's failure was swallowed inside a loop before the rule, by how many.
const swallowedListed = readList(root);
// The contracts allowed to narrow iii-effect's key guard, each with why.
const KEY_GUARD_MODES = readModes(root);
// The contracts whose handler reads its caller though that does not matter, each with why.
const UNBOUND = readUnbound(root);
// Answer fields named like a credential that are none, each with why; and every such field found,
// by function id, to tell which entries are stale.
const allowedRead = existsSync(path.join(root, ALLOW_FILE))
  ? readAllowed(readFileSync(path.join(root, ALLOW_FILE), "utf-8"))
  : Option.some({});
const allowed: Allowed = Option.getOrElse(allowedRead, () => ({}));
const credentialLike = new Map<string, string[]>();
// How many inputs no call could be made for, to try them with the engine's own field.
let untriedInputs = 0;
const weights: Weights = Option.getOrThrowWith(
  readWeights(readFileSync(path.join(root, WEIGHT_FILE), "utf-8")),
  () =>
    new Error(
      `${WEIGHT_FILE} is not { "form": <kB>, "opened": { "<worker>": <kB> }, "pages": { "<worker>": <kB> } } in whole numbers`
    )
);

/** A function iii-effect registers for the worker rather than its contracts. */
const hook = (id: string): Registered => ({
  description: "registered by iii-effect",
  hidden: true,
  id,
  private: false,
  requestFormat: { type: "object" },
  responseFormat: { type: "object" },
});

/** Ids built from the worker's name in its source (`${options.name}::on-log`), served by hand. */
const builtIds = (folder: string, name: string): string[] =>
  tsFiles(folder).flatMap((file) =>
    [
      ...readFileSync(file, "utf-8").matchAll(
        /`\$\{[\w.]*name\}::(?<rest>[a-z0-9:-]+)`/gu
      ),
    ].map((match) => `${name}::${match.groups?.rest ?? ""}`)
  );

const missingFiles = (dir: string): string[] => {
  const missing = REQUIRED.filter((file) => !existsSync(path.join(dir, file)));
  const tests = path.join(dir, "tests");
  if (
    !existsSync(tests) ||
    !readdirSync(tests).some((file) => file.endsWith(".test.ts"))
  ) {
    missing.push("tests/*.test.ts");
  }
  return missing.map((file) =>
    file.startsWith("src/")
      ? `${file} is missing. Fix: this repository keeps contracts in src/contracts.ts and the worker in src/index.ts; copy workers/greeter's`
      : `${file} is missing. Fix: copy workers/greeter's and adapt it`
  );
};

/** The raise rule, but for a worker on raise-pending.ts's list, which must still break it. */
const raisePending = (name: string, problems: readonly string[]) => {
  if (!RAISE_PENDING.has(name)) {
    return problems;
  }
  return problems.length > 0
    ? []
    : [
        `${name} raises its events with raise() now. Fix: take it off scripts/raise-pending.ts`,
      ];
};

/** What each worker's source imports when it runs, parsed once per worker. */
const parsed = new Map<string, ReadonlySet<string>>();
const importsOf = (folder: string): ReadonlySet<string> => {
  const known = parsed.get(folder);
  if (known !== undefined) {
    return known;
  }
  const imports = runtimeImports(path.join(root, "workers", folder, "src"));
  parsed.set(folder, imports);
  return imports;
};

/**
 * The workers of the repository that sit behind `name` as backends: they depend on it and their
 * source imports its backend contracts (`<name>/backend`). A worker that only calls the layer
 * imports `<name>/contracts`.
 */
const backendsOf = (name: string): string[] => {
  const dependents = readdirSync(path.join(root, "workers"), {
    withFileTypes: true,
  }).flatMap((entry) => {
    const file = path.join(root, "workers", entry.name, "package.json");
    if (!entry.isDirectory() || !existsSync(file)) {
      return [];
    }
    const pkg = readJson(file);
    return isRecord(pkg.dependencies) && name in pkg.dependencies
      ? [{ folder: entry.name, name: text(pkg.name) }]
      : [];
  });
  return dependents.flatMap((dependent) =>
    servesLayer(importsOf(dependent.folder), name) ? [dependent.name] : []
  );
};

/**
 * The layers a worker sits behind: workspace dependencies tagged `layer` whose backend contracts
 * its source imports, with what each layer's backendContracts names for it.
 */
const layersBehind = async (
  folder: string,
  name: string,
  deps: readonly string[]
) => {
  const layers = deps.filter((layer) => {
    const manifest = path.join(root, "workers", layer, "iii.worker.yaml");
    return existsSync(manifest) && isLayer(readFileSync(manifest, "utf-8"));
  });
  const imports = layers.length === 0 ? new Set<string>() : importsOf(folder);
  const served = layers.filter((layer) => servesLayer(imports, layer));
  return await Promise.all(
    served.map(async (layer) => ({
      contracts: await backendContractsOf(
        path.join(root, "workers", layer),
        backendName(name, layer)
      ),
      layer,
    }))
  );
};

/** The layers that land before their first backend, listed by name (layers-without-backend.json). */
const LISTED = layersWithoutBackend(root);

/** Whether `relative` (to the worker's folder) is its own testing entry: src/testing.ts or src/testing/. */
const inTestingEntry = (relative: string) =>
  /^src[/\\]testing(?:\.ts)?(?:$|[/\\])/u.test(relative);

/**
 * A package's `testing` entry is a stand-in for tests (AGENTS.md): a worker's own code never
 * imports one, its types included, and imports no module it names only while it runs, which this
 * cannot read. Its own testing entry (src/testing.ts and src/testing/) is the exception, as the
 * stand-in other workers' tests import, and it never reaches production: no other file of src/
 * imports it (relatively, here; by its package name, as any `<package>/testing`), so the bundle
 * `pnpm pack-worker` builds from src/index.ts never holds it, and another worker's src/ never
 * imports `<package>/testing` either. Even there `person-approval/testing` fails: its `asBuilt`
 * takes `refuses` off a contract, which serves a route that is not turned on.
 */
const standInImports = (dir: string): string[] =>
  tsFiles(path.join(dir, "src")).flatMap((file) => {
    const relative = path.relative(dir, file);
    const entry = inTestingEntry(relative);
    return importsIn(readFileSync(file, "utf-8"), file).flatMap((i) => {
      const at = `${relative}:${i.line}`;
      // A module named while the worker runs could be a stand-in: it is not taken unread.
      if (i.dynamic) {
        return entry
          ? []
          : [
              `${at} imports a module it names only while it runs, which could be a stand-in for tests. Fix: import it by a literal name`,
            ];
      }
      if (/^person-approval\/testing(?:\/|$)/u.test(i.specifier)) {
        return [
          `${at} imports ${i.specifier}${i.typeOnly ? "'s types" : ""}, whose asBuilt serves a route that is not turned on. Fix: import it only from tests/`,
        ];
      }
      if (entry) {
        return [];
      }
      if (
        i.specifier.startsWith(".") &&
        inTestingEntry(
          path.relative(dir, path.resolve(path.dirname(file), i.specifier))
        )
      ) {
        return [
          `${at} imports ${i.specifier}, the worker's own testing entry, which would put its stand-ins in the bundle. Fix: import it only from tests/`,
        ];
      }
      // Its types too: a stand-in's shapes are the tests', not the worker's.
      return !i.specifier.startsWith(".") &&
        /\/testing(?:\/|$)/u.test(i.specifier)
        ? [
            `${at} imports ${i.specifier}${i.typeOnly ? "'s types" : ""}, a stand-in for tests. Fix: import it only from tests/`,
          ]
        : [];
    });
  });

/** The worker's test files, as path-templates.ts reads them. */
const testSources = (dir: string) =>
  existsSync(path.join(dir, "tests"))
    ? tsFiles(path.join(dir, "tests")).map((file) => ({
        path: path.relative(dir, file).split(path.sep).join("/"),
        text: readFileSync(file, "utf-8"),
      }))
    : [];

/** The source files of the worker in `dir`, its contracts left out. */
const workerSources = (dir: string) =>
  tsFiles(path.join(dir, "src"))
    .filter((file) => !file.endsWith(`${path.sep}contracts.ts`))
    .map((file) => ({ file, source: readFileSync(file, "utf-8") }));

/**
 * The function `id` names, with its worker's source, from the worker its prefix names: what a
 * backend's `approvedBy` points at. Undefined when no worker of this repository defines it.
 */
const functionNamed = async (
  id: string
): Promise<{ readonly fn: ActsFor; readonly source: string } | undefined> => {
  const dir = path.join(root, "workers", ownerOf(id));
  if (!existsSync(path.join(dir, "src/contracts.ts"))) {
    return undefined;
  }
  const contracts = await namedContracts(dir);
  const named = contracts.find(({ spec }) => spec.id === id);
  return named === undefined
    ? undefined
    : {
        fn: actsFor(named),
        source: workerSources(dir)
          .map(({ source }) => source)
          .join("\n"),
      };
};

/** The writes of the modules of contracts a worker imports, each module found as the worker finds it. */
const writesOf = async (dir: string, names: readonly string[]) => {
  const { resolve } = createRequire(path.join(dir, "package.json"));
  return new Map(
    await Promise.all(
      names.map(async (name) => {
        const exported: unknown = await import(
          pathToFileURL(resolve(name)).href
        );
        return [
          name,
          writesAmong(isRecord(exported) ? Object.entries(exported) : []),
        ] as const;
      })
    )
  );
};

const panelProblems = async (
  name: string,
  settingsPath: string,
  sources: readonly { text: string }[]
) => {
  const exists = existsSync(settingsPath);
  if (
    !exists &&
    !sources.some((file) => /\bdefineSettings\s*\(/u.test(file.text))
  ) {
    return [];
  }
  const declaration: unknown = exists ? await import(settingsPath) : undefined;
  const settings = isRecord(declaration) ? declaration.settings : undefined;
  if (!isRecord(settings) || !Schema.isSchema(settings.schema)) {
    return [
      "Export settings from src/settings.ts so the console form can be checked.",
    ];
  }
  // Typed here, since an empty list has no type of its own.
  const excused: Readonly<Record<string, readonly string[]>> = pendingSettings;
  const exceptions = excused[name] ?? [];
  return settingsProblems(settingsFormat(settings.schema, {}), exceptions);
};

const checkWorker = async (folder: string): Promise<string[]> => {
  const dir = path.join(root, "workers", folder);
  const missing = missingFiles(dir);
  if (missing.length > 0) {
    return missing;
  }
  const read = (file: string) => readFileSync(path.join(dir, file), "utf-8");
  const pkg = readJson(path.join(dir, "package.json"));
  const name = text(pkg.name);
  // The worker's name is its folder, so contracts and the hooks iii-effect builds share one prefix;
  // a model provider behind llm-router has the router's `provider::<id>` beside it.
  const prefixes = ownPrefixes(name);
  const layered = isLayer(read("iii.worker.yaml"));

  const named = await namedContracts(dir);
  const services = await servicesOf(dir);
  const specs = named.map(({ spec }) => spec);
  // What acts in a person's name keeps to person-approval: the contract's mark against the source.
  const acts = named.map(actsFor);
  const sources = tsFiles(path.join(dir, "src")).map((file) => ({
    path: path.relative(dir, file).split(path.sep).join("/"),
    text: readFileSync(file, "utf-8"),
  }));
  const source = sources
    .filter((file) => path.basename(file.path) !== "contracts.ts")
    .map((file) => file.text)
    .join("\n");
  const files = workerSources(dir);
  // What the on-behalf rules read beyond this worker: the hubs its backends name, whether agents
  // are offered a function, and the marks of the contracts it calls.
  const hubs = new Map(
    await Promise.all(
      [...new Set(acts.flatMap((fn) => fn.approvedBy ?? []))].map(
        async (id) => [id, await functionNamed(id)] as const
      )
    )
  );
  const deniedHere = deniedFirst(read("iii-permissions.yaml"));
  const context = {
    barred: (id: string) =>
      deniedHere(id) &&
      DEFAULT_DENY.some((glob) => matchesGlob(glob, id, undefined)),
    callees: await calleeMarks(files),
    exposed: offeredToAgents(read("iii-permissions.yaml")),
    hub: (id: string) => hubs.get(id),
  };
  const registered = specs.map((spec): Registered => {
    // The same registration iii-effect sends, so the formats are the ones the engine sees.
    const form = registration(spec);
    return {
      description: text(form.description),
      hidden: isInternal(spec) || isInternal(form.metadata),
      id: spec.id,
      appOnly:
        spec.visibility !== undefined && !spec.visibility.includes("model"),
      callers: spec.callers,
      private: spec.private,
      requestFormat: form.request_format,
      responseFormat: form.response_format,
    };
  });
  const engineField = engineFieldFindings(specs);
  untriedInputs += engineField.untried;
  const settingsPath = path.join(dir, "src/settings.ts");
  const reloadHook = existsSync(settingsPath)
    ? configChangeId(name)
    : undefined;
  // What a function answers, as the credential rule reads it.
  const answers = ownContracts(name, specs).map((spec) => ({
    id: spec.id,
    output: answerSchema(jsonFormat(spec.output)),
    returnsCredential: spec.returnsCredential,
  }));
  for (const answer of answers) {
    credentialLike.set(
      answer.id,
      credentialFields(answer.output).map(({ path: field }) => field)
    );
  }
  // A worker offering events with changes() serves `<event>::poll` and `<event>::poll::reset`
  // behind the event of each.
  const usesChanges = sources.some((file) =>
    /from ["']iii-effect-adapters\/changes["']/u.test(file.text)
  );
  const sweeps = workflowSweeps(name, sources);
  // Its own events, raised only through raise().
  const ownEvents = named
    .filter(
      ({ spec }) => spec.private && isEventId(spec.id) && isOwnId(name, spec.id)
    )
    .map(({ exported, spec }) => ({ exported, id: spec.id }));
  const sourceFiles = tsFiles(path.join(dir, "src")).map((file) => ({
    file: path.relative(dir, file),
    text: readFileSync(file, "utf-8"),
  }));
  const hooks = [
    ...(reloadHook === undefined
      ? []
      : [reloadHook, settingsContentId(name), settingsStatusId(name)]),
    // layer() serves what the worker needs to be connected, from package.json.
    connectionsId(name),
    ...(usesChanges
      ? generatedRegistrations(name, dir, named).filter((id) =>
          /::poll(?:::reset)?$/u.test(id)
        )
      : []),
    ...(specs.some((spec) => spec.view !== undefined)
      ? [viewReaderId(name)]
      : []),
    // consolePage serves a ui/ page through it.
    ...(existsSync(path.join(dir, "ui")) ? [uiContentId(name)] : []),
    ...sweeps,
    ...builtIds(path.join(dir, "src"), name),
  ].filter((id) => !registered.some((fn) => fn.id === id));
  const known = [...registered, ...[...new Set(hooks)].map(hook)];
  const naming = [
    ...(name === folder
      ? []
      : [
          `its package is named ${name}, its folder ${folder}. Fix: name the package after its folder`,
        ]),
    ...(LAYER_NOUNS.includes(name) && !layered
      ? [
          `${name} is a bare noun kept for a layer over many vendors. Fix: name a vendor's product <vendor>-<product> (google-${name}); a brand of its own (gmail, jira) stays; a layer other vendors' workers sit behind is tagged layer in iii.worker.yaml`,
        ]
      : []),
    ...(STOCK.includes(name)
      ? [
          `${name} is one of iii's own workers; an engine runs one worker per name. Fix: another plain word for what it does`,
        ]
      : []),
  ];
  const projects = projectsOf(
    text(isRecord(pkg.scripts) ? pkg.scripts.typecheck : undefined)
  ) ?? ["tsconfig.json"];
  const readme = read("README.md");
  const skill = read("skills/SKILL.md");
  const behind = await layersBehind(
    folder,
    name,
    isRecord(pkg.dependencies) ? Object.keys(pkg.dependencies) : []
  );
  return [
    ...naming,
    ...(await panelProblems(name, settingsPath, sources)),
    ...(layered
      ? layerProblems({
          backends: backendsOf(name),
          // Any backend's name will do: the contracts a layer names do not depend on who serves.
          contracts: await backendContractsOf(dir, "example"),
          exported: backendExport(dir),
          listed: LISTED.includes(name),
          name,
        })
      : []),
    ...behind.flatMap((found) =>
      backendProblems(
        name,
        found.layer,
        found.contracts,
        registered.map((fn) => fn.id)
      )
    ),
    ...manifestProblems(read("iii.worker.yaml"), pkg, engineRange(sdk)),
    ...connectionSourceProblems(services, pendingSources[folder] ?? []),
    ...withoutReadProblems(services, { contracts: specs, name }),
    ...connectionLogoProblems({
      name,
      connections: pkg.connections,
      networks: await networksOf(dir, name),
      services: [...services, ...(await byHandOf(dir))],
    }),
    ...serviceCheckProblems(services, pendingChecks[folder] ?? {}),
    ...serviceLimitProblems(services, pendingLimitsOf(folder)),
    ...connectionsProblems({
      contracts: specs,
      declared: pkg.connections,
      dependencies: isRecord(pkg.dependencies)
        ? Object.keys(pkg.dependencies)
        : [],
      name,
      sources,
    }),
    ...projects.flatMap((project) =>
      tsconfigProblems(project, chainOf(dir, project), {
        base: "tsconfig.base.json",
        effect: "tsconfig.effect.json",
      })
    ),
    ...unnamedProjects(nestedProjects(dir), projects),
    ...functionProblems(registered, prefixes),
    ...onBehalfProblems(acts, source, context),
    ...lineHeldProblems(specs, sources),
    ...engineField.problems,
    // A contract defined elsewhere and served would escape every on-behalf rule.
    ...definedOutside(
      tsFiles(path.join(dir, "src")).map((file) => ({
        file: path.relative(dir, file),
        source: readFileSync(file, "utf-8"),
      })),
      name,
      new Set(known.map((fn) => fn.id))
    ),
    ...baselineProblems(unmarkedWrites(acts), listedIn(baseline, folder)),
    ...keepsProblems(acts),
    ...tracePayloadProblems(sources),
    ...traceHeaderProblems(sources),
    ...loggedFailureProblems(sources),
    ...secretAnswerProblems(name, sources, read("src/index.ts")),
    ...secretDoorProblems(name, sources),
    ...requestPathProblems(name, sources, pending.get(name)),
    ...swallowedLoopProblems(`workers/${folder}`, sources, swallowedListed),
    ...pathTemplateProblems(
      sources,
      testSources(dir),
      isRecord(pkg.dependencies) && "connect" in pkg.dependencies
    ),
    ...jsonWriteProblems(name, acts, sources),
    ...toolStepProblems(name, sources, testSources(dir)),
    ...writeBeforeQuestionProblems(
      sources,
      named,
      await writesOf(dir, contractModules(sources))
    ),
    ...kitProblems(name, sources),
    ...keyGuardProblems(name, sources, KEY_GUARD_MODES),
    ...callerBoundProblems(sources, named),
    ...unboundProblems(name, named, UNBOUND),
    ...standInImports(dir),
    ...refusingMarkProblems(sources),
    ...permissionProblems(read("iii-permissions.yaml"), known, reloadHook),
    ...sweepProblems(sweeps, read("iii-permissions.yaml")),
    ...forgetsRemovedProblems(sources),
    ...credentialProblems({
      allowed,
      contracts: answers,
      deny: DEFAULT_DENY,
      entry: read("src/index.ts"),
      name,
      permissions: read("iii-permissions.yaml"),
    }),
    // Every call through the mcp-apps door is an agent's: it never offers a page-only function.
    ...doorOfferProblems(name, ownContracts(name, specs)),
    ...administersProblems({
      contracts: ownContracts(name, specs),
      deny: DEFAULT_DENY,
      permissions: read("iii-permissions.yaml"),
    }),
    ...skillProblems(skill, name, registered),
    ...readmeProblems(readme, name),
    ...eventProblems(readme, name, registered, usesChanges),
    ...raisePending(name, raiseProblems(ownEvents, sourceFiles)),
    ...unknownIds("README.md", readme, prefixes, known),
    ...unknownIds("skills/SKILL.md", skill, prefixes, known),
    ...(await uiProblems(dir)),
    ...(await pageWeightProblems(dir, weights)),
  ];
};

const asked = askedOf(process.argv.slice(2));
// A folder name, or its path (`workers/notes`, `workers/notes/`).
const named = asked.folders
  .filter((arg) => arg !== "--only")
  .map((arg) => arg.replace(/^(?:\.\/)?workers\//u, "").replace(/\/$/u, ""));
const only = asked.folders[0] === "--only" ? named : undefined;
if (only?.length === 0) {
  console.error("Usage: pnpm check:worker --only <worker>…");
  process.exit(2);
}
const given = only === undefined ? named : [];
// Folders git tracks, and new ones with a manifest: a folder left with only ignored files
// (node_modules) is no worker.
const tracked = execFileSync("git", ["ls-files", "workers"], {
  cwd: root,
  encoding: "utf-8",
})
  .split("\n")
  .map((file) => file.split("/")[1] ?? "");
const added = readdirSync(path.join(root, "workers"), { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() &&
      existsSync(path.join(root, "workers", entry.name, "package.json"))
  )
  .map((entry) => entry.name);
const folders =
  given.length > 0
    ? given
    : [...new Set([...tracked, ...added])].filter((folder) => folder !== "");
const unknown = (only ?? []).filter((worker) => !folders.includes(worker));
if (unknown.length > 0) {
  console.error(`No worker here is called ${unknown.join(", ")}.`);
  process.exit(2);
}
const results = await Promise.all(
  folders.map(async (folder) => {
    const found = await checkWorker(folder);
    return found.map((problem) => `workers/${folder}: ${problem}`);
  })
);
// The layers of the repository, by name, for the list of those without a backend.
const layers = added.filter((folder) => {
  const manifest = path.join(root, "workers", folder, "iii.worker.yaml");
  return existsSync(manifest) && isLayer(readFileSync(manifest, "utf-8"));
});
const hasPage = (worker: string) =>
  existsSync(path.join(root, "workers", worker, "ui/build.mjs"));

const left = leftMain(root, asked.main);
/** What is wrong with the lists that only shrink, against where this branch left main. */
const grownLists = (): string[] =>
  Result.match(left, {
    onFailure: (problem) => [problem],
    onSuccess: (commit) => [
      // All of it counts as before where main had no such list yet.
      ...grownAllowed(
        allowed,
        Option.getOrElse(allowedAt(root, commit), () => allowed)
      ),
      ...raisedWeights(
        weights,
        Option.getOrElse(weightsAt(root, commit), () => weights),
        hasPage
      ),
    ],
  });
// Across the repository, not one worker: lint directives a formatter may have pushed down, and
// baseline entries for workers that are gone, and names on the list of layers without a backend
// that are no layer.
const everyProblem = [
  ...results.flat(),
  ...(given.length > 0
    ? []
    : [
        ...lintDirectiveProblems(root),
        ...exitCleanUpProblems(root),
        ...malformedModes(KEY_GUARD_MODES),
        ...malformedUnbound(UNBOUND, folders),
        ...goneWorkers(baseline, folders),
        ...grownLists(),
        ...Object.keys(pendingSettings).flatMap((worker) =>
          folders.includes(worker) &&
          existsSync(path.join(root, "workers", worker, "src/settings.ts"))
            ? []
            : [
                `Remove ${worker} from scripts/settings-pending.json. It no longer declares settings.`,
              ]
        ),
        ...[...pending.keys()].flatMap((worker) =>
          folders.includes(worker)
            ? []
            : [
                `${PENDING_FILE} lists ${worker}, which is no worker here. Fix: take it off the list`,
              ]
        ),
        ...listProblems(LISTED, layers),
        ...packageProblems(root, swallowedListed),
        ...packageLogProblems(root),
        ...goneUnits(swallowedListed, [
          ...folders.map((folder) => `workers/${folder}`),
          ...readdirSync(path.join(root, "packages")).map(
            (name) => `packages/${name}`
          ),
        ]),
        ...(Option.isSome(allowedRead)
          ? []
          : [
              `${ALLOW_FILE} is not { "<function id>": { "<field>": "<why it is no credential>" } }. Fix: write it in that shape`,
            ]),
        ...staleAllowed(allowed, credentialLike),
        ...(await formWeightProblems(weights)),
        ...Object.keys({ ...weights.opened, ...weights.pages }).flatMap(
          (worker) =>
            hasPage(worker)
              ? []
              : [
                  `${WEIGHT_FILE} lists ${worker}, which has no page. Fix: take it off the list`,
                ]
        ),
      ]),
];
/** Whether a problem, its fix left out, names one of these workers by folder, name or function id. */
const names = (problem: string, workers: readonly string[]) => {
  const [what = ""] = problem.split("Fix:");
  const words = new Set(what.split(/[^\w-]+/u));
  return workers.some((worker) => words.has(worker));
};
const problems =
  only === undefined
    ? everyProblem
    : [
        // Where git cannot compare the lists, a copy's own entries went unread too.
        ...(Result.isFailure(left) ? [left.failure] : []),
        ...everyProblem.filter((problem) => names(problem, only)),
      ];
// On every run: the writes on main that reach another person or spend money and still say nothing
// of it, which run on a plain guard until their workers mark them.
console.log(
  `${sendsOrSpendsCount(baseline)} unmarked writes send to another person or spend money: ${ON_BEHALF_DIR}/<worker>.json, sendsOrSpends.`
);
if (untriedInputs > 0) {
  console.log(
    `${untriedInputs} inputs were not tried with the engine's own field, since no call could be made that they take (scripts/engine-field.ts).`
  );
}
for (const problem of problems) {
  console.error(problem);
}
if (problems.length > 0) {
  console.error(
    `\n${problems.length} problem${problems.length === 1 ? "" : "s"}. docs/iii-way.md says why each rule is there.`
  );
  process.exit(1);
}
const judged = only ?? folders;
console.log(
  judged.length === 1
    ? `${judged[0]} keeps the agreed shape.`
    : `${judged.length} workers keep the agreed shape.`
);
