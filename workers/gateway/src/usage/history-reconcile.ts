import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { Redacted } from "effect";
import { Effect, Schema } from "effect";

import { addUsageDays, usageDay, usageDayStart } from "./calendar.ts";
import { localHistory, saveReconciledPage, transaction } from "./history-db.ts";
import type { ImportRun } from "./history-db.ts";
import type { HistoryKey } from "./history-ids.ts";
import { digest } from "./history-ids.ts";
import { DAY_MS } from "./history-queries.ts";
import { readManagerDayCount, readManagerPage } from "./manager-history.ts";

const decodeClaim = Schema.decodeUnknownSync(
  Schema.Struct({
    day: Schema.String,
    through: Schema.String,
    before_ms: Schema.NullOr(Schema.Int),
    before_id: Schema.NullOr(Schema.Int),
  })
);

/** Check each completed day with events.total_count. Keep the horizon and cursor across failures. */
export const reconcileHistory = (input: {
  readonly db: DatabaseSync;
  readonly source: string;
  readonly base: string;
  readonly key: Redacted.Redacted;
  readonly idKey: HistoryKey;
  readonly days: number;
  readonly budget: number;
  readonly timeout: number;
  readonly now: number;
  readonly timeZone: string;
}) =>
  Effect.gen(function* reconcile() {
    const { base, budget, db, key, now, source, timeout, timeZone } = input;
    const sweep = digest(source, timeZone);
    const claim = randomUUID();
    const through = usageDay(now, timeZone);
    const active = yield* localHistory(() => {
      const row = db
        .prepare(`
        INSERT INTO history_reconcile(source, day, through, claim, claim_until)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET day = coalesce(day, excluded.day),
          through = coalesce(through, excluded.through), claim = excluded.claim,
          claim_until = excluded.claim_until
        WHERE (claim_until IS NULL OR claim_until <= ?) AND
          (day IS NOT NULL OR checked IS NULL OR checked <= ?)
        RETURNING day, through, before_ms, before_id
      `)
        .get(
          sweep,
          addUsageDays(through, -input.days),
          through,
          claim,
          now + (budget + 1) * timeout * 1000 + 60_000,
          now,
          now - DAY_MS
        );
      return row === undefined ? undefined : decodeClaim(row);
    });
    if (active === undefined) {
      return 0;
    }

    const ownCount = ({ from, to }: Pick<ImportRun, "from" | "to">) =>
      localHistory(
        () =>
          db
            .prepare(`SELECT count(*) AS calls FROM events
          WHERE source = ? AND at >= ? AND at < ?`)
            .get(source, from, to)?.calls
      );
    const saveCursor = (date: string, next: ImportRun["cursor"]) => {
      db.prepare(`UPDATE history_reconcile SET day = ?, before_ms = ?, before_id = ?
          WHERE source = ? AND claim = ?`).run(
        date,
        next?.ms ?? null,
        next?.id ?? null,
        sweep,
        claim
      );
    };
    const savePage = (
      date: string,
      page: Extract<
        Effect.Success<ReturnType<typeof readManagerPage>>,
        { refused: false }
      >
    ) =>
      localHistory(() =>
        transaction(db, () => {
          const added = saveReconciledPage(db, source, page.events);
          if (added > 0) {
            db.prepare(`UPDATE progress SET started = (SELECT min(at) FROM events WHERE source = ?)
              WHERE source = ?`).run(source, source);
          }
          saveCursor(date, page.next);
          return added;
        })
      );
    const run = Effect.gen(function* walkDays() {
      let { day } = active;
      let cursor =
        active.before_ms === null || active.before_id === null
          ? null
          : { ms: active.before_ms, id: active.before_id };
      let rows = 0;
      let requests = 0;
      while (day < active.through && requests < budget) {
        const bounds = {
          from: usageDayStart(day, timeZone),
          to: usageDayStart(addUsageDays(day, 1), timeZone),
        };
        if (cursor === null) {
          requests += 1;
          const count = yield* readManagerDayCount(
            base,
            key,
            bounds.from,
            bounds.to,
            timeout
          );
          if (count === null) {
            return null;
          }
          if ((yield* ownCount(bounds)) === count) {
            day = addUsageDays(day, 1);
            const next = day;
            yield* localHistory(() => {
              saveCursor(next, null);
            });
            continue;
          }
          if (requests === budget) {
            break;
          }
        }
        const pageRun: ImportRun = { ...bounds, cursor };
        requests += 1;
        const page = yield* readManagerPage(
          base,
          key,
          pageRun,
          timeout,
          input.idKey
        );
        if (page.refused) {
          return null;
        }
        cursor = page.next;
        if (cursor === null) {
          day = addUsageDays(day, 1);
        }
        rows += yield* savePage(day, page);
      }
      if (day === active.through) {
        yield* localHistory(() => {
          db.prepare(`UPDATE history_reconcile SET day = NULL, through = NULL, checked = ?
            WHERE source = ? AND claim = ?`).run(now, sweep, claim);
        });
      }
      return rows;
    });
    return yield* run.pipe(
      Effect.ensuring(
        localHistory(() => {
          db.prepare(`UPDATE history_reconcile SET claim = NULL, claim_until = NULL
        WHERE source = ? AND claim = ?`).run(sweep, claim);
        }).pipe(Effect.ignore)
      )
    );
  });
