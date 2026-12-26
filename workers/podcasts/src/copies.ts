// podcasts::episodes::copy: an episode's recording put into iii's storage. A private feed's rows hold
// no address (episode-row.ts), so its feed is read again for it, through the address in iii's
// secrets, and the episode recognised in it as a read of the feed does. The recording is asked for by
// the same fetcher as feeds are, with the same guard, and passes through a file only this worker's
// user may read. Neither its address nor a part of it is answered, logged or used in a name.
//
// A copy outlives the call that asked for it: one runs for an episode at a time, every call for it
// waits on that one and answers `working` when its wait is over. One that failed meanwhile is told to
// the next call, which starts no other. A restart cuts a copy off: the next call starts it again, and
// what was begun goes with the expired ones.
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Option,
  Redacted,
  Result,
  Schema,
  Semaphore,
} from "effect";
import { withLogger } from "evlog/effect";
import { EvlogLogger, implement } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";

import { readAddress, sameDoor } from "./addresses.ts";
import { addressOf, askHost } from "./ask-host.ts";
import { copyEpisode } from "./contracts.ts";
import type { EpisodeCopy } from "./contracts.ts";
import { CopyFailed, CopyProblem } from "./copy-errors.ts";
import * as copies from "./copy-store.ts";
import type { CopyRow } from "./copy-store.ts";
import { NoSuchEpisode } from "./episode-errors.ts";
import { listedNow, recognised } from "./episode-row.ts";
import { episodeById, knownEpisodes } from "./episode-store.ts";
import type { EpisodeRow } from "./episode-store.ts";
import type { FeedRefused } from "./errors.ts";
import { feedById } from "./feed-store.ts";
import { Fetcher } from "./fetch-feed.ts";
import type { Address } from "./fetch-feed.ts";
import { writingFor } from "./read.ts";
import { settings } from "./settings.ts";
import { canStore, erase, isThere, upload } from "./storage.ts";

const DAY_MS = 86_400_000;
/** Copies made at once; the rest wait. */
const AT_ONCE = 2;
/** Expired copies deleted at one tick, a minute apart. */
const PER_TICK = 50;
const WAIT_SECONDS = 20;

const failed = (episodeId: string) => (reason: CopyProblem, host?: string) =>
  new CopyFailed(
    host === undefined
      ? { episode_id: episodeId, reason }
      : { episode_id: episodeId, host, reason }
  );

const isCopyProblem = Schema.is(CopyProblem);

/** Why the recording could not be had, told as the copy's failure and not as the feed's. */
const asCopy =
  (episodeId: string) =>
  ({ host, reason }: FeedRefused) =>
    failed(episodeId)(isCopyProblem(reason) ? reason : "refused", host);

const Recordings = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ url: Schema.optionalKey(Schema.String) }))
);

/** Where a public episode's recording is: its feed's word, as it is kept. */
const keptRecording = ({ media }: EpisodeRow) =>
  Schema.decodeOption(Recordings)(media).pipe(
    Option.flatMap(([recording]) => Option.fromNullishOr(recording?.url))
  );

/** Where a private episode's recording is, from its feed as it is now. */
const askedRecording = (
  { feed_id: feedId, id }: EpisodeRow,
  address: Redacted.Redacted<Address>
) =>
  Effect.gen(function* findingRecording() {
    const answer = yield* askHost(address, true);
    if (Option.isNone(answer)) {
      return;
    }
    const { episodes } = answer.value.feed;
    const { writing } = yield* writingFor(feedId, true);
    const nowMs = yield* Clock.currentTimeMillis;
    // As a read of the feed tells them: an id given to another episode since is not this one.
    const { pairs } = recognised(
      episodes.map((each) => listedNow(writing, each, { fresh: false, nowMs })),
      yield* knownEpisodes(feedId)
    );
    const at = pairs.findIndex(({ same }) => same?.id === id);
    return episodes[at]?.media[0].url;
  });

/**
 * The recording's address. A sign-in written in it is its own; else the feed's goes along, and only
 * where that may go.
 */
