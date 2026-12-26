// podcasts::episodes::copy: a paid episode is played from a copy in iii's storage, and the address
// that is the person's key to it turns up in nothing the worker says, keeps or names.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Effect, Result } from "effect";
import { call } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { unshownFields } from "person-approval/testing";
import { afterAll, beforeAll, test } from "vitest";

import {
  add,
  copiedEpisode,
  copyEpisode,
  CopyFailed,
  describeCopyEpisode,
  follow,
  listEpisodes,
  NoSuchEpisode,
  NotThatEpisode,
  remove,
} from "../src/contracts.ts";
import { dropCopies } from "../src/copies.ts";
import {
  claimExpired,
  expiredCopies,
  keepUntil,
  notDeleted,
} from "../src/copy-store.ts";
import { kindOf } from "../src/recording-kind.ts";
import { day, podcastHost, podcasts, rss, storageHost } from "./harness.ts";

const KEY = "k3y9f8e7d6c5b4a3f2e1";
const FILE_KEY = "f1l3k3y0a9b8c7d6e5f4";
const PASSWORD = "correct-horse-7";
const SOUND = "not really an mp3, and good enough";
const MP3 = { "content-type": "audio/mpeg" };

// A temporary folder of this file's own, so what is left in it is this file's.
const temporary = { before: process.env.TMPDIR, path: "" };
beforeAll(async () => {
  temporary.path = await mkdtemp(nodePath.join(tmpdir(), "copies-test-"));
  process.env.TMPDIR = temporary.path;
});
afterAll(async () => {
  process.env.TMPDIR = temporary.before;
  await rm(temporary.path, { force: true, recursive: true });
});

/** The folders recordings pass through. The database's stand-in keeps one here too. */
const folders = async () => {
  const names = await readdir(temporary.path);
  return names.filter((name) => name.startsWith("podcasts-copy-"));
};

type Settled = Parameters<typeof podcasts>[0];

/** A followed private show with one episode, its host, and storage. */
const members = async (settled: Settled = {}) => {
  const host = await podcastHost();
  const storage = await storageHost();
  const worker = podcasts(settled, { storage: storage.intercept });
  const file = `/files/one.mp3?token=${FILE_KEY}`;
  const feed = `/rss/${KEY}`;
  const lists = (guids: readonly string[]) => {
    const items = guids.map((guid) => ({ audio: host.at(file), guid }));
    host.pages.set(feed, { body: rss(items, { title: "Members Only" }) });
  };
  lists(["one"]);
  host.pages.set(file, { body: SOUND, headers: MP3 });
  const added = Result.getOrThrow(
    await worker.run(
      Effect.gen(function* adding() {
        const { id: feedId } = yield* call(add, {
          address: host.at(feed),
          password: PASSWORD,
          username: "listener",
        });
        const { episodes } = yield* call(listEpisodes, {});
        return { feedId, id: episodes[0]?.id ?? "" };
      })
    )
  );
  const named = {
    id: added.id,
    private_now: true,
    show_now: "Members Only",
    title_now: "one",
  };
  const copy = async () => await worker.run(call(copyEpisode, named));
  const look = async () =>
    Result.getOrThrow(
      await worker.run(call(copiedEpisode, { id: added.id, wait_seconds: 0 }))
    );
  const rows = () =>
    worker.database
      .prepare("SELECT * FROM podcasts_copies ORDER BY expires_ms")
      .all();
  return {
    ...added,
    copy,
    feed,
    file,
    host,
    lists,
    look,
    named,
    rows,
    storage,
    worker,
  };
};

const reasonOf = (
  result: Awaited<ReturnType<Awaited<ReturnType<typeof members>>["copy"]>>
) =>
  Result.isFailure(result) && result.failure instanceof CopyFailed
    ? result.failure.reason
    : JSON.stringify(result);

