// Received files do not stay in storage: every hour, on iii's cron, the hub deletes what
// messages::attachments::get put under `attachments/` in its bucket more than attachmentHours ago.
// Nothing else in the bucket is touched. A file fetched again is put there again, and its time
// starts over.
import { Clock, Effect, Option, Result } from "effect";
import { call } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";
import { deleteObject, listObjects } from "iii-effect-adapters/storage";

import manifest from "../package.json" with { type: "json" };
import { Buckets } from "./environment.ts";
import { ATTACHMENTS } from "./files.ts";
import { Refused } from "./model.ts";
import { note } from "./route.ts";
import { settings } from "./settings.ts";
import { refusedBy } from "./storage.ts";

const HOUR = 3_600_000;
const PAGE = 1000;
/** Deletes in flight at once, within one page. */
const AT_ONCE = 8;

/** One page of what is under `attachments/`, from `cursor` on. */
const pageOf = (bucket: string, cursor: string | null) =>
  call(listObjects, { bucket, cursor, limit: PAGE, prefix: ATTACHMENTS }).pipe(
    Effect.mapError(refusedBy)
  );

/** What became of one expired file. */
type Outcome = "deleted" | "gone" | "failed";

/**
 * Deletes the received files older than attachmentHours, a page at a time, and says how many went
 * and how many could not be deleted. A page that cannot be listed fails the run, which the next
 * hour runs again; a single delete that fails is counted, and the rest go on.
 */
export const sweepAttachments = Effect.gen(function* sweeping() {
  const { attachments } = yield* Buckets;
  if (Option.isNone(attachments)) {
    yield* note({ swept: false });
    return;
  }
  const bucket = attachments.value;
  const { attachmentHours } = yield* settings.get;
  const oldest = (yield* Clock.currentTimeMillis) - attachmentHours * HOUR;
  // Counts only: a page's keys are let go once the page is done.
  const tally = { deleted: 0, failed: 0, gone: 0 };
  let cursor: string | null = null;
  do {
    const page: typeof listObjects.output.Type = yield* pageOf(bucket, cursor);
    const expired = page.objects.filter(
      (each) =>
        each.key.startsWith(ATTACHMENTS) &&
        Date.parse(each.last_modified) < oldest
    );
    const outcomes = yield* Effect.forEach(
      expired,
      ({ key }) =>
        call(deleteObject, { bucket, key }).pipe(
          Effect.map(({ deleted }): Outcome => (deleted ? "deleted" : "gone")),
          Effect.orElseSucceed((): Outcome => "failed")
        ),
      { concurrency: AT_ONCE }
    );
    for (const outcome of outcomes) {
      tally[outcome] += 1;
    }
    cursor = page.next_cursor ?? null;
  } while (cursor !== null);
  yield* note({ ...tally, swept: true });
});

/** The sweep, every hour on iii's cron; calling its function with `{}` runs it now. */
export const sweep = schedule(
  {
    cron: Result.getOrThrow(cronForInterval("1 hour")),
    description:
      "Deletes the files messages::attachments::get put into storage more than attachmentHours ago, and nothing else.",
    error: Refused,
    id: `${manifest.name}::attachments::sweep`,
    // A look by hand is offered (its description says so) and harmless: it runs early what the
    // schedule would run anyway.
    manual: "allow",
  },
  () => sweepAttachments
);
