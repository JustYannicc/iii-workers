// Where the unmarked writes and their exits are kept: one file per worker, scripts/on-behalf/<worker>.json,
// holding that worker's `sendsOrSpends` (each with why), `backlog` and `exits`, so two pull requests
// about different workers never touch the same file. Assembled here into the one baseline and one
// list of exits the ratchet (on-behalf-ratchet.ts) judges. A commit from before the folder kept them
// in scripts/on-behalf-baseline.json and scripts/on-behalf-exits.json; `--since` reads those there.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import { atCommit } from "./lint-since.ts";
import { EXIT_TO, ON_BEHALF_DIR, workerOf } from "./on-behalf-ratchet.ts";
import type { Baseline, Exit } from "./on-behalf-ratchet.ts";

/** Where a commit from before the folder kept them. */
export const LEGACY_BASELINE = "scripts/on-behalf-baseline.json";
export const LEGACY_EXITS = "scripts/on-behalf-exits.json";

const ExitLine = Schema.Struct({
  id: Schema.NonEmptyString,
  to: Schema.String.check(Schema.isPattern(EXIT_TO)),
  why: Schema.NonEmptyString,
});

const WorkerFile = Schema.fromJsonString(
  Schema.Struct({
    backlog: Schema.optional(Schema.Array(Schema.String)),
    exits: Schema.optional(Schema.Array(ExitLine)),
    sendsOrSpends: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  })
);

/** What one worker's file holds. */
export interface WorkerEntries {
  readonly sendsOrSpends: Readonly<Record<string, string>>;
  readonly backlog: readonly string[];
  readonly exits: readonly Exit[];
}

/** The baseline and the exits, assembled from every worker's file. */
export interface OnBehalf {
  readonly baseline: Baseline;
  readonly exits: readonly Exit[];
}

/** `worker`'s file in `text`. Throws on another shape, an id of another worker, or one listed twice. */
export const parseWorkerFile = (
  worker: string,
  text: string
): WorkerEntries => {
  const decoded = Schema.decodeUnknownSync(WorkerFile)(text);
  const entries: WorkerEntries = {
    backlog: decoded.backlog ?? [],
    exits: decoded.exits ?? [],
    sendsOrSpends: decoded.sendsOrSpends ?? {},
  };
  const ids = [
    ...Object.keys(entries.sendsOrSpends),
    ...entries.backlog,
    ...entries.exits.map(({ id }) => id),
  ];
  const elsewhere = ids.filter((id) => workerOf(id) !== worker);
  if (elsewhere.length > 0) {
    throw new Error(
      `${ON_BEHALF_DIR}/${worker}.json lists ${elsewhere.join(", ")}, which ${elsewhere.length === 1 ? "is" : "are"} not ${worker}'s. Fix: move each to ${ON_BEHALF_DIR}/<its worker>.json`
    );
  }
  const twice = Object.keys(entries.sendsOrSpends).filter((id) =>
    entries.backlog.includes(id)
  );
  if (twice.length > 0) {
    throw new Error(
      `${ON_BEHALF_DIR}/${worker}.json lists ${twice.join(", ")} under both sendsOrSpends and backlog. Fix: keep it under sendsOrSpends only`
    );
  }
  return entries;
};

/** The baseline and exits that the files `[worker, text]` hold together. */
export const assemble = (
  files: readonly (readonly [string, string])[]
): OnBehalf => {
  const sendsOrSpends: Record<string, Readonly<Record<string, string>>> = {};
  const backlog: Record<string, readonly string[]> = {};
  const exits: Exit[] = [];
  for (const [worker, text] of files) {
    const entries = parseWorkerFile(worker, text);
    if (Object.keys(entries.sendsOrSpends).length > 0) {
      sendsOrSpends[worker] = entries.sendsOrSpends;
    }
    if (entries.backlog.length > 0) {
      backlog[worker] = entries.backlog;
    }
    exits.push(...entries.exits);
  }
  return { baseline: { backlog, sendsOrSpends }, exits };
};

const workerNames = (names: readonly string[]) =>
  names
    .flatMap((name) =>
      name.endsWith(".json") ? [name.slice(0, -".json".length)] : []
    )
    .toSorted((a, b) => a.localeCompare(b));

/** The baseline and exits in the folder under `root`; none when there is no folder. */
export const readOnBehalf = (root: string): OnBehalf => {
  const dir = path.join(root, ON_BEHALF_DIR);
  const names = existsSync(dir) ? workerNames(readdirSync(dir)) : [];
  return assemble(
    names.map(
      (worker) =>
        [
          worker,
          readFileSync(path.join(dir, `${worker}.json`), "utf-8"),
        ] as const
    )
  );
};