test("a private episode is played from a copy, and its key is in nothing said, kept or named", async () => {
  const { copy, id, storage, worker } = await members();
  const result = Result.getOrThrow(await copy());
  assert.ok(result.status === "done");
  const { bucket, key } = result.file;
  assert.equal(bucket, "media");
  assert.match(key, new RegExp(`^podcasts/${id}/[0-9a-f-]{36}\\.mp3$`, "u"));
  assert.equal(result.content_type, "audio/mpeg");
  assert.equal(result.sha256, createHash("sha256").update(SOUND).digest("hex"));
  assert.deepEqual(storage.files.get(`media/${key}`), {
    bytes: SOUND,
    type: "audio/mpeg",
  });
  const said = JSON.stringify([
    result,
    worker.events,
    [...storage.files.keys()],
    worker.database.prepare("SELECT * FROM podcasts_copies").all(),
  ]);
  for (const secret of [KEY, FILE_KEY, PASSWORD, "one.mp3"]) {
    assert.equal(said.includes(secret), false, `it says ${secret}`);
  }
});

test("a copy that is there is not made again, and one storage lost is", async () => {
  const { copy, file, host, storage } = await members();
  const asks = () => host.asked.filter(({ path }) => path === file).length;
  await copy();
  await copy();
  assert.equal(asks(), 1);
  storage.files.clear();
  Result.getOrThrow(await copy());
  assert.equal(asks(), 2);
  assert.equal(storage.files.size, 1);
});

test("two calls at once make one copy", async () => {
  const { file, host, named, worker } = await members();
  const both = await worker.run(
    Effect.all([call(copyEpisode, named), call(copyEpisode, named)], {
      concurrency: "unbounded",
    })
  );
  assert.deepEqual(
    Result.getOrThrow(both).map(({ status }) => status),
    ["done", "done"]
  );
  assert.equal(host.asked.filter(({ path }) => path === file).length, 1);
});

test("the sign-in goes to the feed's own host, and to no other the recording is on", async () => {
  const { copy, feed, file, host, worker } = await members();
  const elsewhere = await podcastHost();
  await copy();
  const own = host.asked.find(({ path }) => path === file);
  assert.match(own?.headers.authorization ?? "", /^Basic /u);

  elsewhere.pages.set("/two.mp3", { body: SOUND, headers: MP3 });
  host.pages.set(feed, {
    body: rss([{ audio: elsewhere.at("/two.mp3"), guid: "one" }]),
  });
  worker.database.exec("DELETE FROM podcasts_copies");
  Result.getOrThrow(await copy());
  assert.equal(elsewhere.asked.length, 1);
  assert.equal(elsewhere.asked[0]?.headers.authorization, undefined);
});

test("what is no recording, too large, gone or no longer listed is said, and leaves nothing behind", async () => {
  const { copy, file, host, lists, storage, worker } = await members();
  const page = { body: "<html>", headers: { "content-type": "text/html" } };
  const large = { body: "x".repeat(1_100_000), headers: MP3 };
  const reasons: string[] = [];
  for (const answer of [page, large, { status: 404 }, { status: 403 }]) {
    host.pages.set(file, answer);
    // oxlint-disable-next-line eslint/no-await-in-loop -- one answer after the other
    reasons.push(reasonOf(await copy()));
  }
  lists(["another"]);
  // The recording's own address would still name it, so that is another one too.
  host.pages.set(`/rss/${KEY}`, {
    body: rss([{ audio: host.at("/files/another.mp3"), guid: "another" }]),
  });
  reasons.push(reasonOf(await copy()));
  assert.deepEqual(reasons, [
    "not_a_recording",
    "too_large",
    "not_found",
    "sign_in_refused",
    "not_listed",
  ]);
  assert.equal(storage.files.size, 0);
  assert.deepEqual(
    worker.database.prepare("SELECT * FROM podcasts_copies").all(),
    []
  );
  assert.deepEqual(await folders(), []);
});

