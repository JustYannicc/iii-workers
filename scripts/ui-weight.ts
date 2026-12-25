// How much a worker may send iii's console, in kB (1000 bytes) as built and minified. The console
// downloads every worker's page when it opens, whichever page a person is going to, and a settings
// form from each worker that has settings, so each kB is paid on every visit.
// scripts/ui-weight.json holds a limit for each page and one for the shared settings form. A page
// that is not listed gets NEW_PAGE. `pnpm check:worker` builds each page and holds it to its
// limit, and holds the limits to going down only: none rises above what the merge base had, and
// one that is far above its page is lowered.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";

import { Option, Schema } from "effect";

import { settingsAsset } from "./settings-asset.ts";

export const WEIGHT_FILE = "scripts/ui-weight.json";

/** The limit of a page that has none of its own: what the templates need, and a little room. */
export const NEW_PAGE = 450;

/** Below this share of its limit a page has got lighter, and the limit follows it down. */
const TIGHT = 0.8;
const WeightsFile = Schema.Struct({
  form: Schema.Int,
  pages: Schema.Record(Schema.String, Schema.Int),
});
export type Weights = typeof WeightsFile.Type;

export const readWeights = Schema.decodeUnknownOption(
  Schema.fromJsonString(WeightsFile)
);

const kB = (bytes: number) => Math.ceil(bytes / 1000);
/** A tenth of room over the page as it is, rounded up to 10 kB. */
const lowered = (size: number) => Math.ceil((size * 11) / 100) * 10;

/** What is wrong with something of `size` kB under `limit`: too heavy, or a limit left behind. */
export const weightProblems = (
  what: string,
  size: number,
  limit: number,
  listed: boolean
): string[] => {
  if (size > limit) {
    return [
      `${what} is ${size} kB, over its limit of ${limit} kB, and the console downloads it on every visit. Fix: take out what it does not need, or build what one view needs as a file of its own and load it there (consolePage's modules, host.importModule); ${WEIGHT_FILE} only goes down`,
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

/** Limits that rose since `before`, or that let a page be heavier than a new one may be. */
export const raisedWeights = (now: Weights, before: Weights): string[] => [
  ...rose("the settings form", now.form, before.form),
  ...Object.entries(now.pages).flatMap(([worker, limit]) =>
    rose(worker, limit, before.pages[worker] ?? NEW_PAGE)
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

/** Runs a page's build and hands back what it said when it fails. */
const buildPage = async (ui: string): Promise<string | undefined> => {
  const build = spawn(process.execPath, ["build.mjs"], {
    cwd: ui,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const [said] = await Promise.all([text(build.stderr), once(build, "close")]);
  return build.exitCode === 0 ? undefined : said.trim();
};

/** The files src/index.ts gives consolePage as `modules`, which the console loads on demand. */
export const modulesIn = (source: string): ReadonlySet<string> => {
  const list =
    /\bconsolePage\([^;]*?\bmodules:\s*\[(?<files>[^\]]*)\]/u.exec(source)
      ?.groups?.files ?? "";
  return new Set(
    [...list.matchAll(/["'](?<file>[^"']+)["']/gu)].map(
      (match) => match.groups?.file ?? ""
    )
  );
};

/** The files it offers in place of page.js to a console of another kind: each console gets one. */
export const scriptsIn = (source: string): readonly string[] => [
  "page.js",
  ...[
    ...source.matchAll(/\bconsolePage\([^;]*?\bscript:\s*"(?<file>[^"]+)"/gu),
  ].map((match) => match.groups?.file ?? ""),
];

/** Builds a worker's page, as `pnpm pack-worker` does, and weighs what the console downloads. */
export const pageWeightProblems = async (
  dir: string,
  weights: Weights
): Promise<string[]> => {
  const ui = path.join(dir, "ui");
  if (!existsSync(path.join(ui, "build.mjs"))) {
    return [];
  }
  const failed = await buildPage(ui);
  if (failed !== undefined) {
    return [`its page does not build (node ui/build.mjs):\n${failed}`];
  }
  const source = readFileSync(path.join(dir, "src/index.ts"), "utf-8");
  const later = modulesIn(source);
  const scripts = scriptsIn(source);
  const dist = path.join(ui, "dist");
  const sizeOf = (files: readonly string[]) =>
    files.reduce((sum, file) => sum + statSync(path.join(dist, file)).size, 0);
  const shared = readdirSync(dist).filter(
    (file) => !later.has(file) && !scripts.includes(file)
  );
  // The heaviest a console gets: what they share, and one of the scripts.
  const bytes =
    sizeOf(shared) + Math.max(...scripts.map((file) => sizeOf([file])));
  const worker = path.basename(dir);
  return weightProblems(
    "its page",
    kB(bytes),
    weights.pages[worker] ?? NEW_PAGE,
    weights.pages[worker] !== undefined
  );
};

/** The shared settings form, weighed without the one logo each worker adds to its copy. */
export const formWeightProblems = async (weights: Weights) =>
  weightProblems(
    "the shared settings form",
    kB(Buffer.byteLength(await settingsAsset())),
    weights.form,
    true
  );