const EMPTY: OnBehalf = {
  baseline: { backlog: {}, sendsOrSpends: {} },
  exits: [],
};

/**
 * The baseline and exits at `commit`: from its folder, or from the two files a commit from before
 * the folder had (`legacy` parses them). `present` is false when the commit has neither, as before
 * the baseline existed at all.
 */
export const readOnBehalfAt = (
  root: string,
  commit: string,
  legacy: {
    readonly baseline: (text: string) => Baseline;
    readonly exits: (text: string) => readonly Exit[];
  }
): OnBehalf & { readonly present: boolean } => {
  const listed = spawnSync(
    "git",
    ["ls-tree", "--name-only", `${commit}:${ON_BEHALF_DIR}`],
    { cwd: root, encoding: "utf-8" }
  );
  if (listed.status === 0) {
    const names = workerNames(listed.stdout.split("\n").filter(Boolean));
    return {
      ...assemble(
        names.map(
          (worker) =>
            [
              worker,
              atCommit(root, commit, `${ON_BEHALF_DIR}/${worker}.json`),
            ] as const
        )
      ),
      present: true,
    };
  }
  const baselineText = atCommit(root, commit, LEGACY_BASELINE);
  if (baselineText.trim() === "") {
    return { ...EMPTY, present: false };
  }
  return {
    baseline: legacy.baseline(baselineText),
    exits: legacy.exits(atCommit(root, commit, LEGACY_EXITS)),
    present: true,
  };
};

/**
 * One worker's file in its one order: sendsOrSpends, backlog, exits; ids sorted, exits in the order
 * they were added, one entry per line, so a change shows only the entries it touches. An empty
 * section is left out; a worker with nothing has no file (undefined).
 */
export const serialize = (entries: WorkerEntries): string | undefined => {
  const sections: string[] = [];
  const why = Object.entries(entries.sendsOrSpends).toSorted(([a], [b]) =>
    a.localeCompare(b)
  );
  if (why.length > 0) {
    sections.push(
      `  "sendsOrSpends": {\n${why.map(([id, reason]) => `    ${JSON.stringify(id)}: ${JSON.stringify(reason)}`).join(",\n")}\n  }`
    );
  }
  const backlog = entries.backlog.toSorted((a, b) => a.localeCompare(b));
  if (backlog.length > 0) {
    sections.push(
      `  "backlog": [\n${backlog.map((id) => `    ${JSON.stringify(id)}`).join(",\n")}\n  ]`
    );
  }
  if (entries.exits.length > 0) {
    sections.push(
      `  "exits": [\n${entries.exits.map(({ id, to, why: reason }) => `    ${JSON.stringify({ id, to, why: reason })}`).join(",\n")}\n  ]`
    );
  }
  return sections.length === 0 ? undefined : `{\n${sections.join(",\n")}\n}\n`;
};

/** Every worker's entries in `onBehalf`, by worker. */
export const byWorker = (onBehalf: OnBehalf): Map<string, WorkerEntries> => {
  const workers = new Set([
    ...Object.keys(onBehalf.baseline.sendsOrSpends),
    ...Object.keys(onBehalf.baseline.backlog),
    ...onBehalf.exits.map(({ id }) => workerOf(id)),
  ]);
  return new Map(
    [...workers]
      .toSorted((a, b) => a.localeCompare(b))
      .map((worker) => [
        worker,
        {
          backlog: onBehalf.baseline.backlog[worker] ?? [],
          exits: onBehalf.exits.filter(({ id }) => workerOf(id) === worker),
          sendsOrSpends: onBehalf.baseline.sendsOrSpends[worker] ?? {},
        },
      ])
  );
};

/**
 * Write `onBehalf` into the folder under `root`: a file per worker with anything, rewritten only
 * where it changed, and the file of a worker left with nothing removed.
 */
export const writeOnBehalf = (root: string, onBehalf: OnBehalf) => {
  const dir = path.join(root, ON_BEHALF_DIR);
  mkdirSync(dir, { recursive: true });
  const wanted = new Map(
    [...byWorker(onBehalf)].flatMap(([worker, entries]) => {
      const text = serialize(entries);
      return text === undefined ? [] : [[worker, text] as const];
    })
  );
  for (const worker of workerNames(readdirSync(dir))) {
    if (!wanted.has(worker)) {
      rmSync(path.join(dir, `${worker}.json`));
    }
  }
  for (const [worker, text] of wanted) {
    const file = path.join(dir, `${worker}.json`);
    if (!existsSync(file) || readFileSync(file, "utf-8") !== text) {
      writeFileSync(file, text);
    }
  }
};