test("storage that does not take it is said, and what was begun is deleted later", async () => {
  const { copy, storage, worker } = await members();
  storage.trouble.taking = true;
  assert.equal(reasonOf(await copy()), "storage_unavailable");
  worker.database.exec("UPDATE podcasts_copies SET expires_ms = 1");
  await worker.run(fire(dropCopies));
  assert.deepEqual(
    worker.database.prepare("SELECT * FROM podcasts_copies").all(),
    []
  );
});

test("a copy goes when its time is over or its feed is deleted, and a failed deletion is tried again", async () => {
  const { copy, feedId, storage, worker } = await members();
  Result.getOrThrow(await copy());
  await worker.run(fire(dropCopies));
  assert.equal(storage.files.size, 1);
  worker.database.exec("UPDATE podcasts_copies SET expires_ms = 1");
  await worker.run(fire(dropCopies));
  assert.equal(storage.files.size, 0);

  Result.getOrThrow(await copy());
  storage.trouble.deleting = true;
  Result.getOrThrow(
    await worker.run(call(remove, { id: feedId, title: "Members Only" }))
  );
  await worker.run(fire(dropCopies));
  assert.equal(storage.files.size, 1);
  storage.trouble.deleting = false;
  await worker.run(fire(dropCopies));
  assert.equal(storage.files.size, 0);
});

test("a public episode is copied from the address its feed gave, without reading the feed again", async () => {
  const host = await podcastHost();
  const storage = await storageHost();
  const { run } = podcasts({}, { storage: storage.intercept });
  host.pages.set("/open", {
    body: rss([{ audio: host.at("/files/one.m4a"), guid: "one" }]),
  });
  host.pages.set("/files/one.m4a", {
    body: SOUND,
    headers: { "content-type": "application/octet-stream" },
  });
  const result = Result.getOrThrow(
    await run(
      Effect.gen(function* copying() {
        yield* call(follow, { address: host.at("/open"), public: true });
        const { episodes } = yield* call(listEpisodes, {});
        return yield* call(copyEpisode, {
          id: episodes[0]?.id ?? "",
          private_now: false,
          show_now: "Night Trains",
          title_now: "one",
        });
      })
    )
  );
  assert.ok(result.status === "done");
  assert.equal(result.content_type, "audio/mp4");
  assert.equal(host.asked.filter(({ path }) => path === "/open").length, 1);
});

test("a recording is known by its host's word, else by its ending, and a list of parts is none", () => {
  const at = "https://cdn.example.com/a/one.mp3?token=1";
  assert.deepEqual(kindOf("Audio/MPEG; charset=x", at), {
    ending: "mp3",
    type: "audio/mpeg",
  });
  assert.deepEqual(kindOf("", at), { ending: "mp3", type: "audio/mpeg" });
  assert.equal(kindOf("audio/mpegurl", at), undefined);
  assert.equal(kindOf("text/html", at), undefined);
  assert.equal(kindOf("", "https://cdn.example.com/listen"), undefined);
});

test("an episode whose id or script another one has now is not taken for it", async () => {
  const { copy, feed, host, storage } = await members();
  // The same id, given to the next day's episode.
  host.pages.set("/files/tuesday.mp3", { body: "tuesday", headers: MP3 });
  host.pages.set(feed, {
    body: rss([
      {
        at: day(2),
        audio: host.at("/files/tuesday.mp3"),
        guid: "one",
        title: "Tuesday",
      },
    ]),
  });
  assert.equal(reasonOf(await copy()), "not_listed");
  // One script that plays them all, and a feed that lists only its newest.
  host.pages.set(feed, {
    body: rss([
      {
        at: day(3),
        audio: host.at("/files/one.mp3?id=3"),
        guid: "three",
        title: "Wednesday",
      },
    ]),
  });
  assert.equal(reasonOf(await copy()), "not_listed");
  assert.equal(storage.files.size, 0);
});

