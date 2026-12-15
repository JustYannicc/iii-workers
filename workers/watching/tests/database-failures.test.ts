// A failure of the history's database says what kind it was and nothing the database said: a
// database's message can hold the statement and the values of the row it refused, and a row that
// does not read as a play is quoted in its schema error. The reason reaches the caller and the
// wide event, so neither may carry them.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { call } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { test } from "vitest";

import { listHistory, record } from "../src/contracts.ts";
import type { Item } from "../src/contracts.ts";
import { unavailable } from "../src/store.ts";
import { withWatching } from "../src/testing.ts";

/** Something of the person's that a failure must not repeat. */
const THEIRS = "A Title Only The Person Watched";

const film: Item = {
  id: "101",
  kind: "movie",
  plays_in: "Plex on a home server",
  service: "plex",
  title: "A Film",
  url: "https://app.plex.tv/desktop",
};

test("a row that does not read as a play fails the read without quoting the row", async () => {
  const { events, run } = withWatching();
  const result = await run(
    Effect.gen(function* unreadable() {
      yield* call(record, {
        at: "2026-12-11T20:00:00Z",
        item: film,
        key: "session-1",
        position_seconds: 60,
      });
      // The row's item, written as no play's item is: its title where a string should be is
      // an object holding the person's own words.
      yield* Effect.gen(function* spoil() {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE watching_plays SET item = ${JSON.stringify({
          ...film,
          title: { said: THEIRS },
        })}`;
      }).pipe(Effect.provide(sqlClient({})));
      return yield* call(listHistory, {});
    })
  );
  assert.equal(result._tag, "Failure", JSON.stringify(result));
  const said = JSON.stringify(result);
  assert.match(said, /HistoryUnavailable/u);
  assert.match(said, /does not read as a play/u);
  assert.equal(said.includes(THEIRS), false);
  assert.equal(JSON.stringify(events).includes(THEIRS), false);
});

test("a statement the database refuses is said by its kind, never by the database's words", () => {
  const refused = new SqlError.SqlError({
    reason: new SqlError.UnknownError({
      cause: undefined,
      message: `duplicate key value violates unique constraint; Key (item_id)=(${THEIRS}) already exists. INSERT INTO watching_plays VALUES ('${THEIRS}')`,
      operation: "database::execute",
    }),
  });
  const failure = unavailable(refused);
  assert.equal(failure.reason.includes(THEIRS), false);
  assert.equal(failure.message.includes(THEIRS), false);
  assert.match(failure.reason, /UnknownError/u);
});