const recordingOf = (episode: EpisodeRow) =>
  Effect.gen(function* locating() {
    const fail = failed(episode.id);
    const readable = (url: string | undefined) =>
      Option.match(readAddress(url ?? ""), {
        onNone: () => Effect.fail(fail("address_unusable")),
        onSome: Effect.succeed,
      });
    if (episode.private === 0) {
      return Redacted.make(
        yield* readable(Option.getOrUndefined(keptRecording(episode)))
      );
    }
    const feed = yield* feedById(episode.feed_id).pipe(
      Effect.mapError((error) =>
        error._tag === "NoSuchFeed"
          ? new NoSuchEpisode({ id: episode.id })
          : error
      ),
      Effect.flatMap(addressOf)
    );
    const url = yield* askedRecording(episode, feed);
    if (url === undefined) {
      return yield* fail("not_listed", episode.host);
    }
    const recording = yield* readable(url);
    const { password, url: from, username } = Redacted.value(feed);
    const takesSignIn =
      recording.username === undefined &&
      sameDoor(new URL(from), new URL(recording.url));
    return Redacted.make<Address>(
      takesSignIn ? { ...recording, password, username } : recording
    );
  });

const ENDINGS = new Map([
  ["application/ogg", "ogg"],
  ["audio/aac", "aac"],
  ["audio/flac", "flac"],
  ["audio/m4a", "m4a"],
  ["audio/mp3", "mp3"],
  ["audio/mp4", "m4a"],
  ["audio/mpeg", "mp3"],
  ["audio/ogg", "ogg"],
  ["audio/opus", "opus"],
  ["audio/wav", "wav"],
  ["audio/x-m4a", "m4a"],
  ["audio/x-wav", "wav"],
  ["video/mp4", "mp4"],
  ["video/quicktime", "mov"],
  ["video/webm", "webm"],
  ["video/x-m4v", "m4v"],
]);
const BY_ENDING = new Map([
  ["aac", "audio/aac"],
  ["flac", "audio/flac"],
  ["m4a", "audio/mp4"],
  ["m4v", "video/mp4"],
  ["mov", "video/quicktime"],
  ["mp3", "audio/mpeg"],
  ["mp4", "video/mp4"],
  ["ogg", "audio/ogg"],
  ["opus", "audio/ogg"],
  ["wav", "audio/wav"],
  ["webm", "video/webm"],
]);

/** What says nothing of a file: a host that serves any of them the same way. */
const NAMELESS = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
]);

/**
 * What a recording is, by its host's word, else by its address's ending. A list of parts
 * (mpegurl) and a web page are none.
 */
export const kindOf = (contentType: string, address: string) => {
  const said = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  const ending = nodePath.extname(new URL(address).pathname).slice(1);
  const type = NAMELESS.has(said) ? BY_ENDING.get(ending.toLowerCase()) : said;
  if (
    type === undefined ||
    type.includes("mpegurl") ||
    !/^(?:audio|video)\/[\w.+-]+$|^application\/ogg$/u.test(type)
  ) {
    return;
  }
  return { ending: ENDINGS.get(type) ?? "bin", type };
};

/** A folder of this host only the worker's user may open, gone when the copy is over. */
const FOLDER = "podcasts-copy-";
const ownFolder = Effect.acquireRelease(
  Effect.tryPromise(async () => await mkdtemp(nodePath.join(tmpdir(), FOLDER))),
  (path) =>
    Effect.promise(async () => {
      await rm(path, { force: true, recursive: true });
    })
);

/** Older than any copy takes: its worker was stopped in the middle of one. */
const LEFT_BEHIND_MS = 3 * 3_600_000;
const clearLeftBehind = (nowMs: number) =>
  Effect.gen(function* clearing() {
    const names = yield* Effect.tryPromise(async () => await readdir(tmpdir()));
    const paths = names
      .filter((name) => name.startsWith(FOLDER))
      .map((name) => nodePath.join(tmpdir(), name));
    // One that vanished or is another user's holds up none of the others.
    const cleared = yield* Effect.forEach(
      paths,
      (path) =>
        Effect.tryPromise(async () => {
          const { mtimeMs } = await stat(path);
          if (nowMs - mtimeMs > LEFT_BEHIND_MS) {
            await rm(path, { force: true, recursive: true });
          }
        }).pipe(Effect.isSuccess),
      { concurrency: 1 }
    );
    return cleared.every(Boolean);
  }).pipe(Effect.orElseSucceed(() => false));

const turns = Semaphore.makeUnsafe(AT_ONCE);

