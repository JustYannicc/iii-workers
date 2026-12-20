import { Clock, Effect, Layer, Queue, Stream } from "effect";

import { needsTitle, titleOne, WakeTitles } from "./enrichment.ts";
import { settings } from "./settings.ts";
import { listRefs } from "./store-state.ts";
import { generateTitle } from "./titles.ts";

// Unnamed records form the durable backlog. Run one generation at a time.
export const fillTitles = Effect.gen(function* fillTitles() {
  const { titleModel, titleOlderNotes } = yield* settings.get;
  const now = yield* Clock.currentTimeMillis;
  if (!titleModel.trim()) {
    return;
  }
  const retryKey = JSON.stringify([titleModel, titleOlderNotes]);
  const records = yield* listRefs;
  const pending = records
    .filter(
      (record) =>
        needsTitle(record, now, retryKey) &&
        (record.titleEnabledAtSave === true || titleOlderNotes)
    )
    .toSorted((a, b) => b.createdAt - a.createdAt);
  for (const record of pending) {
    const current = yield* settings.get;
    if (
      current.titleModel !== titleModel ||
      current.titleOlderNotes !== titleOlderNotes
    ) {
      return;
    }
    yield* titleOne(
      record,
      (context) =>
        generateTitle(titleModel, context).pipe(Effect.timeout("45 seconds")),
      () =>
        settings.get.pipe(
          Effect.map(
            (latest) =>
              latest.titleModel === titleModel &&
              (record.titleEnabledAtSave === true || latest.titleOlderNotes)
          )
        ),
      retryKey
    ).pipe(
      Effect.catch(() => Effect.logWarning("A capture title is still pending."))
    );
  }
});

export const titleWorker = Layer.effect(
  WakeTitles,
  Effect.gen(function* startTitles() {
    const queue = yield* Queue.dropping<boolean>(1);
    const wake = Queue.offer(queue, true).pipe(Effect.asVoid);
    yield* settings.changes.pipe(
      Stream.runForEach(() => wake),
      Effect.forkScoped
    );
    yield* Queue.take(queue).pipe(
      Effect.timeoutOption("15 minutes"),
      Effect.andThen(
        fillTitles.pipe(
          Effect.catchCause(() =>
            Effect.logWarning("Could not finish the capture title pass.")
          )
        )
      ),
      Effect.forever,
      Effect.forkScoped
    );
    return wake;
  })
);
