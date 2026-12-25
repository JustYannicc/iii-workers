/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// An archive's plays: bringing them in, and hiding one behind a service's play of the same viewing
// (same-play.ts), one for one. The archive's own row is written either way, so nothing is lost and
// nothing a service wrote is touched. A pair once made stays, whatever the person corrects on
// either side; only a play that changed in the archive is matched afresh.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { Statement } from "effect/sql";

import { inParts, rowsFor } from "./archive-tables.ts";
import type { ArchivePlay, PlaysBrought } from "./archive.contracts.ts";
import { isRepeat, pairUp, samePlay, sameViewer } from "./same-play.ts";
import type { Viewing, Window } from "./same-play.ts";
import { Item } from "./shapes.ts";
import { bit, Row, unavailable } from "./store.ts";

/** What the archive said of a play before the person corrected it here (store.ts). */
const Said = Schema.Struct({
  at_ms: Schema.Finite,
  finished: Schema.Finite,
  item: Item,
  position_seconds: Schema.NullOr(Schema.Finite),
  started_ms: Schema.Finite,
});
const ArchiveRow = Schema.Struct({
  ...Row.fields,
  archive: Schema.NullOr(Schema.String),
  play_key: Schema.NullOr(Schema.String),
  said: Schema.NullOr(Schema.Union([Said, Schema.fromJsonString(Said)])),
  same_as: Schema.NullOr(Schema.String),
});
type ArchiveRow = typeof ArchiveRow.Type;
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(ArchiveRow));

const SELECT = `SELECT p.*, a.archive, a.play_key, a.same_as, a.said
  FROM watching_plays p LEFT JOIN watching_archive_plays a ON a.play_id = p.id`;

/** What the person did to a play here: it outlives a change in the archive and an undo. */
const changedByPerson = (row: Pick<Row, "forgotten" | "locked" | "note">) =>
  row.forgotten === 1 || row.locked !== "" || row.note !== null;

/** A play as its source told it, which is what another source's report of it is like. */
const asSaid = (row: ArchiveRow): Viewing =>
  row.said === null ? row : { ...row, ...row.said };

/** What an archive's play is as a row, without its id. */
const contentOf = (play: ArchivePlay, finishedFraction: number) => {
  const startedAt = play.started_at ?? play.at;
  const { duration_seconds: length } = play.item;
  return {
    account: null,
    at: play.at,
    at_ms: Date.parse(play.at),
    device: play.device ?? null,
    finished: bit(
      play.finished ??
        (length !== undefined &&
          length > 0 &&
          (play.position_seconds ?? 0) / length >= finishedFraction)
    ),
    item: play.item,
    item_id: play.item.id,
    began: play.began ?? null,
    intent: play.intent ?? null,
    position_seconds: play.position_seconds ?? null,
    reported_item_id: play.item.id,
    service: play.item.service,
    started_at: startedAt,
    started_ms: Date.parse(startedAt),
    viewer: play.viewer ?? null,
  };
};
type Content = ReturnType<typeof contentOf>;

/** Whether the archive says something else of a play than when it was brought in. */
const differs = (row: Row, content: Content) =>
  !isDeepStrictEqual(
    [
      row.at,
      row.started_at,
      row.finished,
      row.position_seconds,
      row.device,
      row.viewer,
      row.item,
      row.began,
      row.intent,
    ],
    [
      content.at,
      content.started_at,
      content.finished,
      content.position_seconds,
      content.device,
      content.viewer,
      content.item,
      content.began,
      content.intent,
    ]
  );

/** Whether what changed is what matching goes by: a new title or picture undoes no pair. */
const isElsewhere = (row: Row, content: Content) =>
  row.at_ms !== content.at_ms ||
  row.started_ms !== content.started_ms ||
  row.finished !== content.finished ||
  row.position_seconds !== content.position_seconds ||
  row.viewer !== content.viewer ||
  row.item_id !== content.item_id ||
  row.service !== content.service;

const asRow = (content: Content) => ({
  ...content,
  item: JSON.stringify(content.item),
});

type Viewers = ReadonlyMap<string, ReadonlySet<string>>;

const byService = (
  found: readonly { readonly service: string; readonly viewer: string }[]
) => {
  const viewers = new Map<string, Set<string>>();
  for (const { service, viewer } of found) {
    viewers.set(service, (viewers.get(service) ?? new Set()).add(viewer));
  }
  return viewers;
};

