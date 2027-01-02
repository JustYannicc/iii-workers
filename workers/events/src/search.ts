// Searching the store, newest first. The index proposes events (the condition with the fewest
// candidates leads, plan.ts); `holdsAll` decides. With no condition the index can lead, the events
// are read newest to oldest and checked one by one. Either way the search is a generator that
// pauses often, so its caller can stop it at a time budget and let other work run in between.
import type { DatabaseSync } from "node:sqlite";

import { idAt, likeAnywhere, numberOf, timeOf } from "./db.ts";
import { factsOf, parseObject } from "./facts.ts";
import type { Fact } from "./facts.ts";
import { equalTo, holdsAll } from "./match.ts";
import type { Condition } from "./match.ts";
import { fieldsOf, makePlanner } from "./plan.ts";

/** Which events a walk looks at. */
export interface Window {
  readonly conditions: readonly Condition[];
  /** Only events at or after this time (Unix ms). */
  readonly from?: number | undefined;
  /** Only events before this time (Unix ms). */
  readonly to?: number | undefined;
  /** Only events before this id: where an earlier walk stopped. */
  readonly before?: number | undefined;
}

export interface Query extends Window {
  readonly limit: number;
}

export interface Hit {
  readonly id: number;
  readonly event: Record<string, unknown>;
}

/** How a walk ended. */
export interface Walked {
  /** Set when the walk stopped early: events before this id were not looked at. */
  readonly next: number | undefined;
  /** Why it stopped early. */
  readonly stopped: "limit" | "time" | undefined;
  /** The time (Unix ms) the walk looked back to. */
  readonly reached: number;
  readonly retained: number | undefined;
}

export interface Found extends Walked {
  readonly hits: readonly Hit[];
}

// An event the search may read: its id, and its body when it is worth parsing.
interface Candidate {
  readonly id: number;
  readonly body: string | undefined;
}

// How many candidates are looked at between two pauses.
const STRIDE = 32;

/** `text` as it appears inside a JSON string: how a value is spotted in a stored body. */
const inJson = (text: string): string => JSON.stringify(text).slice(1, -1);

const isAscii = (text: string) => {
  for (let at = 0; at < text.length; at += 1) {
    if ((text.codePointAt(at) ?? 0) > 127) {
      return false;
    }
  }
  return true;
};

// Whether a text can be looked for in a body at all. U+FFFD stands for half of a character pair
// (facts.ts): the body holds the half as an escape, or the whole character, never U+FFFD.
const spottable = (text: string) => !text.includes("\uFFFD");

// A value as it is looked for in bodies: its beginning as it is stored, without a last character
// the cut went through.
const beginning = (text: string) => text.replace(/\uFFFD$/u, "");

// The one lower-case letter the Greek capital sigma has two of; which one depends on what
// follows it, and in a body that is not what follows it in the value.
const foldSigma = (text: string) => text.replaceAll("\u03C2", "\u03C3");

/**
 * What a matching body must contain as text, checked before a body is parsed. Every check lets
 * through at least what `holdsAll` accepts; where that cannot be promised there is no check.
 * `checks` run in SQLite; `folded` are left for JavaScript (text beyond ASCII, whose case
 * SQLite's LIKE does not fold).
 */
const bodyChecks = (conditions: readonly Condition[]) => {
  const checks: string[] = [];
  const parameters: string[] = [];
  const folded: string[] = [];
  for (const condition of conditions) {
    if (condition.kind === "equals") {
      const text = beginning(String(equalTo(condition.value)[0] ?? ""));
      if (spottable(text)) {
        checks.push("instr(body, ?) > 0");
        parameters.push(inJson(text));
      }
    } else if (condition.kind === "contains") {
      const text = condition.text.toWellFormed();
      if (spottable(text) && isAscii(text)) {
        // LIKE folds the case of ASCII letters. Two characters beyond ASCII lower-case into
        // ASCII (the Kelvin sign to k, the dotted capital I to i and a dot above), so for those
        // two letters any one character is let through.
        checks.push(String.raw`body LIKE ? ESCAPE '\'`);
        parameters.push(likeAnywhere(inJson(text)).replaceAll(/[ik]/giu, "_"));
      } else if (spottable(text)) {
        folded.push(foldSigma(inJson(text.toLowerCase())));
      }
    }
  }
  return { checks, folded, parameters };
};