const makeCopy = (episode: EpisodeRow, onBytes: (bytes: number) => void) =>
  Effect.gen(function* copying() {
    const { id } = episode;
    const fail = failed(id);
    const fetcher = yield* Fetcher;
    const {
      bucket,
      keep_copies_days,
      largest_recording_megabytes,
      prefix,
      timeout_seconds,
    } = yield* settings.get;
    // Before the host is asked: it counts what it sends as heard by this listener.
    yield* canStore(bucket, prefix).pipe(
      Effect.mapError(() => fail("storage_unavailable"))
    );
    const isNow = yield* copies.madeOf(id);
    // Read again after that: its feed can have given it another recording while this waited its turn.
    const address = yield* recordingOf(yield* episodeById(id));
    const { url } = Redacted.value(address);
    const folder = yield* ownFolder.pipe(
      Effect.mapError(() => fail("host_disk"))
    );
    const path = nodePath.join(folder, "recording");
    const { bytes, contentType, sha256 } = yield* fetcher
      .save(
        address,
        path,
        {
          mostBytes: largest_recording_megabytes * 1e6,
          seconds: timeout_seconds,
        },
        onBytes
      )
      .pipe(
        Effect.mapError((error) =>
          error._tag === "DiskRefused" ? fail("host_disk") : asCopy(id)(error)
        )
      );
    const kind = kindOf(contentType, url);
    if (kind === undefined || bytes === 0) {
      return yield* fail("not_a_recording");
    }
    const row: CopyRow = {
      bucket,
      bytes,
      content_type: kind.type,
      episode_id: id,
      expires_ms: (yield* Clock.currentTimeMillis) + DAY_MS,
      feed_id: episode.feed_id,
      made_of: isNow,
      // A key of its own, so deleting an older copy can never hit this one.
      object_key: `${prefix}${id}/${randomUUID()}.${kind.ending}`,
      sha256,
      stored: 0,
    };
    // Its feed can have been deleted while it came.
    const gone = new NoSuchEpisode({ id });
    if (!(yield* copies.beginCopy(row))) {
      return yield* gone;
    }
    yield* upload({ bucket, key: row.object_key }, path, kind.type).pipe(
      Effect.mapError(() => fail("storage_unavailable"))
    );
    const expiresMs =
      (yield* Clock.currentTimeMillis) + keep_copies_days * DAY_MS;
    if (!(yield* copies.settleCopy(row, expiresMs))) {
      return yield* gone;
    }
    (yield* EvlogLogger).set({ podcasts: { bytes } });
    return { ...row, expires_ms: expiresMs };
  }).pipe(
    Effect.tapError((failure) =>
      Effect.gen(function* sayingWhy() {
        const reason = "reason" in failure ? failure.reason : failure._tag;
        (yield* EvlogLogger).set({ podcasts: { not_copied: reason } });
      })
    ),
    Effect.scoped,
    turns.withPermits(1)
  );

type Made = Effect.Success<ReturnType<typeof makeCopy>>;
type NotMade = Effect.Error<ReturnType<typeof makeCopy>>;

interface Job {
  bytes: number;
  readonly done: Deferred.Deferred<Made, NotMade>;
}
const jobs = new Map<string, Job>();

/** How long a failure nobody waited for is kept to be told. */
const UNTOLD_MS = 10 * 60_000;
const untold = new Map<
  string,
  { readonly atMs: number; readonly failure: NotMade }
>();

/** A failure of the copy asked for before, told once. */
const toldNow = (id: string, nowMs: number) => {
  const found = untold.get(id);
  untold.delete(id);
  return found !== undefined && nowMs - found.atMs < UNTOLD_MS
    ? found.failure
    : undefined;
};

/** Starts the one copy of an episode, which runs on after the call that asked for it answered. */
const start = (episode: EpisodeRow) =>
  Effect.gen(function* starting() {
    const { id } = episode;
    const job: Job = { bytes: 0, done: yield* Deferred.make<Made, NotMade>() };
    jobs.set(id, job);
    const run = makeCopy(episode, (bytes) => {
      job.bytes = bytes;
    }).pipe(
      Effect.tapError((failure) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((atMs) => untold.set(id, { atMs, failure }))
        )
      ),
      withLogger("podcasts::episodes::copy#copy", {
        fields: { podcasts: { episode: id } },
      }),
      Effect.exit,
      Effect.tap(() => Effect.sync(() => jobs.delete(id))),
      Effect.flatMap((exit) => Deferred.done(job.done, exit))
    );
    yield* Effect.forkDetach(run);
    return job;
  });

