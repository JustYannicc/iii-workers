// The copies a declaration moved to another name leave behind under the old one: remembered on
// the copy's record (leaving) until connect has deleted each, while it still holds what connect
// wrote, or found someone else wrote over it, which it forgets without deleting.
import { Effect, Option } from "effect";

import { copies, leftOf, sameName } from "./declared-copy-records.ts";
import type { Copy, Leftover } from "./declared-copy-records.ts";
import { holdsOurs } from "./delivery-secrets.ts";
import { TokenStore } from "./token-store.ts";

/**
 * Records a copy just written and read back. Every copy under a name it moved away from, the one
 * just left when connect wrote it and any still left from moves before, is remembered until it is
 * gone, and let go of only now; never one under the name the copy is now.
 */
export const keep = Effect.fn("connect.declared.keep")(function* keep(
  record: Copy,
  before: Option.Option<Copy>,
  movedOurs: boolean
) {
  const earlier = Option.isSome(before) ? leftOf(before.value) : [];
  const just =
    movedOurs && Option.isSome(before)
      ? [{ secret: before.value.secret, written: before.value.written }]
      : [];
  const leaving = [...earlier, ...just].filter(
    (left) => !sameName(left.secret, record.secret)
  );
  const kept: Copy = leaving.length === 0 ? record : { ...record, leaving };
  yield* copies.set(record.key, kept);
  // Written only from an accepted entry, so only while a file reads.
  if (leaving.length > 0) {
    yield* letGo(kept);
  }
});

/** Deletes one copy left behind while it holds what connect wrote: whether it is gone. */
const deleteLeft = Effect.fn("connect.declared.deleteLeft")(
  function* deleteLeft(left: Leftover) {
    // A read that fails says nothing: the old copy is kept and tried again, never forgotten.
    const read = yield* holdsOurs(left).pipe(
      Effect.map(Option.some),
      Effect.catchTag("TokenStoreFailed", () => Effect.succeed(Option.none()))
    );
    if (Option.isNone(read)) {
      return false;
    }
    return Option.isNone(read.value)
      ? true
      : yield* (yield* TokenStore).remove(left.secret).pipe(
          Effect.as(true),
          Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false))
        );
  }
);

/**
 * Deletes each copy left under a name the declaration moved away from, while it holds what connect
 * wrote there, and forgets each once that is done; a delete that fails keeps it remembered until
 * one succeeds, tried again at each check while the file reads. One someone else has written over
 * since is forgotten, not deleted.
 */
export const letGo = Effect.fn("connect.declared.letGo")(function* letGo(
  record: Copy
) {
  const remaining: Leftover[] = [];
  for (const left of leftOf(record)) {
    if (!(yield* deleteLeft(left))) {
      remaining.push(left);
    }
  }
  const { left: _left, leaving: _leaving, ...rest } = record;
  yield* copies.set(
    record.key,
    remaining.length === 0 ? rest : { ...rest, leaving: remaining }
  );
  if (remaining.length > 0) {
    yield* Effect.logWarning(
      `a moved declared copy of ${record.service} is not deleted yet`
    );
  }
});
