// How much a worker may send iii's console, in kB (1000 bytes) as built and minified. The console
// loads every worker's page when it opens, whichever page a person is going to, so each kB counts for
// every visit. One that does not know the asset kind `form` loads each worker's settings form then too.
// scripts/ui-weight.json holds a limit for each page and one for the shared settings form. A page
// that is not listed gets NEW_PAGE, or NEW_SPLIT_PAGE once it is split. One that loads files of its own once it is open (consolePage's
// modules) has a second limit, under `opened`, for all of it together. `pnpm check:worker` builds
// each page and holds it to its limits, and holds the limits to going down only: none rises above
// what the merge base had or leaves the list while its page is there, and one that is far above its
// page is lowered.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";

import type { Node } from "@babel/types";
import { Option, Schema } from "effect";

import { settingsAsset } from "./settings-asset.ts";
import {
  bare,
  callOf,
  callsIn,
  importsOf,
  isFunction,
  nameOf,
  nodesWithin,
  pathOf,
  stringOf,
  treeOf,
} from "./source-tree.ts";

export const WEIGHT_FILE = "scripts/ui-weight.json";

/** The limit of a page that has none of its own: what the templates need, and a little room. */
export const NEW_PAGE = 450;

/** The same for every visit, once the page itself is a file of its own (consolePage's modules). */
const NEW_SPLIT_PAGE = 100;

/** Below this share of its limit a page has got lighter, and the limit follows it down. */
const TIGHT = 0.8;
const WeightsFile = Schema.Struct({
  form: Schema.Int,
  opened: Schema.optionalKey(Schema.Record(Schema.String, Schema.Int)),
  pages: Schema.Record(Schema.String, Schema.Int),
});
export type Weights = typeof WeightsFile.Type;

export const readWeights = Schema.decodeUnknownOption(
  Schema.fromJsonString(WeightsFile)
);

const kB = (bytes: number) => Math.ceil(bytes / 1000);
/** A tenth of room over the page as it is, rounded up to 10 kB. */
const lowered = (size: number) => Math.ceil((size * 11) / 100) * 10;

/** The limit of a page and all it loads once open: before it has one, that of the page as a whole. */
const openedLimit = ({ opened, pages }: Weights, worker: string) =>
  opened?.[worker] ?? pages[worker] ?? NEW_PAGE;

const EVERY_VISIT =
  "and the console loads it on every visit. Fix: take out what it does not need, or build what one view needs as a file of its own and load it there (consolePage's modules, written out in src/index.ts, and host.importModule)";
const ONCE_OPEN = `and whoever opens the page waits for it. Fix: take out what it does not need; a page that was just split keeps, under "opened", the limit it had before`;

/** What is wrong with something of `size` kB under `limit`: too heavy, or a limit left behind. */
export const weightProblems = (
  what: string,
  size: number,
  limit: number,
  listed: boolean,
  tooHeavy = EVERY_VISIT
): string[] => {
  if (size > limit) {
    return [
      `${what} is ${size} kB, over its limit of ${limit} kB, ${tooHeavy}; ${WEIGHT_FILE} only goes down`,
    ];
  }
  return listed && size < limit * TIGHT && lowered(size) < limit
    ? [
        `${what} is ${size} kB, well under its limit of ${limit} kB. Fix: lower it to ${lowered(size)} in ${WEIGHT_FILE}, so the page stays as light as it is`,
      ]
    : [];
};

const rose = (what: string, limit: number, was: number) =>
  limit > was
    ? [
        `${WEIGHT_FILE} raises ${what} from ${was} to ${limit} kB: limits only go down. Fix: make it lighter, or load what one view needs when that view opens`,
      ]
    : [];

/**
 * Limits that rose since `before`, that let a page be heavier than a new one may be, or that left
 * the list while their page is still there, which would give it the limit of a new one.
 */
export const raisedWeights = (
  now: Weights,
  before: Weights,
  hasPage: (worker: string) => boolean
): string[] => [
  ...rose("the settings form", now.form, before.form),
  ...Object.entries(now.pages).flatMap(([worker, limit]) =>
    rose(worker, limit, before.pages[worker] ?? NEW_PAGE)
  ),
  ...Object.keys({ ...before.opened, ...now.opened }).flatMap((worker) =>
    hasPage(worker)
      ? rose(
          `${worker} once open`,
          openedLimit(now, worker),
          openedLimit(before, worker)
        )
      : []
  ),
  ...Object.entries(before.pages).flatMap(([worker, limit]) =>
    now.pages[worker] === undefined && hasPage(worker)
      ? [
          `${WEIGHT_FILE} no longer lists ${worker}, which still has a page. Fix: put it back with ${limit} or less`,
        ]
      : []
  ),
];

