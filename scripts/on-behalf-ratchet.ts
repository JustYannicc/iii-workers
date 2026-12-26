// The writes that said nothing of whom they act for when every write had to say it, and how one
// may leave that list. scripts/on-behalf/<worker>.json lists them, one file per worker: those that
// reach another person or spend money under `sendsOrSpends`, each with why, the rest under
// `backlog`. A write leaves by saying it sends, spends or acts (its contract's `onBehalf`), or by a
// line in that file's `exits` saying where it went and why; any other exit fails. The exits only
// grow, so they are what a reviewer reads. One thing may join `sendsOrSpends`: an id that
// scripts/on-behalf-accepted.json named before the change that lists it. Pure, so the rules are tested without a repository;
// on-behalf-files.ts reads the files and git.
import type { OnBehalf } from "../packages/iii-effect/src/contract.ts";
import { SAYS_IT_ACTS } from "./on-behalf.ts";
import { ownerOf } from "./stock-workers.ts";

/**
 * The writes from before every write had to say whom it acts for, per worker: those that reach
 * another person or spend money, each with why (`sendsOrSpends`), and the rest (`backlog`).
 */
export interface Baseline {
  readonly sendsOrSpends: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  readonly backlog: Readonly<Record<string, readonly string[]>>;
}

/** The ids `baseline` lists for `worker`, in either list. */
export const listedIn = (baseline: Baseline, worker: string): string[] => [
  ...Object.keys(baseline.sendsOrSpends[worker] ?? {}),
  ...(baseline.backlog[worker] ?? []),
];

/** How many unmarked writes on main reach another person or spend money. */
export const sendsOrSpendsCount = (baseline: Baseline): number =>
  Object.values(baseline.sendsOrSpends).reduce(
    (sum, why) => sum + Object.keys(why).length,
    0
  );

/** The folder of per-worker files: scripts/on-behalf/<worker>.json. */
export const ON_BEHALF_DIR = "scripts/on-behalf";

/** The worker a function id belongs to (`ownerOf` in stock-workers.ts). */
export const workerOf = (id: string): string => ownerOf(id);

/** The file that lists `id`'s worker's unmarked writes and exits. */
export const fileOf = (id: string): string =>
  `${ON_BEHALF_DIR}/${workerOf(id)}.json`;

/**
 * One worker's writes against its baseline entries: an unmarked write not listed fails, and so
 * does a listed one that is now marked or gone, so the list only shrinks.
 */
export const baselineProblems = (
  unmarked: readonly string[],
  listed: readonly string[]
): string[] => [
  ...unmarked.flatMap((id) =>
    listed.includes(id)
      ? []
      : [
          `${id} changes something but does not say in whose name. Fix: onBehalf in its contract: "spends", "sends", "acts_physically" or "deletes_for_good" (person-approval), "administers" (never through an agent, refuses for now), "sends_to_person", or "nobody_else" when it changes only the person's own things or the worker's own state, and nothing the person cannot get back, or something shared in a way that can be taken back, costs nothing, reaches nobody and shows nobody anything new; when it cannot tell whom it reaches, "sends", and when it cannot tell whether what it takes comes back, "deletes_for_good"; readOnly: true when it changes nothing`,
        ]
  ),
  ...listed.flatMap((id) =>
    unmarked.includes(id)
      ? []
      : [
          `${id} is listed in ${fileOf(id)} but is marked now, or gone. Fix: node scripts/on-behalf-baseline.ts, which removes it`,
        ]
  ),
];

/** Baseline entries for workers that no longer exist. */
export const goneWorkers = (
  baseline: Baseline,
  workers: readonly string[]
): string[] =>
  [
    ...new Set([
      ...Object.keys(baseline.sendsOrSpends),
      ...Object.keys(baseline.backlog),
    ]),
  ].flatMap((worker) =>
    workers.includes(worker)
      ? []
      : [
          `${ON_BEHALF_DIR}/${worker}.json lists writes of ${worker}, which is no worker. Fix: node scripts/on-behalf-baseline.ts, which removes it`,
        ]
  );

/** The ids that may join `sendsOrSpends`, each with why its contract cannot say whom it acts for. */
export const ACCEPTED_FILE = "scripts/on-behalf-accepted.json";

/** One line of `ACCEPTED_FILE`: one function by its whole id. */
export interface Accepted {
  readonly id: string;
  readonly why: string;
}

/** Whether `baseline` lists `id` under `sendsOrSpends`. */
const sendsIn = (baseline: Baseline, id: string) =>
  baseline.sendsOrSpends[workerOf(id)]?.[id] !== undefined;