/** The viewers each service's plays name. */
const viewersKnown = Effect.gen(function* viewersKnown() {
  const sql = yield* SqlClient.SqlClient;
  const found = yield* sql<{
    readonly service: string;
    readonly viewer: string;
  }>`SELECT DISTINCT service, viewer FROM watching_plays WHERE viewer IS NOT NULL
      AND id NOT IN (SELECT play_id FROM watching_archive_plays)`;
  return byService(found);
});

const readRows = (where: Statement.Fragment) =>
  Effect.gen(function* reading() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql`${sql.literal(SELECT)} WHERE ${where}`.pipe(
      Effect.flatMap(decodeRows)
    );
  });

/** The archive's own rows of these plays, and of the same items. */
const ownRows = (archive: string, plays: readonly ArchivePlay[]) =>
  Effect.gen(function* reading() {
    const sql = yield* SqlClient.SqlClient;
    const found = new Map<string, ArchiveRow>();
    for (const part of inParts(plays)) {
      const rows =
        yield* readRows(sql`a.archive = ${archive} AND (a.play_key IN ${sql.in(part.map(({ key }) => key))}
          OR p.reported_item_id IN ${sql.in(part.map(({ item }) => item.id))})`);
      for (const row of rows) {
        found.set(row.id, row);
      }
    }
    return [...found.values()];
  });

/** The archive's own rows hidden behind plays that moved: they may be no repeat any more. */
const looseRows = (
  archive: string,
  moved: readonly { readonly id: string }[]
) =>
  Effect.gen(function* reading() {
    const sql = yield* SqlClient.SqlClient;
    const found: ArchiveRow[] = [];
    for (const part of inParts(moved)) {
      found.push(
        ...(yield* readRows(
          sql`a.archive = ${archive} AND a.same_as IN ${sql.in(part.map(({ id }) => id))}`
        ))
      );
    }
    const movedIds = new Set(moved.map(({ id }) => id));
    return found.filter(({ id }) => !movedIds.has(id));
  });

/** Longer than anything played in one sitting: how far around a play others are read. */
const LONGEST_MS = 12 * 60 * 60 * 1000;

const reachMs = ({ mergeMinutes }: Window) =>
  LONGEST_MS + mergeMinutes * 60_000;

/** The times around these plays, overlapping ones as one, for one read of the history. */
const timesAround = (plays: readonly Viewing[], reach: number) => {
  const times: [number, number][] = [];
  for (const { at_ms } of plays.toSorted((a, b) => a.at_ms - b.at_ms)) {
    const last = times.at(-1);
    if (last !== undefined && at_ms - reach <= last[1]) {
      last[1] = at_ms + reach;
    } else {
      times.push([at_ms - reach, at_ms + reach]);
    }
  }
  return times;
};

/** What others kept around these plays and no play of the archive that is not open stands behind. */
const othersAround = (
  archive: string,
  open: readonly Viewing[],
  window: Window
) =>
  Effect.gen(function* reading() {
    const sql = yield* SqlClient.SqlClient;
    const times = JSON.stringify(timesAround(open, reachMs(window)));
    const rows =
      yield* readRows(sql`(a.archive IS NULL OR (a.archive <> ${archive} AND a.same_as IS NULL))
        AND p.id IN (SELECT w.id FROM json_each(${times}) t CROSS JOIN watching_plays w
          WHERE w.at_ms BETWEEN json_extract(t.value, '$[0]') AND json_extract(t.value, '$[1]'))`);
    const taken = yield* sql<{
      readonly play_id: string;
      readonly same_as: string;
    }>`SELECT play_id, same_as FROM watching_archive_plays WHERE archive = ${archive} AND same_as IS NOT NULL`;
    const opened = new Set(open.map(({ id }) => id));
    const held = new Set(
      taken.flatMap(({ play_id, same_as }) =>
        opened.has(play_id) ? [] : [same_as]
      )
    );
    return rows.filter(({ id }) => !held.has(id)).map(asSaid);
  });

interface Open {
  readonly content: Content;
  readonly id: string;
  readonly key: string;
}

const asViewing = ({ content, id }: Open): Viewing => ({
  ...content,
  forgotten: 0,
  id,
});