/** The limits as they were at a commit; none where the file did not exist yet. */
export const weightsAt = (
  root: string,
  commit: string
): Option.Option<Weights> => {
  try {
    return readWeights(
      execFileSync("git", ["show", `${commit}:${WEIGHT_FILE}`], {
        cwd: root,
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
      })
    );
  } catch {
    return Option.none();
  }
};

/** A build takes seconds; one that hangs would hold a heavy slot, or a CI job, until its end. */
const BUILD_LIMIT_MS = 180_000;

/** Runs a page's build and hands back what it said when it fails. */
const buildPage = async (ui: string): Promise<string | undefined> => {
  const build = spawn(process.execPath, ["build.mjs"], {
    cwd: ui,
    stdio: ["ignore", "ignore", "pipe"],
    timeout: BUILD_LIMIT_MS,
  });
  const [said] = await Promise.all([text(build.stderr), once(build, "close")]);
  if (build.signalCode !== null) {
    const ended = build.killed
      ? `stopped after ${BUILD_LIMIT_MS / 1000} seconds`
      : `ended by ${build.signalCode}, as when the machine runs out of memory`;
    return `${said}\n${ended}`.trim();
  }
  return build.exitCode === 0 ? undefined : said.trim();
};

// Never left out: what every console loads, and a settings form of the worker's own, which a console
// that does not know the kind `form` still loads on every visit.
const ALWAYS = new Set(["page.js", "settings.js", "styles.css"]);

/** What an expression may be: either arm of a condition, either side of `&&`, `||` or `??`. */
const armsOf = (node: Node): readonly Node[] => {
  const plain = bare(node);
  if (plain.type === "ConditionalExpression") {
    return [...armsOf(plain.consequent), ...armsOf(plain.alternate)];
  }
  return plain.type === "LogicalExpression"
    ? [...armsOf(plain.left), ...armsOf(plain.right)]
    : [plain];
};

/**
 * Every value `key` may have in an object written out in the source, through conditions and
 * spreads; undefined where it may be missing, or where what is there cannot be read.
 */
const valuesOf = (
  node: Node | undefined,
  key: string
): readonly (Node | undefined)[] =>
  (node === undefined ? [] : armsOf(node)).flatMap((object) => {
    let values: readonly (Node | undefined)[] = [undefined];
    for (const property of object.type === "ObjectExpression"
      ? object.properties
      : []) {
      if (property.type === "SpreadElement") {
        const before = values;
        values = valuesOf(property.argument, key).flatMap((value) =>
          value === undefined ? before : [value]
        );
      } else if (
        property.type === "ObjectProperty" &&
        !property.computed &&
        (nameOf(property.key) ?? stringOf(property.key)) === key
      ) {
        values = armsOf(property.value);
      }
    }
    return values;
  });

/** The second argument of each consolePage call in src/index.ts: its options, if it has any. */
const optionsIn = (source: string): readonly (Node | undefined)[] =>
  callsIn(source, "src/index.ts")
    .filter((call) => call.callee === "consolePage")
    .map((call) => call.args[1]);

/**
 * The files src/index.ts gives consolePage as `modules`, which the console loads on demand, read
 * from its syntax tree. A name not written out in the call is not read, so its file counts.
 */
export const modulesIn = (source: string): ReadonlySet<string> =>
  new Set(
    optionsIn(source)
      .flatMap((options) => valuesOf(options, "modules"))
      .flatMap((list) =>
        list?.type === "ArrayExpression" ? list.elements : []
      )
      .flatMap((file) => (file === null ? [] : armsOf(file)))
      .flatMap((file) => {
        const name = stringOf(file);
        return name === undefined || ALWAYS.has(name) ? [] : [name];
      })
  );

/**
 * The files a console may be offered as the page's script, each console one of them: page.js, or
 * what the call names as `script` in its place. A name not written out in the call is not read, so
 * its file counts on top, unless `modules` names it.
 */
export const scriptsIn = (source: string): readonly string[] => {
  const named = optionsIn(source).flatMap((options) =>
    options === undefined ? [undefined] : valuesOf(options, "script")
  );
  const scripts = named.map((value) => {
    const name = stringOf(value);
    return name === undefined || ALWAYS.has(name) ? "page.js" : name;
  });
  return scripts.length === 0 ? ["page.js"] : [...new Set(scripts)];
};

/** The name a node binds `importModule` to: `{ importModule: load } = host`, `load = host.importModule`. */
const loaderIn = (node: Node): string | undefined => {
  if (node.type === "ObjectProperty") {
    const key = nameOf(node.key) ?? stringOf(node.key);
    return key === "importModule" ? nameOf(node.value) : undefined;
  }
  return node.type === "VariableDeclarator" &&
    pathOf(node.init)?.at(-1) === "importModule"
    ? nameOf(node.id)
    : undefined;
};

