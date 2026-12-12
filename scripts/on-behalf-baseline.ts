// The writes that said nothing of whom they act for when every write had to say it:
// scripts/on-behalf-baseline.json. `sendsOrSpends` holds those that reach another person or spend
// money, each with why, per worker; `backlog` holds the rest. `pnpm check:worker` fails a write that
// is in neither its contract's `onBehalf` nor this file, and an entry that is marked now or gone,
// so the file only shrinks. Rerunnable.
//   node scripts/on-behalf-baseline.ts          removes what is marked or gone; adds nothing
//   node scripts/on-behalf-baseline.ts --all    writes every unmarked write in workers/, keeping
//                                               the reasons of sendsOrSpends and putting what is
//                                               new in backlog (how the file was made; never to
//                                               admit a new one)
//   node scripts/on-behalf-baseline.ts --check  lists what the first would remove, exits 1 if any
//   node scripts/on-behalf-baseline.ts --since <ref>
//                                               against the merge base with <ref>: fails when an
//                                               entry appeared, a write left either list without
//                                               saying it sends, spends or acts and without a line
//                                               in scripts/on-behalf-exits.json, or a line of that
//                                               file went; prints every write that left and how
//                                               (pull-request CI)
// The file is written in one order (sendsOrSpends, then backlog; workers and ids sorted), one
// entry per line, so a change shows only the entries it touches.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import { atCommit, mergeBase } from "./lint-since.ts";
import {
  BASELINE_FILE,
  EXIT_TO,
  EXITS_FILE,
  exitsSince,
  grownSince,
  removedExits,
  sendsOrSpendsCount,
} from "./on-behalf-ratchet.ts";
import type { Baseline, Exit, Mark } from "./on-behalf-ratchet.ts";
import { unmarkedWrites } from "./on-behalf.ts";
import { actsFor, namedContracts } from "./worker-contracts.ts";

const root = path.resolve(import.meta.dirname, "..");
const file = path.join(root, BASELINE_FILE);

const BaselineFile = Schema.fromJsonString(
  Schema.Struct({
    backlog: Schema.Record(Schema.String, Schema.Array(Schema.String)),
    sendsOrSpends: Schema.Record(
      Schema.String,
      Schema.Record(Schema.String, Schema.String)
    ),
  })
);

const EMPTY: Baseline = { backlog: {}, sendsOrSpends: {} };

/** The baseline in `text`; empty text is none. Throws on one of another shape. */
export const parseBaseline = (text: string): Baseline => {
  if (text.trim() === "") {
    return EMPTY;
  }
  const baseline = Schema.decodeUnknownSync(BaselineFile)(text);
  const twice = Object.entries(baseline.sendsOrSpends).flatMap(
    ([worker, why]) =>
      Object.keys(why).filter(
        (id) => baseline.backlog[worker]?.includes(id) === true
      )
  );
  if (twice.length > 0) {
    throw new Error(
      `${BASELINE_FILE} lists ${twice.join(", ")} under both sendsOrSpends and backlog. Fix: keep it under sendsOrSpends only`
    );
  }
  return baseline;
};

/** The baseline as checked in; empty when there is none. */
export const readBaseline = (): Baseline =>
  parseBaseline(existsSync(file) ? readFileSync(file, "utf-8") : "");

const ExitsFile = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      to: Schema.String.check(Schema.isPattern(EXIT_TO)),
      why: Schema.NonEmptyString,
    })
  )
);

/** The exits file's lines in `text`; empty text is none. Throws on one of another shape. */
export const parseExits = (text: string): readonly Exit[] =>
  text.trim() === "" ? [] : Schema.decodeUnknownSync(ExitsFile)(text);

const exitsFile = path.join(root, EXITS_FILE);

/**
 * Against the merge base with `ref`: fail when an entry appeared, when a write left either list
 * without saying it sends, spends or acts and without a line in the exits file, or when a line of
 * the exits file went; print every write that left and how. A base without the baseline (the
 * change that adds it) has nothing to compare and passes.
 */
const since = async (ref: string) => {
  const base = mergeBase(root, ref);
  const before = atCommit(root, base, BASELINE_FILE);
  if (before.trim() === "") {
    console.log(
      `${base.slice(0, 8)} has no ${BASELINE_FILE}, so there is nothing to compare.`
    );
    return;
  }
  const then = parseBaseline(before);
  const now = readBaseline();
  const exits = {
    base: parseExits(atCommit(root, base, EXITS_FILE)),
    head: parseExits(
      existsSync(exitsFile) ? readFileSync(exitsFile, "utf-8") : ""
    ),
  };
  const { marks } = await scan();
  const { left, problems: undeclared } = exitsSince(then, now, marks, exits);
  if (left.length > 0) {
    console.log(
      `Left ${BASELINE_FILE} since ${base.slice(0, 8)}:\n${left.join("\n")}`
    );
  }
  const problems = [
    ...grownSince(then, now),
    ...undeclared,
    ...removedExits(exits.base, exits.head),
  ];
  for (const problem of problems) {
    console.error(problem);
  }
  if (problems.length > 0) {
    console.error(
      `\n${problems.length} problem${problems.length === 1 ? "" : "s"} with ${BASELINE_FILE} since ${base.slice(0, 8)}.`
    );
    process.exit(1);
  }
  console.log(
    `Nothing added to ${BASELINE_FILE} since ${base.slice(0, 8)}, and every write that left said how.`
  );
};