test("one yes is enough: a copy is followed to its end, or to why it failed, without asking for it again", async () => {
  const { file, host, look, named, storage, worker } = await members();
  assert.deepEqual(await look(), { status: "none" });
  assert.equal(host.asked.length, 1);
  const asks = () => host.asked.filter(({ path }) => path === file).length;
  host.pages.set(file, { status: 404 });
  const { id } = named;
  const [begun, failed] = Result.getOrThrow(
    await worker.run(
      Effect.all([
        call(copyEpisode, { ...named, wait_seconds: 0 }),
        call(copiedEpisode, { id }),
      ])
    )
  );
  assert.equal(begun.status, "working");
  assert.ok(failed.status === "failed", JSON.stringify(failed));
  assert.equal(failed.reason, "not_found");
  assert.doesNotMatch(failed.message, new RegExp(`${KEY}|${FILE_KEY}`, "u"));
  // Looking again says the same and starts nothing.
  assert.deepEqual(await look(), failed);
  assert.equal(asks(), 1);
  // Asked for once more, it is tried again, and the old failure is no answer to that.
  host.pages.set(file, { body: SOUND, headers: MP3 });
  const [again, done] = Result.getOrThrow(
    await worker.run(
      Effect.all([
        call(copyEpisode, { ...named, wait_seconds: 0 }),
        call(copiedEpisode, { id }),
      ])
    )
  );
  assert.equal(again.status, "working");
  assert.ok(done.status === "done", JSON.stringify(done));
  assert.ok(storage.files.has(`media/${done.file.key}`));
  assert.equal(asks(), 2);
});

test("a copy under way is told with what has come by the end of the look", async () => {
  const { file, host, named, worker } = await members();
  host.pages.set(file, { body: SOUND, headers: MP3, stalls: true });
  const [begun, now, later] = Result.getOrThrow(
    await worker.run(
      Effect.all([
        call(copyEpisode, { ...named, wait_seconds: 0 }),
        call(copiedEpisode, { id: named.id, wait_seconds: 0 }),
        call(copiedEpisode, { id: named.id, wait_seconds: 1 }),
      ])
    )
  );
  assert.equal(begun.status, "working");
  assert.equal(now.status, "working");
  assert.deepEqual(later, { bytes: SOUND.length, status: "working" });
});

test("a copy that is there again counts before the failure of a later one", async () => {
  const { copy, look, storage } = await members();
  const made = Result.getOrThrow(await copy());
  const files = [...storage.files];
  storage.files.clear();
  storage.trouble.signing = true;
  assert.equal(reasonOf(await copy()), "storage_unavailable");
  const failed = await look();
  assert.equal(failed.status, "failed");
  for (const [name, file] of files) {
    storage.files.set(name, file);
  }
  storage.trouble.signing = false;
  assert.deepEqual(await look(), made);
});

test("looking for a copy keeps it no longer, and does not promise one that is over or lost", async () => {
  const { copy, look, rows, storage, worker } = await members();
  Result.getOrThrow(await copy());
  const before = rows();
  const found = await look();
  assert.equal(found.status, "done");
  assert.deepEqual(rows(), before);
  storage.files.clear();
  assert.deepEqual(await look(), { status: "none" });
  Result.getOrThrow(await copy());
  worker.database.exec("UPDATE podcasts_copies SET expires_ms = 1");
  assert.deepEqual(await look(), { status: "none" });
  const unknown = await worker.run(
    Effect.flip(call(copiedEpisode, { id: "gone" }))
  );
  assert.equal(Result.getOrThrow(unknown)._tag, "NoSuchEpisode");
});

