// The writes that said nothing of whom they act for when every write had to say it, one file per
// worker: scripts/on-behalf/<worker>.json (on-behalf-files.ts). `sendsOrSpends` holds those that
// reach another person or spend money, each with why; `backlog` holds the rest; `exits` says where
// each write that left without being marked went. `pnpm check:worker` fails a write that is in
// neither its contract's `onBehalf` nor its worker's file, and an entry that is marked now or gone,
// so the lists only shrink. Rerunnable.
//   node scripts/on-behalf-baseline.ts          removes what is marked or gone; adds nothing
//   node scripts/on-behalf-baseline.ts --all    writes every unmarked write in workers/, keeping
//                                               the reasons of sendsOrSpends and putting what is
//                                               new in backlog (how the file was made; never to
//                                               admit a new one)
//   node scripts/on-behalf-baseline.ts --check  lists what the first would remove, exits 1 if any
//   node scripts/on-behalf-baseline.ts --since <ref>
//                                               against the merge base with <ref>: fails when an
//                                               entry appeared (but one under sendsOrSpends that
//                                               scripts/on-behalf-accepted.json names at the merge
//                                               base too), a write left either list without
//                                               saying it sends, spends or acts and without a line
//                                               in its worker's exits, or an exits line went;
//                                               prints every write that left and how (pull-request
//                                               CI). A merge base from before the folder is read
//                                               from scripts/on-behalf-baseline.json and
//                                               scripts/on-behalf-exits.json.
//   node scripts/on-behalf-baseline.ts --split  moves those two files, where a branch still has
//                                               them, into the folder and removes them
// Each file is written in one order (sendsOrSpends, backlog, exits; ids sorted, exits as added),
// one entry per line, so a change shows only the entries it touches.
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import { atCommit, mergeBase } from "./lint-since.ts";
import {
  LEGACY_BASELINE,
  LEGACY_EXITS,
  readOnBehalf,
  readOnBehalfAt,
  writeOnBehalf,
} from "./on-behalf-files.ts";
import {
  ACCEPTED_FILE,
  EXIT_TO,
  exitsSince,
  ON_BEHALF_DIR,
  grownSince,
  mayJoin,
  removedExits,
  sendsOrSpendsCount,
  staleAccepted,
} from "./on-behalf-ratchet.ts";
import type { Accepted, Baseline, Exit, Mark } from "./on-behalf-ratchet.ts";
import { unmarkedWrites } from "./on-behalf.ts";
import { actsFor, namedContracts } from "./worker-contracts.ts";

const root = path.resolve(import.meta.dirname, "..");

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

/** The baseline in `text`, in scripts/on-behalf-baseline.json's shape from before the folder; empty text is none. Throws on one of another shape. */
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
      `${LEGACY_BASELINE} lists ${twice.join(", ")} under both sendsOrSpends and backlog. Fix: keep it under sendsOrSpends only`
    );
  }
  return baseline;
};

/** The baseline as checked in, from every worker's file; empty when there is none. */
export const readBaseline = (): Baseline => readOnBehalf(root).baseline;

const ExitsFile = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      to: Schema.String.check(Schema.isPattern(EXIT_TO)),
      why: Schema.NonEmptyString,
    })
  )
);

/** The lines of scripts/on-behalf-exits.json, from before the folder, in `text`; empty text is none. Throws on one of another shape. */
export const parseExits = (text: string): readonly Exit[] =>
  text.trim() === "" ? [] : Schema.decodeUnknownSync(ExitsFile)(text);

const AcceptedFile = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      // One function by its whole id: no pattern, and no worker's name alone.
      id: Schema.String.check(
        Schema.isPattern(/^[a-z0-9-]+(?:::[a-z0-9-]+)+$/u)
      ),
      why: Schema.NonEmptyString,
    })
  )
);

/** The lines of scripts/on-behalf-accepted.json in `text`; empty text is none. Throws on one of another shape. */
export const parseAccepted = (text: string): readonly Accepted[] =>
  text.trim() === "" ? [] : Schema.decodeUnknownSync(AcceptedFile)(text);

/** The accepted ids as checked in under `at`. */
export const readAccepted = (at: string = root): readonly Accepted[] => {
  const file = path.join(at, ACCEPTED_FILE);
  return parseAccepted(existsSync(file) ? readFileSync(file, "utf-8") : "");
};

/**
 * The repository at `at` against its commit `base`: how every write that left did, and the
 * problems. What may join is read at `base`, so a change never accepts its own write. Undefined
 * when `base` has no baseline, as before the change that added it.
 */