/**
 * Which of `later` a built script loads as soon as it runs, so that they count for every visit after
 * all: one it imports, and one `importModule`, under whatever name it is bound to there, is called
 * with at the script's top level or straight in a function there, be it `setup` or a helper, called
 * at start or not. A name not written out in such a call may be any of them. A call in a function
 * inside those is taken to wait for the person (a click, an effect, `pageFromModule`'s own), so one
 * that `setup` runs at once is missed.
 */
export const startUpFiles = (
  script: string,
  later: ReadonlySet<string>
): ReadonlySet<string> => {
  const names = (at: string | undefined) =>
    [...later].filter((file) => at === undefined || at.endsWith(`/${file}`));
  const shallow = { intoFunctions: false };
  const top = nodesWithin(treeOf(script, "page.js").program, shallow);
  const calls = [
    top,
    ...top.filter(isFunction).map((setup) => nodesWithin(setup, shallow)),
  ].flatMap((nodes) => {
    const loaders = new Set(["importModule", ...nodes.map(loaderIn)]);
    return nodes
      .flatMap((node) => callOf(node) ?? [])
      .filter(({ callee }) => loaders.has(callee));
  });
  return new Set([
    ...importsOf(script, "page.js").flatMap((one) =>
      one.dynamic ? [] : names(one.specifier)
    ),
    ...calls.flatMap(({ args }) => names(stringOf(args[0]))),
  ]);
};

/** Builds a worker's page, as `pnpm pack-worker` does, and weighs what the console downloads. */
export const pageWeightProblems = async (
  dir: string,
  weights: Weights
): Promise<string[]> => {
  const ui = path.join(dir, "ui");
  if (!existsSync(path.join(ui, "build.mjs"))) {
    return [];
  }
  const started = Date.now();
  const failed = await buildPage(ui);
  if (failed !== undefined) {
    return [`its page does not build (node ui/build.mjs):\n${failed}`];
  }
  const source = readFileSync(path.join(dir, "src/index.ts"), "utf-8");
  const later = modulesIn(source);
  const scripts = scriptsIn(source);
  const dist = path.join(ui, "dist");
  const files = new Map(
    (existsSync(dist)
      ? readdirSync(dist, { recursive: true, withFileTypes: true })
      : []
    ).flatMap((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      // Of what a link points to, which is what the worker serves.
      const stat = statSync(file);
      // What an earlier build left behind is not this page's; a second for coarse file times.
      return stat.isFile() && stat.mtimeMs > started - 1000
        ? [[path.relative(dist, file), stat.size] as const]
        : [];
    })
  );
  const missing = [...scripts, ...later].filter((file) => !files.has(file));
  if (missing.length > 0) {
    return [
      `its build (node ui/build.mjs) wrote no ui/dist/${missing.join(" or ui/dist/")}, so the page has no size to hold to a limit. Fix: let the build write it, write the name out in src/index.ts if consolePage offers another script, or run the check again if the clock was just set back`,
    ];
  }
  const atOnce = new Set(
    later.size === 0
      ? []
      : [...files.keys()]
          .filter((file) => file.endsWith(".js") && !later.has(file))
          .flatMap((file) => [
            ...startUpFiles(
              readFileSync(path.join(dist, file), "utf-8"),
              later
            ),
          ])
  );
  // The heaviest a console gets: what they share, and one of the scripts.
  const weigh = (without: (file: string) => boolean) =>
    kB(
      [...files]
        .filter(([file]) => !scripts.includes(file) && !without(file))
        .reduce((sum, [, size]) => sum + size, 0) +
        Math.max(...scripts.map((file) => files.get(file) ?? 0))
    );
  const worker = path.basename(dir);
  return [
    ...weightProblems(
      "its page",
      weigh((file) => later.has(file) && !atOnce.has(file)),
      weights.pages[worker] ?? (later.size === 0 ? NEW_PAGE : NEW_SPLIT_PAGE),
      weights.pages[worker] !== undefined
    ),
    ...(later.size === 0
      ? []
      : weightProblems(
          "its page with all it loads once open",
          weigh(() => false),
          openedLimit(weights, worker),
          weights.opened?.[worker] !== undefined,
          ONCE_OPEN
        )),
  ];
};

/** The shared settings form, weighed without the one logo each worker adds to its copy. */
export const formWeightProblems = async (weights: Weights) =>
  weightProblems(
    "the shared settings form",
    kB(Buffer.byteLength(await settingsAsset())),
    weights.form,
    true
  );