test("only the episode that was named is copied", async () => {
  const { host, named, worker } = await members();
  const asked = host.asked.length;
  const refusals = Result.getOrThrow(
    await worker.run(
      Effect.forEach(
        [{ title_now: "two" }, { show_now: "Open" }, { private_now: false }],
        (other) => Effect.flip(call(copyEpisode, { ...named, ...other }))
      )
    )
  );
  assert.equal(refusals.length, 3);
  assert.ok(refusals.every((each) => each instanceof NotThatEpisode));
  assert.equal(host.asked.length, asked);
});

test("the person who is asked reads which episode of which show comes, and as whom", async () => {
  const { run } = podcasts();
  const lineOf = async (input: typeof copyEpisode.input.Type) =>
    Result.getOrThrow(
      await run(call(describeCopyEpisode, { arguments: input }))
    ).summary;
  const plain = {
    id: "episode-1",
    private_now: true,
    show_now: "Members Only",
    title_now: "The Night Train",
  };
  assert.equal(
    await lineOf(plain),
    'Download "The Night Train" of the private show "Members Only" as you, into iii\'s storage; its host counts that as a download of yours'
  );
  assert.equal(
    await lineOf({ ...plain, private_now: false }),
    'Download "The Night Train" of "Members Only" into iii\'s storage'
  );
  assert.deepEqual(
    await unshownFields({
      contract: copyEpisode,
      crowd: {
        show_now: "A long show ".repeat(40),
        title_now: "A long title ".repeat(40),
      },
      held: {
        id: "title_now, show_now and private_now, which have to be that episode's; an id says nothing to a person",
        wait_seconds:
          "nothing: how long the call waits changes nothing of what is done",
      },
      lineOf,
      plain,
      samples: [
        { private_now: false },
        { show_now: "Open" },
        { title_now: "The Day Train" },
      ],
    }),
    []
  );
});

test("storage that does not answer spoils no copy there is", async () => {
  const { copy, file, host, rows, storage } = await members();
  Result.getOrThrow(await copy());
  const before = rows();
  storage.trouble.answering = true;
  assert.equal(reasonOf(await copy()), "storage_silent");
  assert.deepEqual(rows(), before);
  assert.equal(host.asked.filter(({ path }) => path === file).length, 1);
});

test("a copy asked for again is not swept, and one made anew has a name of its own", async () => {
  const { copy, storage, worker } = await members();
  const first = Result.getOrThrow(await copy());
  worker.database.exec("UPDATE podcasts_copies SET expires_ms = 1");
  Result.getOrThrow(await copy());
  await worker.run(fire(dropCopies));
  assert.equal(storage.files.size, 1);

  storage.files.clear();
  const second = Result.getOrThrow(await copy());
  assert.ok(first.status === "done" && second.status === "done");
  assert.notEqual(second.file.key, first.file.key);
  // The line of the lost file goes, and the new file stays.
  await worker.run(fire(dropCopies));
  assert.deepEqual([...storage.files.keys()], [`media/${second.file.key}`]);
});

test("a copy goes with its feed though its episode was no longer kept", async () => {
  const { copy, feedId, storage, worker } = await members();
  Result.getOrThrow(await copy());
  worker.database.exec("DELETE FROM podcasts_episodes");
  Result.getOrThrow(
    await worker.run(call(remove, { id: feedId, title: "Members Only" }))
  );
  await worker.run(fire(dropCopies));
  assert.equal(storage.files.size, 0);
});

test("a host that stops in the middle is given up on", async () => {
  const { copy, file, host, storage } = await members({ timeout_seconds: 1 });
  host.pages.set(file, { body: SOUND, headers: MP3, stalls: true });
  assert.equal(reasonOf(await copy()), "timeout");
  assert.equal(storage.files.size, 0);
});

test("a sign-in written in a recording's address goes to that host", async () => {
  const { copy, feed, host } = await members();
  const elsewhere = await podcastHost();
  elsewhere.pages.set("/one.mp3", { body: SOUND, headers: MP3 });
  const signed = new URL(elsewhere.at("/one.mp3"));
  signed.username = "reader";
  signed.password = "mine";
  host.pages.set(feed, { body: rss([{ audio: signed.href, guid: "one" }]) });
  Result.getOrThrow(await copy());
  assert.equal(
    elsewhere.asked[0]?.headers.authorization,
    `Basic ${Buffer.from("reader:mine").toString("base64")}`
  );
});