/** Sorts what was given into plays to add, plays to change, and those of them to match afresh. */
const sortOut = (
  given: readonly ArchivePlay[],
  own: readonly ArchiveRow[],
  finishedFraction: number
) => {
  const byKey = new Map(own.map((row) => [row.play_key, row]));
  const added: Open[] = [];
  const changed: Open[] = [];
  const moved: Open[] = [];
  const seen = new Set<string>();
  for (const play of given) {
    const { key } = play;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const content = contentOf(play, finishedFraction);
    const before = byKey.get(key);
    if (before === undefined) {
      added.push({ content, id: randomUUID(), key });
    } else if (!changedByPerson(before) && differs(before, content)) {
      const open = { content, id: before.id, key };
      changed.push(open);
      if (isElsewhere(before, content)) {
        moved.push(open);
      }
    }
  }
  return { added, changed, moved };
};

/** Brings plays in, or counts what that would do. Run inside a transaction. */
export const bringPlays = (
  archive: string,
  given: readonly ArchivePlay[],
  window: Window,
  dryRun: boolean
) =>
  Effect.gen(function* bringing() {
    if (given.length === 0) {
      return {
        added: 0,
        already: 0,
        conflicts: 0,
        matched: 0,
        repeated: 0,
        updated: 0,
      } satisfies PlaysBrought;
    }
    const sql = yield* SqlClient.SqlClient;
    const own = yield* ownRows(archive, given);
    const { added, changed, moved } = sortOut(
      given,
      own,
      window.finishedFraction
    );
    const movedIds = new Set(moved.map(({ id }) => id));
    const ownIds = new Set(own.map(({ id }) => id));
    const loose = yield* looseRows(archive, moved);
    const open = [
      ...[...added, ...moved].map(asViewing),
      ...loose.map(asSaid),
    ].toSorted((a, b) => a.at_ms - b.at_ms);
    const opened = new Set(open.map(({ id }) => id));

    // First the archive's own repeats, then what is left against everybody else's plays.
    const firsts: Viewing[] = own
      .filter(
        ({ id, same_as }) =>
          !opened.has(id) && (same_as === null || !ownIds.has(same_as))
      )
      .map(asSaid);
    const behind = new Map<string, string>();
    const alone: Viewing[] = [];
    for (const play of open) {
      const first = firsts.find((each) => isRepeat(each, play, window));
      if (first === undefined) {
        firsts.push(play);
        alone.push(play);
      } else {
        behind.set(play.id, first.id);
      }
    }
    const repeated = new Set(behind.keys());
    const others =
      alone.length === 0 ? [] : yield* othersAround(archive, open, window);
    const viewers: Viewers =
      others.length === 0 ? new Map() : yield* viewersKnown;
    const pairs = pairUp(
      alone,
      others,
      (mine, other) =>
        sameViewer(mine, other, viewers) && samePlay(mine, other, window)
    );
    const otherById = new Map(others.map((other) => [other.id, other]));
    for (const [mine, other] of pairs) {
      behind.set(mine, other);
    }
    const fresh = new Set(added.map(({ id }) => id));
    const paired = alone.filter(({ id }) => fresh.has(id) && pairs.has(id));
    const counts = {
      added: added.length,
      already: given.length - added.length - changed.length,
      conflicts: paired.filter(
        ({ finished, id }) =>
          otherById.get(pairs.get(id) ?? "")?.finished !== finished
      ).length,
      matched: paired.length,
      repeated: added.filter(({ id }) => repeated.has(id)).length,
      updated: changed.length,
    } satisfies PlaysBrought;
    if (dryRun) {
      return counts;
    }
    for (const part of inParts(added)) {
      yield* sql`INSERT INTO watching_plays ${sql.insert(
        rowsFor(part, ({ content, id, key }) => ({
          ...asRow(content),
          forgotten: 0,
          id,
          locked: "",
          note: null,
          play_keys: `|${key}|`,
          source: "import",
        }))
      )}`;
      yield* sql`INSERT INTO watching_archive_plays ${sql.insert(
        rowsFor(part, ({ id, key }) => ({
          archive,
          play_id: id,
          play_key: key,
          same_as: behind.get(id) ?? null,
        }))
      )}`;
    }
    for (const { content, id } of changed) {
      yield* sql`UPDATE watching_plays SET ${sql.update(asRow(content))} WHERE id = ${id}`;
      yield* sql`UPDATE watching_archive_plays SET said = NULL WHERE play_id = ${id} AND said IS NOT NULL`;
    }
    for (const id of movedIds) {
      // Another archive's play that stood behind it stands behind what it stood behind, or shows.
      const before = own.find((row) => row.id === id)?.same_as ?? null;
      yield* sql`UPDATE watching_archive_plays SET same_as = ${before} WHERE same_as = ${id} AND archive <> ${archive}`;
    }
    for (const id of [...movedIds, ...loose.map((row) => row.id)]) {
      yield* sql`UPDATE watching_archive_plays SET same_as = ${behind.get(id) ?? null} WHERE play_id = ${id}`;
    }
    return counts;
  }).pipe(Effect.mapError(unavailable));