const answered = (row: CopyRow): typeof EpisodeCopy.Type => ({
  bytes: row.bytes,
  content_type: row.content_type,
  expires_at: new Date(row.expires_ms).toISOString(),
  file: { bucket: row.bucket, key: row.object_key },
  sha256: row.sha256,
  status: "done",
});

/** The copy there is, kept from now on as long as a new one, when its file is still there. */
const standing = (id: string) =>
  Effect.gen(function* lookingForCopy() {
    const row = yield* copies.copyOf(id, yield* copies.madeOf(id));
    if (row === undefined) {
      return;
    }
    // Storage that does not answer says nothing of the file: it is no reason to copy it again.
    const there = yield* isThere({
      bucket: row.bucket,
      key: row.object_key,
    }).pipe(Effect.mapError(() => failed(id)("storage_unavailable")));
    const { keep_copies_days: days } = yield* settings.get;
    const expiresMs = (yield* Clock.currentTimeMillis) + days * DAY_MS;
    return there && (yield* copies.keepUntil(row.object_key, expiresMs))
      ? { ...row, expires_ms: expiresMs }
      : undefined;
  });

export const copyEpisodeLive = implement(
  copyEpisode,
  ({ id, wait_seconds: seconds = WAIT_SECONDS }) =>
    Effect.gen(function* copyHandler() {
      const log = yield* EvlogLogger;
      log.set({ podcasts: { episode: id } });
      const episode = yield* episodeById(id);
      if (!jobs.has(id)) {
        const failure = toldNow(id, yield* Clock.currentTimeMillis);
        if (failure !== undefined) {
          log.set({ podcasts: { failed_before: true } });
          return yield* Effect.fail(failure);
        }
        const there = yield* standing(id);
        if (there !== undefined) {
          log.set({ podcasts: { copied_before: true } });
          return answered(there);
        }
      }
      // Another call may have started it while storage was asked.
      const job = jobs.get(id) ?? (yield* start(episode));
      const waited = yield* Deferred.await(job.done).pipe(
        Effect.tapError(() => Effect.sync(() => untold.delete(id))),
        Effect.timeoutOption(Duration.seconds(seconds))
      );
      return Option.isSome(waited)
        ? answered(waited.value)
        : { bytes: job.bytes, status: "working" as const };
    })
);

/** Deletes one file whose time is over, unless somebody asked for it again just now. */
const drop = (row: CopyRow) =>
  Effect.gen(function* dropping() {
    const nowMs = yield* Clock.currentTimeMillis;
    if (!(yield* copies.claimExpired(row.object_key, nowMs))) {
      return "asked_again" as const;
    }
    return yield* erase({ bucket: row.bucket, key: row.object_key }).pipe(
      Effect.andThen(copies.forgetCopy(row.object_key)),
      Effect.as("deleted" as const),
      Effect.catchTag("NotStored", () =>
        copies
          .notDeleted(row.object_key, nowMs)
          .pipe(Effect.as("not_deleted" as const))
      )
    );
  });

/**
 * Deletes the copies whose time is over and those of deleted feeds, apart from the reading of feeds,
 * which a storage that hangs must not hold up. One that cannot be deleted is tried again after the
 * others.
 */
export const dropCopies = schedule(
  {
    cron: Result.getOrThrow(cronForInterval("1 minute")),
    description: "Deletes the copies of podcast episodes whose time is over.",
    id: "podcasts::drop-copies",
  },
  () =>
    Effect.gen(function* droppingCopies() {
      const nowMs = yield* Clock.currentTimeMillis;
      const expired = yield* copies.expiredCopies(nowMs, PER_TICK);
      const done = yield* Effect.forEach(
        // A file still on its way up would come after its line was forgotten: at the next look.
        expired.filter(({ episode_id: id }) => !jobs.has(id)),
        (row) => drop(row),
        { concurrency: 5 }
      );
      const isCleared = yield* clearLeftBehind(nowMs);
      (yield* EvlogLogger).set({
        podcasts: {
          deleted: done.filter((each) => each === "deleted").length,
          left_behind_cleared: isCleared,
          not_deleted: done.filter((each) => each === "not_deleted").length,
        },
      });
    }).pipe(Effect.orDie)
);