test("what a stopped worker left on the disk is cleared, and what is under way is not", async () => {
  const { worker } = await members();
  const [old, fresh] = ["podcasts-copy-old", "podcasts-copy-new"].map((name) =>
    nodePath.join(temporary.path, name)
  );
  await Promise.all(
    [old, fresh].map(async (path) => {
      await mkdir(path ?? "");
    })
  );
  await utimes(old ?? "", 1, 1);
  await worker.run(fire(dropCopies));
  assert.deepEqual(await folders(), ["podcasts-copy-new"]);
  await rm(fresh ?? "", { recursive: true });
});

test("a feed deleted while its copy goes up leaves no file behind", async () => {
  const { copy, feedId, rows, storage, worker } = await members();
  storage.meanwhile.taking = async () => {
    await worker.run(call(remove, { id: feedId, title: "Members Only" }));
    await worker.run(fire(dropCopies));
  };
  const result = await copy();
  assert.ok(
    Result.isFailure(result) && result.failure instanceof NoSuchEpisode
  );
  await worker.run(fire(dropCopies));
  assert.equal(storage.files.size, 0);
  assert.deepEqual(rows(), []);
});

test("another recording in an episode's place is copied anew", async () => {
  const { copy, look, storage, worker } = await members();
  const first = Result.getOrThrow(await copy());
  worker.database.exec("UPDATE podcasts_episodes SET summary = 'Corrected.'");
  assert.deepEqual(
    Result.getOrThrow(await copy()).status === "done" && storage.files.size,
    1
  );
  worker.database.exec("UPDATE podcasts_episodes SET recording = 'another'");
  assert.deepEqual(await look(), { status: "none" });
  const second = Result.getOrThrow(await copy());
  assert.ok(first.status === "done" && second.status === "done");
  assert.notEqual(second.file.key, first.file.key);
  await worker.run(fire(dropCopies));
  assert.deepEqual([...storage.files.keys()], [`media/${second.file.key}`]);
});

test("a bucket that is not there is said before the host is asked for anything", async () => {
  const { copy, host, storage } = await members();
  const asked = host.asked.length;
  storage.trouble.signing = true;
  assert.equal(reasonOf(await copy()), "storage_unavailable");
  assert.equal(host.asked.length, asked);
});

test("of putting a copy's end off and taking it for deletion, the first holds; a failed deletion waits behind the others", async () => {
  const { copy, id, worker } = await members();
  const result = Result.getOrThrow(await copy());
  assert.ok(result.status === "done");
  const { key } = result.file;
  worker.database.exec("UPDATE podcasts_copies SET expires_ms = 5");
  worker.database.exec(
    `INSERT INTO podcasts_copies SELECT 'other', bucket, episode_id, feed_id, made_of, content_type, bytes, sha256, stored, 6, 0 FROM podcasts_copies WHERE episode_id = '${id}'`
  );
  const found = await worker.store(
    Effect.gen(function* racing() {
      const first = yield* expiredCopies(10, 1);
      yield* notDeleted(key, 9);
      const next = yield* expiredCopies(10, 1);
      const kept = yield* keepUntil(key, 100);
      const claimed = yield* claimExpired(key, 10);
      const otherClaimed = yield* claimExpired("other", 10);
      const otherKept = yield* keepUntil("other", 100);
      return {
        claims: [kept, claimed, otherClaimed, otherKept],
        order: [first, next].map(([row]) => row?.object_key),
      };
    })
  );
  assert.deepEqual(found.order, [key, "other"]);
  assert.deepEqual(found.claims, [true, false, true, false]);
});