const lockedOf = ({ locked }: Pick<Row, "locked">) =>
  locked.split(",").filter((field) => field !== "");

/**
 * What the person changed on an archive's play, for the service's play that now stands for it.
 * What they changed on the service's own play wins. `fresh`: the service's play was not there
 * before, so a forgotten one stays forgotten; one the person could see and kept is not taken away.
 */
const carriedOver = (from: ArchiveRow, to: Row, fresh: boolean) => {
  const own = lockedOf(to);
  const theirs = lockedOf(from).filter((field) => !own.includes(field));
  const source = (field: string) => (theirs.includes(field) ? from : to);
  const { at, at_ms } = source("at");
  // An end the person moved to before the service's start leaves only the archive's start.
  const { started_at, started_ms } =
    theirs.includes("at") &&
    !own.includes("started_at") &&
    to.started_ms > at_ms
      ? from
      : source("started_at");
  return {
    at,
    at_ms,
    began: source("began").began,
    finished: source("finished").finished,
    intent: source("intent").intent,
    forgotten: fresh ? from.forgotten : to.forgotten,
    // What the person said it was, still answering to the service's own id and link.
    item: JSON.stringify(
      theirs.includes("item")
        ? {
            ...from.item,
            id: to.item.id,
            plays_in: to.item.plays_in,
            service: to.item.service,
            url: to.item.url,
          }
        : to.item
    ),
    locked: [...own, ...theirs].join(","),
    note: to.note ?? from.note,
    position_seconds: source("position_seconds").position_seconds,
    started_at,
    started_ms,
  };
};

/**
 * A service's play was kept for the first time, or went on: an archive's play of the same viewing
 * is hidden behind it, unless one of that archive is already, and what the person changed on that
 * one carries over (carriedOver). Answers whether anything carried over, so
 * the caller reads its row again.
 */
export const hideArchived = (row: Row, window: Window, fresh: boolean) =>
  Effect.gen(function* hiding() {
    const sql = yield* SqlClient.SqlClient;
    const reach = reachMs(window);
    const near =
      yield* readRows(sql`a.archive IS NOT NULL AND a.same_as IS NULL AND p.id IN (
        SELECT id FROM watching_plays WHERE at_ms BETWEEN ${row.at_ms - reach} AND ${row.at_ms + reach}
        UNION ALL SELECT play_id FROM watching_archive_plays WHERE said IS NOT NULL)
      AND a.archive NOT IN (SELECT archive FROM watching_archive_plays WHERE same_as = ${row.id})`);
    if (near.length === 0) {
      return false;
    }
    const viewers = yield* viewersKnown;
    // Each archive has its own play of it, and each is hidden.
    const archives = new Set(near.map(({ archive }) => archive));
    let carried = false;
    for (const archive of archives) {
      const theirs = near.filter((each) => each.archive === archive);
      const pairs = pairUp(
        theirs.map(asSaid),
        [row],
        (mine, other) =>
          sameViewer(mine, other, viewers) && samePlay(mine, other, window)
      );
      for (const same of theirs.filter(({ id }) => pairs.has(id))) {
        yield* sql`UPDATE watching_archive_plays SET same_as = ${row.id} WHERE play_id = ${same.id}`;
        if (changedByPerson(same)) {
          yield* sql`UPDATE watching_plays SET ${sql.update(carriedOver(same, row, fresh))} WHERE id = ${row.id}`;
          carried = true;
        }
      }
    }
    return carried;
  }).pipe(Effect.mapError(unavailable));