/**
 * The ids a change may add to `sendsOrSpends`: those accepted before it and still. A line the
 * change itself adds does not count, so no change accepts its own write.
 */
export const mayJoin = (
  base: readonly Accepted[],
  head: readonly Accepted[]
): string[] =>
  base.flatMap(({ id }) => (head.some((line) => line.id === id) ? [id] : []));

/**
 * Accepted ids that have no use any more: one that left `sendsOrSpends`, or whose function is there
 * without being listed (marked, say). Its line goes in the same change, so it cannot let the id
 * back in later. One whose function is not there yet is waiting, and passes.
 */
export const staleAccepted = (
  accepted: readonly Accepted[],
  base: Baseline,
  head: Baseline,
  marks: ReadonlyMap<string, unknown>
): string[] =>
  accepted.flatMap(({ id }) =>
    !sendsIn(head, id) && (sendsIn(base, id) || marks.has(id))
      ? [
          `${ACCEPTED_FILE} accepts ${id}, which ${fileOf(id)} does not list under sendsOrSpends. Fix: remove its line from ${ACCEPTED_FILE}`,
        ]
      : []
  );

/**
 * What a change added to the baseline since `base`: a write listed under `sendsOrSpends` that was
 * listed nowhere and is not one of `joining` (`mayJoin`), or one under `backlog` that was not there
 * before (a send moved back into the backlog included). Moving a backlog entry to `sendsOrSpends`
 * is not growth.
 */
export const grownSince = (
  base: Baseline,
  head: Baseline,
  joining: readonly string[]
): string[] => [
  ...Object.entries(head.sendsOrSpends).flatMap(([worker, why]) =>
    Object.keys(why).flatMap((id) =>
      listedIn(base, worker).includes(id) || joining.includes(id)
        ? []
        : [
            `${id} was added to ${fileOf(id)} (sendsOrSpends). Fix: mark it in its contract (onBehalf) instead; the list only shrinks`,
          ]
    )
  ),
  ...Object.entries(head.backlog).flatMap(([worker, ids]) =>
    ids.flatMap((id) =>
      base.backlog[worker]?.includes(id) === true
        ? []
        : [
            `${id} was added to ${fileOf(id)} (backlog)${base.sendsOrSpends[worker]?.[id] === undefined ? "" : ", out of sendsOrSpends"}. Fix: mark it in its contract (onBehalf) instead; the list only shrinks`,
          ]
    )
  ),
];

/** What a function says of itself now, for the writes that left the baseline. */
export interface Mark {
  readonly onBehalf: OnBehalf | undefined;
  readonly readOnly: boolean;
  readonly event: boolean;
  /** It refuses until its route is built (`refuses`). */
  readonly refuses: boolean;
}

/**
 * One line of the exits file: a baseline write that left without saying it sends, spends or acts.
 * `to` is where it went: `nobody_else`, `readOnly`, `private`, `renamed:<new id>` or `deleted`.
 */
export interface Exit {
  readonly id: string;
  readonly to: string;
  readonly why: string;
}

/** The places an exit may say a write went. */
export const EXIT_TO =
  /^(?:nobody_else|readOnly|private|renamed:\S+|deleted)$/u;

/** How a write left, from what it says of itself now. */
const route = (mark: Mark | undefined) => {
  if (mark === undefined) {
    return "gone: renamed or deleted";
  }
  if (mark.event) {
    return "made an event (private)";
  }
  if (mark.readOnly) {
    return "marked readOnly";
  }
  const says = `marked ${JSON.stringify(mark.onBehalf)}`;
  return mark.refuses ? `${says}, refuses` : says;
};

/** Whether an exit's `to` says what the code now says of the write that left. */
const matches = (
  to: string,
  mark: Mark | undefined,
  marks: ReadonlyMap<string, Mark>
) => {
  if (mark === undefined) {
    const renamed = /^renamed:(?<id>\S+)$/u.exec(to)?.groups?.id;
    return to === "deleted" || (renamed !== undefined && marks.has(renamed));
  }
  if (mark.event) {
    return to === "private";
  }
  if (mark.readOnly) {
    return to === "readOnly";
  }
  return mark.onBehalf === "nobody_else" && to === "nobody_else";
};

/** The lines of `head` that `base` does not have: the only ones this change may declare by. */
export const addedExits = (
  base: readonly Exit[],
  head: readonly Exit[]
): Exit[] =>
  head.filter(
    (exit) =>
      !base.some(
        (old) =>
          old.id === exit.id && old.to === exit.to && old.why === exit.why
      )
  );