const nonEmpty = <T extends object>(
  entries: readonly (readonly [string, T])[],
  size: (value: T) => number
): Record<string, T> =>
  Object.fromEntries(entries.filter(([, value]) => size(value) > 0));

/** The baseline with every entry not in `unmarked` dropped, and workers left with none. */
export const pruned = (
  baseline: Baseline,
  unmarked: Readonly<Record<string, readonly string[]>>
): Baseline => {
  const still = (worker: string, id: string) =>
    unmarked[worker]?.includes(id) === true;
  return {
    backlog: nonEmpty(
      Object.entries(baseline.backlog).map(
        ([worker, ids]) =>
          [worker, ids.filter((id) => still(worker, id))] as const
      ),
      (ids) => ids.length
    ),
    sendsOrSpends: nonEmpty(
      Object.entries(baseline.sendsOrSpends).map(
        ([worker, why]) =>
          [
            worker,
            Object.fromEntries(
              Object.entries(why).filter(([id]) => still(worker, id))
            ),
          ] as const
      ),
      (why) => Object.keys(why).length
    ),
  };
};

/** Every unmarked write: what `baseline` says sends or spends keeps its reason, the rest is backlog. */
export const regenerated = (
  baseline: Baseline,
  unmarked: Readonly<Record<string, readonly string[]>>
): Baseline => {
  const kept = pruned(baseline, unmarked);
  return {
    backlog: nonEmpty(
      Object.entries(unmarked).map(
        ([worker, ids]) =>
          [
            worker,
            ids.filter((id) => kept.sendsOrSpends[worker]?.[id] === undefined),
          ] as const
      ),
      (ids) => ids.length
    ),
    sendsOrSpends: kept.sendsOrSpends,
  };
};

/** Every worker's unmarked writes, by folder (workers with none left out), and every mark. */
const scan = async () => {
  const folders = readdirSync(path.join(root, "workers"), {
    withFileTypes: true,
  })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(path.join(root, "workers", entry.name, "src/contracts.ts"))
    )
    .map((entry) => entry.name)
    .toSorted();
  const entries = await Promise.all(
    folders.map(async (folder) => {
      const named = await namedContracts(path.join(root, "workers", folder));
      return [folder, named.map(actsFor)] as const;
    })
  );
  const marks = new Map<string, Mark>(
    entries.flatMap(([, acts]) =>
      acts.map(
        (fn) =>
          [
            fn.id,
            {
              event: fn.event,
              onBehalf: fn.onBehalf,
              readOnly: fn.readOnly,
              refuses: fn.refuses !== undefined,
            },
          ] as const
      )
    )
  );
  const unmarked = nonEmpty(
    entries.map(([folder, acts]) => [folder, unmarkedWrites(acts)] as const),
    (ids) => ids.length
  );
  return { marks, unmarked };
};

const byKey = <T>(record: Readonly<Record<string, T>>) =>
  Object.entries(record).toSorted(([a], [b]) => a.localeCompare(b));

/** The baseline in the file's one order: sendsOrSpends first, workers and ids sorted. */
export const canonical = (baseline: Baseline): Baseline => ({
  sendsOrSpends: Object.fromEntries(
    byKey(baseline.sendsOrSpends).map(([worker, why]) => [
      worker,
      Object.fromEntries(byKey(why)),
    ])
  ),
  backlog: Object.fromEntries(
    byKey(baseline.backlog).map(([worker, ids]) => [
      worker,
      ids.toSorted((a, b) => a.localeCompare(b)),
    ])
  ),
});

const write = (baseline: Baseline) => {
  writeFileSync(file, `${JSON.stringify(canonical(baseline), null, 2)}\n`);
};

const count = (baseline: Baseline) =>
  Object.values(baseline.backlog).reduce((sum, ids) => sum + ids.length, 0) +
  sendsOrSpendsCount(baseline);

const main = async () => {
  const at = process.argv.indexOf("--since");
  if (at !== -1) {
    const ref = process.argv[at + 1];
    if (ref === undefined) {
      console.error("Usage: node scripts/on-behalf-baseline.ts --since <ref>");
      process.exit(2);
    }
    await since(ref);
    return;
  }
  const { unmarked } = await scan();
  const before = readBaseline();
  if (process.argv.includes("--all")) {
    const all = regenerated(before, unmarked);
    write(all);
    console.log(`${BASELINE_FILE}: ${count(all)} unmarked writes`);
    return;
  }
  const after = pruned(before, unmarked);
  const removed = count(before) - count(after);
  if (process.argv.includes("--check")) {
    if (removed > 0) {
      console.error(
        `${BASELINE_FILE} lists ${removed} writes that are marked now, or gone; run node scripts/on-behalf-baseline.ts`
      );
      process.exit(1);
    }
    return;
  }
  write(after);
  console.log(`${BASELINE_FILE}: removed ${removed}, ${count(after)} left`);
};

if (import.meta.main) {
  await main();
}