export const comparedTo = (
  at: string,
  base: string,
  marks: ReadonlyMap<string, Mark>
) => {
  const then = readOnBehalfAt(at, base, {
    baseline: parseBaseline,
    exits: parseExits,
  });
  if (!then.present) {
    return;
  }
  const now = readOnBehalf(at);
  const accepted = readAccepted(at);
  const joining = mayJoin(
    parseAccepted(atCommit(at, base, ACCEPTED_FILE)),
    accepted
  );
  const { left, problems } = exitsSince(then.baseline, now.baseline, marks, {
    base: then.exits,
    head: now.exits,
  });
  return {
    left,
    problems: [
      ...grownSince(then.baseline, now.baseline, joining),
      ...staleAccepted(accepted, then.baseline, now.baseline, marks),
      ...problems,
      ...removedExits(then.exits, now.exits),
    ],
  };
};

/**
 * Against the merge base with `ref`: fail when an entry appeared that was not accepted before, when
 * a write left either list without saying it sends, spends or acts and without a line in the exits
 * file, or when a line of the exits file went; print every write that left and how. A base without
 * the baseline (the change that adds it) has nothing to compare and passes.
 */
const since = async (ref: string) => {
  const base = mergeBase(root, ref);
  const { marks } = await scan();
  const compared = comparedTo(root, base, marks);
  if (compared === undefined) {
    console.log(
      `${base.slice(0, 8)} has no baseline of unmarked writes, so there is nothing to compare.`
    );
    return;
  }
  const { left, problems } = compared;
  if (left.length > 0) {
    console.log(
      `Left ${ON_BEHALF_DIR}/ since ${base.slice(0, 8)}:\n${left.join("\n")}`
    );
  }
  for (const problem of problems) {
    console.error(problem);
  }
  if (problems.length > 0) {
    console.error(
      `\n${problems.length} problem${problems.length === 1 ? "" : "s"} with ${ON_BEHALF_DIR}/ since ${base.slice(0, 8)}.`
    );
    process.exit(1);
  }
  console.log(
    `Nothing added to ${ON_BEHALF_DIR}/ since ${base.slice(0, 8)} but what ${ACCEPTED_FILE} accepted before, and every write that left said how.`
  );
};

/**
 * Move scripts/on-behalf-baseline.json and scripts/on-behalf-exits.json, where a branch from before
 * the folder still has them, into the folder: their entries join each worker's file (an exit
 * already there is not added twice), and the two files go.
 */
const split = () => {
  const legacy = path.join(root, LEGACY_BASELINE);
  const legacyExits = path.join(root, LEGACY_EXITS);
  if (!existsSync(legacy) && !existsSync(legacyExits)) {
    console.log(`No ${LEGACY_BASELINE} or ${LEGACY_EXITS} to move.`);
    return;
  }
  const old = parseBaseline(
    existsSync(legacy) ? readFileSync(legacy, "utf-8") : ""
  );
  const oldExits = parseExits(
    existsSync(legacyExits) ? readFileSync(legacyExits, "utf-8") : ""
  );
  const now = readOnBehalf(root);
  const known = new Set(now.exits.map((exit) => JSON.stringify(exit)));
  writeOnBehalf(root, {
    baseline: {
      backlog: { ...old.backlog, ...now.baseline.backlog },
      sendsOrSpends: { ...old.sendsOrSpends, ...now.baseline.sendsOrSpends },
    },
    exits: [
      ...oldExits.filter((exit) => !known.has(JSON.stringify(exit))),
      ...now.exits,
    ],
  });
  rmSync(legacy, { force: true });
  rmSync(legacyExits, { force: true });
  console.log(
    `Moved ${LEGACY_BASELINE} and ${LEGACY_EXITS} into ${ON_BEHALF_DIR}/.`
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
  writeOnBehalf(root, {
    baseline: canonical(baseline),
    exits: readOnBehalf(root).exits,
  });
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
  if (process.argv.includes("--split")) {
    split();
    return;
  }
  const { unmarked } = await scan();
  const before = readBaseline();
  if (process.argv.includes("--all")) {
    const all = regenerated(before, unmarked);
    write(all);
    console.log(`${ON_BEHALF_DIR}/: ${count(all)} unmarked writes`);
    return;
  }
  const after = pruned(before, unmarked);
  const removed = count(before) - count(after);
  if (process.argv.includes("--check")) {
    if (removed > 0) {
      console.error(
        `${ON_BEHALF_DIR}/ lists ${removed} writes that are marked now, or gone; run node scripts/on-behalf-baseline.ts`
      );
      process.exit(1);
    }
    return;
  }
  write(after);
  console.log(`${ON_BEHALF_DIR}/: removed ${removed}, ${count(after)} left`);
};

if (import.meta.main) {
  await main();
}