/** The search over one open store. */
export const makeSearch = (db: DatabaseSync, now: () => number = Date.now) => {
  const planner = makePlanner(db);
  const bodyOf = db.prepare("SELECT body FROM events WHERE id = ?");
  const oldest = db.prepare("SELECT min(id) AS id FROM events");

  // Every event newest first, for a search the index cannot lead. SQLite hands over a body only
  // when it could match; every row still comes back, so the search can pause on any of them.
  const scanned = function* scanned(
    conditions: readonly Condition[],
    low: number,
    high: number
  ): Generator<Candidate> {
    const { checks, folded, parameters } = bodyChecks(conditions);
    const body =
      checks.length === 0
        ? "body"
        : `CASE WHEN ${checks.join(" AND ")} THEN body END AS body`;
    const rows = db
      .prepare(
        `SELECT id, ${body} FROM events WHERE id >= ? AND id < ? ORDER BY id DESC`
      )
      .iterate(...parameters, low, high);
    try {
      for (const row of rows) {
        const text = typeof row.body === "string" ? row.body : undefined;
        const lower =
          text === undefined || folded.length === 0
            ? undefined
            : foldSigma(text.toLowerCase());
        yield {
          body:
            lower === undefined || folded.every((part) => lower.includes(part))
              ? text
              : undefined,
          id: numberOf(row, "id"),
        };
      }
    } finally {
      rows.return?.();
    }
  };

  // The events the leading condition proposes, each read only when the index agrees it also
  // answers the other conditions that name one field and one value.
  const proposed = function* proposed(
    ids: Iterator<number>,
    checks: readonly ((id: number) => boolean)[]
  ): Generator<Candidate> {
    try {
      for (let step = ids.next(); step.done !== true; step = ids.next()) {
        const id = step.value;
        const body = checks.every((check) => check(id))
          ? bodyOf.get(id)?.body
          : undefined;
        yield { body: typeof body === "string" ? body : undefined, id };
      }
    } finally {
      ids.return?.();
    }
  };

  const candidatesOf = (
    conditions: readonly Condition[],
    low: number,
    high: number
  ): Generator<Candidate> => {
    const fields = fieldsOf(db);
    const [leader] = conditions
      .map((condition) => planner.sourceOf(condition, fields, low, high))
      .filter((source) => source !== undefined)
      .toSorted((a, b) => a.estimate - b.estimate);
    return leader === undefined
      ? scanned(conditions, low, high)
      : proposed(leader.open(), planner.quickChecks(conditions, fields));
  };

  /**
   * Walk the events that match, newest first, handing each to `take` until it says stop (the
   * walk then ends with `limit`). It pauses (a bare `yield`) every few events; `expired` is asked
   * at each pause, and once it says yes the walk ends with `time` and where to continue.
   * @yields {undefined} nothing: a pause.
   */
  const walk = function* walk(
    query: Window,
    expired: () => boolean,
    take: (hit: Hit, facts: readonly Fact[]) => boolean
  ): Generator<undefined, Walked> {
    const low = query.from === undefined ? 0 : idAt(query.from);
    const high = Math.min(
      query.to === undefined ? Number.MAX_SAFE_INTEGER : idAt(query.to),
      query.before ?? Number.MAX_SAFE_INTEGER
    );
    const first = oldest.get()?.id;
    const retained = typeof first === "number" ? timeOf(first) : undefined;
    // A finished walk can only reach the oldest retained event. An empty window
    // before that event has no coverage, so report the end of the window.
    const all = (): Walked => {
      const start = retained ?? timeOf(Math.min(high, idAt(now())));
      return {
        next: undefined,
        reached: Math.min(timeOf(high), Math.max(timeOf(low), start)),
        retained,
        stopped: undefined,
      };
    };
    if (high <= low) {
      return all();
    }
    const candidates = candidatesOf(query.conditions, low, high);
    let looked = 0;
    try {
      for (const { body, id } of candidates) {
        const event = body === undefined ? undefined : parseObject(body);
        const facts = event === undefined ? undefined : factsOf(event);
        if (
          event !== undefined &&
          facts !== undefined &&
          holdsAll(query.conditions, facts) &&
          take({ event, id }, facts)
        ) {
          return { next: id, reached: timeOf(id), retained, stopped: "limit" };
        }
        looked += 1;
        if (looked % STRIDE === 0) {
          if (expired()) {
            return { next: id, reached: timeOf(id), retained, stopped: "time" };
          }
          yield;
        }
      }
    } finally {
      candidates.return(undefined);
    }
    return all();
  };

  /**
   * Find up to `query.limit` events.
   * @yields {undefined} nothing: a pause.
   */
  const run = function* run(
    query: Query,
    expired: () => boolean
  ): Generator<undefined, Found> {
    const hits: Hit[] = [];
    const walked = yield* walk(query, expired, (hit) => {
      hits.push(hit);
      return hits.length >= query.limit;
    });
    return { ...walked, hits };
  };

  return { run, walk };
};

export type Search = ReturnType<typeof makeSearch>;