/** The writes listed in `base` that `head` no longer lists, with the list each was on. */
const goneFrom = (base: Baseline, head: Baseline) =>
  [
    ...Object.entries(base.sendsOrSpends).flatMap(([worker, why]) =>
      Object.keys(why).map((id) => ({ id, list: "sendsOrSpends", worker }))
    ),
    ...Object.entries(base.backlog).flatMap(([worker, ids]) =>
      ids.map((id) => ({ id, list: "backlog", worker }))
    ),
  ].filter(({ id, worker }) => !listedIn(head, worker).includes(id));

/** How a write that left without saying it acts may leave: say it, or a line this change adds. */
const exitFix = (id: string) =>
  `Fix: onBehalf "spends", "sends", "acts_physically", "deletes_for_good", "administers" or "sends_to_person" (refuses while its route is not built); or, if it is none of those, a line added in this change to the exits of ${fileOf(id)}: { "id": "${id}", "to": "nobody_else" | "readOnly" | "private" | "renamed:<new id>" | "deleted", "why": "<one line>" }`;

/**
 * Every write that left the baseline in this change, and the problems. A write leaves by saying it
 * sends, spends or acts ("spends", "sends", "acts_physically", "deletes_for_good", "administers",
 * "sends_to_person", with or without `refuses`), or by a line this change adds to the exits file
 * whose `to` says what the code now says. A line added for a write that did not leave in this
 * change, or that says something else, fails too. `left` says how each left, for the run to print.
 */
export const exitsSince = (
  base: Baseline,
  head: Baseline,
  marks: ReadonlyMap<string, Mark>,
  exits: { readonly base: readonly Exit[]; readonly head: readonly Exit[] }
) => {
  const gone = goneFrom(base, head);
  const added = addedExits(exits.base, exits.head);
  const judged = gone.map(({ id, list }) => {
    const mark = marks.get(id);
    return {
      declared: added.find((exit) => exit.id === id),
      how: route(mark),
      id,
      list,
      mark,
      says: mark !== undefined && SAYS_IT_ACTS.has(mark.onBehalf),
    };
  });
  return {
    left: judged.map(({ declared, how, id, list }) =>
      declared === undefined
        ? `${id} (${list}): ${how}`
        : `${id} (${list}): ${how}; declared: to ${declared.to}, ${declared.why}`
    ),
    problems: [
      ...judged.flatMap(({ declared, how, id, list, mark, says }) => {
        if (says) {
          return declared === undefined
            ? []
            : [
                `${id} says it sends, spends or acts (${how}), so it needs no line in the exits of ${fileOf(id)}. Fix: remove the line this change adds for it`,
              ];
        }
        if (declared === undefined) {
          return [
            `${id} left ${fileOf(id)} (${list}) ${how}, without saying it sends, spends or acts and without a line added for it in this change. ${exitFix(id)}`,
          ];
        }
        return matches(declared.to, mark, marks)
          ? []
          : [
              `${id} is declared to have gone to ${declared.to}, but its code says it is ${how}. Fix: the line's "to" says what the code says (${exitFix(id)})`,
            ];
      }),
      // A line the base had, edited, is removedExits' to report: one message for it, not two.
      ...added.flatMap((exit) =>
        gone.some(({ id }) => id === exit.id) ||
        exits.base.some((old) => old.id === exit.id)
          ? []
          : [
              `${fileOf(exit.id)} gains an exits line for ${exit.id}, which did not leave its list in this change. Fix: add the line in the change that makes the exit, never ahead of it`,
            ]
      ),
    ],
  };
};

/** Lines of the exits file at `base` that are gone or changed: the file only grows. */
export const removedExits = (
  base: readonly Exit[],
  head: readonly Exit[]
): string[] =>
  base.flatMap((exit) => {
    if (
      head.some(
        (kept) =>
          kept.id === exit.id && kept.to === exit.to && kept.why === exit.why
      )
    ) {
      return [];
    }
    return head.some((kept) => kept.id === exit.id)
      ? [
          `${fileOf(exit.id)} changed the exits line for ${exit.id} (to ${exit.to}). Fix: put it back as it was; the exits only grow, so it keeps every exit a reviewer read`,
        ]
      : [
          `${fileOf(exit.id)} no longer has the exits line for ${exit.id} (to ${exit.to}). Fix: put it back; the exits only grow, so it keeps every exit a reviewer read`,
        ];
  });
