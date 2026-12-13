// reader::read: find or start the read for a link, wait as long as the caller allows, and answer
// with the part of the text that was asked for, or with what the reader is doing.
import { Deferred, Duration, Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { read, ReadFailed } from "./contracts.ts";
import type { Done, Working } from "./contracts.ts";
import { parseLink, readingId, route, subjectOf } from "./link.ts";
import { slice } from "./reading.ts";
import type { Kept } from "./reading.ts";
import { Readings } from "./readings.ts";
import type { Running } from "./readings.ts";
import { onLogs } from "./redact.ts";
import { readingSession } from "./session.ts";
import { settings } from "./settings.ts";
import type { ReaderSettings } from "./settings.ts";
import { keepHours, stillGood, Store } from "./store.ts";
import { KIND_OF_WAY, limitOf, readLink } from "./ways.ts";

// A read that ended this recently is fresh enough for a caller that asks for a fresh one: a
// caller polling with `fresh: true` must not restart the read it is waiting for.
const FRESH = Duration.minutes(1);

// A media worker from before it kept yt-dlp's words out of this warning put them in brackets, and
// both it and the reader keep a transcript for up to a year: the brackets are left out wherever a
// read is answered, kept or new.
const CAPTIONS_UNFETCHED =
  /^(?<said>.*It lists captions, and they could not be fetched) \(.*\)\.(?<rest>.*)$/su;

/** A warning as the reader says it: without what a tool once put in brackets. */
const ownWords = (warning: string): string => {
  const groups = CAPTIONS_UNFETCHED.exec(warning)?.groups;
  return groups === undefined ? warning : `${groups.said}.${groups.rest}`;
};

const done = (
  kept: Kept,
  input: typeof read.input.Type,
  id: string,
  cached: boolean,
  current: ReaderSettings
): Done => {
  const { reading } = kept;
  const whole =
    input.timestamps === true && reading.timedText !== null
      ? reading.timedText
      : reading.text;
  const offset = Math.min(input.offset ?? 0, whole.length);
  const part = slice(whole, offset, input.max_chars ?? current.maxChars);
  const answer: Done = {
    author: reading.author,
    cached,
    complete: reading.complete,
    description: reading.description,
    duration_seconds: reading.durationSeconds,
    id,
    kind: reading.kind,
    language: reading.language,
    link: input.link,
    next_offset: part.nextOffset,
    notes: reading.notes,
    offset,
    paywalled: reading.paywalled,
    published: reading.published,
    read_at: kept.readAt,
    site: reading.site,
    status: "done",
    steps: kept.steps,
    text: part.text,
    title: reading.title,
    total_chars: whole.length,
    url: reading.url,
    warnings: reading.warnings.map(ownWords),
  };
  // The addresses the link led through, where the reader followed them.
  if (reading.redirects === undefined) {
    return answer;
  }
  return { ...answer, redirect_chain: reading.redirects };
};

const working = (running: Running, link: string): Working => {
  const { progress } = running;
  return {
    elapsed_seconds: Math.round((Date.now() - running.startedAt) / 100) / 10,
    expected_seconds:
      progress.expectedEnd === null
        ? null
        : Math.max(1, Math.round((progress.expectedEnd - Date.now()) / 1000)),
    hint: "Still reading. Call reader::read again now with the same link: it waits for this same read and returns the text when it is there. Do not pass fresh.",
    id: running.id,
    kind: progress.kind,
    link,
    stage: progress.stage,
    status: "working",
    steps: [...progress.steps],
  };
};

/** The fields of an answer that go on the invocation's wide event. */
const summary = (answer: Done) => ({
  cached: answer.cached,
  chars: answer.text.length,
  complete: answer.complete,
  kind: answer.kind,
  status: "done",
  total_chars: answer.total_chars,
  url: onLogs(answer.url),
});

export const readLive = implement(read, (input) =>
  Effect.gen(function* readHandler() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const readings = yield* Readings;
    const store = yield* Store;

    const given = parseLink(input.link);
    if (given === undefined) {
      return yield* new ReadFailed({
        link: input.link,
        message:
          "This is not a web link. The reader takes one http(s) address; it does not search.",
        reason: "not_a_link",
        steps: [],
      });
    }
    // Nothing is fetched or looked up here: the answer must come within the caller's wait.
    const to = route(given, current.mediaSites);
    const id = readingId(subjectOf(to));
    const fresh = input.fresh === true;
    log.set({ reader: { fresh, id, link: onLogs(input.link), way: to.way } });

    if (fresh) {
      // A failure is tried again only once it is this old: a caller looping on fresh must not
      // start a browser or a transcript job on every call.
      yield* readings.forget(
        id,
        FRESH,
        Duration.seconds(current.retryFailedSeconds)
      );
    }
    let found = Option.getOrUndefined(yield* readings.find(id));
    let started = false;
    if (found === undefined) {
      const kept = fresh
        ? undefined
        : Option.getOrUndefined(yield* store.get(id));
      if (kept !== undefined && stillGood(kept, current)) {
        const answer = done(kept, input, id, true, current);
        log.set({ reader: summary(answer) });
        return answer;
      }
      ({ running: found, started } = yield* readings.start({
        id,
        keep: (finished) =>
          keepHours(finished.reading.kind, current) > 0
            ? store.put(id, finished)
            : Effect.void,
        kind: KIND_OF_WAY[to.way],
        limit: limitOf(to, current),
        link: input.link,
        way: to.way,
        work: readLink(given, fresh),
      }));
    }
    const running = found;
    const endedBefore = Deferred.isDoneUnsafe(running.result);
    if (!endedBefore) {
      // This call asked for a read that is under way: it is part of that read's session.
      yield* readingSession.set(id, {
        reader: { link: onLogs(input.link), way: to.way },
      });
      yield* readingSession.add(id, { reader: { calls: 1 } });
    }
    const waited = yield* Deferred.await(running.result).pipe(
      Effect.mapError(
        ({ message, reason, steps }) =>
          new ReadFailed({
            link: input.link,
            message,
            reason,
            steps: [...steps],
          })
      ),
      Effect.tapError((failure) =>
        Effect.sync(() => {
          log.set({
            reader: {
              remembered: endedBefore,
              started,
              status: "failed",
              steps: failure.steps,
            },
          });
        })
      ),
      Effect.timeoutOption(
        Duration.seconds(input.wait_seconds ?? current.waitSeconds)
      )
    );
    if (Option.isNone(waited)) {
      const answer = working(running, input.link);
      log.set({
        reader: {
          kind: answer.kind,
          stage: answer.stage,
          started,
          status: "working",
        },
      });
      return answer;
    }
    const answer = done(waited.value, input, id, endedBefore, current);
    log.set({ reader: { ...summary(answer), started, steps: answer.steps } });
    return answer;
  })
);
