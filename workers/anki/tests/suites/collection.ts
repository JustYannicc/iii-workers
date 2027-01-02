// The worker against Anki's own library and Anki's own sync server, no engine (run by
// tests/anki.test.ts once Anki's Python is there): the worker runs
// the server (serve on), a second device (a person's computer) syncs with it too, and every
// promise about the collection is checked on both sides. Needs python/.venv (pnpm --filter anki
// python), or ANKI_PYTHON pointing at a Python with the packages of python/requirements.txt.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { CallFailed } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import manifest from "../../package.json" with { type: "json" };
import { activityLive } from "../../src/activity.ts";
import { bridgeLive } from "../../src/bridge.ts";
import { operationOf } from "../../src/bridged.ts";
import type { Seen } from "../../src/contract/shared.ts";
import {
  AsksFirst,
  backupsList,
  backupsRestore,
  BadInput,
  cardsBury,
  cardsFind,
  cardsForget,
  cardsForgetPreview,
  cardsReschedule,
  cardsReschedulePreview,
  cardsUnbury,
  ChangedSince,
  decksCreate,
  decksCreateFiltered,
  decksDelete,
  decksDeletePreview,
  decksStudy,
  due,
  DuplicateNote,
  exportDeck,
  fsrsOptimizePreview,
  fsrsSet,
  fsrsSwitch,
  fsrsSwitchPreview,
  fullDownload,
  fullDownloadPreview,
  FullSyncRequired,
  importDeck,
  mediaAdd,
  mediaDelete,
  mediaDeletePreview,
  notesAdd,
  notesChangeTypePreview,
  notesDelete,
  notesDeletePreview,
  notesFind,
  notesFindReplace,
  notesFindReplacePreview,
  notesUpdate,
  noteTypesDeletePreview,
  noteTypesEdit,
  NotOffered,
  NotWhatWasApproved,
  optionsGet,
  reviewAnswer,
  reviewNext,
  reviewsList,
  reviewUndo,
  stats,
  sync,
  syncStatus,
  tagsAdd,
  tagsRemove,
  tagsRemovePreview,
  tagsRename,
  tick,
  TooLarge,
  WouldForceFullSync,
} from "../../src/contracts.ts";
import { functions } from "../../src/functions.ts";
import { pidfileOf } from "../../src/held.ts";
import { syncServerLive } from "../../src/server.ts";
import { settings } from "../../src/settings.ts";
import { device, fullUploadFromComputer } from "../device.ts";
import { serverPort } from "../server-port.ts";

const PASSWORD = "correct horse 50%";
const port = await serverPort();
const endpoint = `http://127.0.0.1:${port}/`;
const root = mkdtempSync(path.join(tmpdir(), "anki-test-"));
const workerFolder = path.join(root, "worker");
const computerFolder = path.join(root, "computer");

// What the machine gives the worker: its folder, and the secret holding the sync account.
process.env.ANKI_FOLDER = workerFolder;
process.env.ANKI_ACCOUNT = "secret://ANKI_TEST";
process.env.ANKI_BACKUP_BUCKET = "files";
// ANKI_SERVE_LISTEN unset: the server listens on loopback at the account's port, as behind an
// HTTPS front; the account names the machine.
delete process.env.ANKI_SERVE_LISTEN;

// iii's secrets worker, standing in: the account is one address with the sign-in in it.
const resolve = defineFunction({
  description: "Stand-in for the secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});
const secrets = implement(resolve, ({ ref }) =>
  Effect.succeed({
    name: ref,
    value:
      ref === "secret://ANKI_TEST"
        ? `http://tester:${encodeURIComponent(PASSWORD)}@localhost:${port}/`
        : "",
  })
);

// iii's storage worker, standing in: signed uploads to a small HTTP server, objects in memory.
const objects = new Map<string, number>();
const signed = createHttpServer((request, response) => {
  let size = 0;
  request.on("data", (chunk: Buffer) => {
    size += chunk.length;
  });
  request.on("end", () => {
    objects.set(decodeURIComponent(request.url?.slice(1) ?? ""), size);
    response.end();
  });
}).listen(0, "127.0.0.1");
await once(signed, "listening");
const signedAddress = signed.address();
const signedPort =
  typeof signedAddress === "object" && signedAddress !== null
    ? signedAddress.port
    : 0;
const Stored = { bucket: Schema.String, key: Schema.String };
const storage = [
  implement(
    defineFunction({
      description: "Stand-in.",
      id: "storage::presignUrl",
      input: Schema.Struct({
        ...Stored,
        content_type: Schema.optionalKey(Schema.String),
        expires_in_seconds: Schema.Int,
        method: Schema.String,
      }),
      output: Schema.Struct({ expires_at: Schema.String, url: Schema.String }),
    }),
    ({ bucket, key }) =>
      Effect.succeed({
        expires_at: "",
        url: `http://127.0.0.1:${signedPort}/${encodeURIComponent(`${bucket}/${key}`)}`,
      })
  ),
  implement(
    defineFunction({
      description: "Stand-in.",
      id: "storage::listObjects",
      input: Schema.Struct({
        bucket: Schema.String,
        limit: Schema.Int,
        prefix: Schema.String,
      }),
      output: Schema.Struct({
        objects: Schema.Array(
          Schema.Struct({
            key: Schema.String,
            last_modified: Schema.String,
            size: Schema.Int,
          })
        ),
      }),
    }),
    ({ bucket, prefix }) =>
      Effect.succeed({
        objects: [...objects]
          .filter(([key]) => key.startsWith(`${bucket}/${prefix}`))
          .map(([key, size]) => ({
            key: key.slice(bucket.length + 1),
            last_modified: "",
            size,
          })),
      })
  ),
  implement(
    defineFunction({
      description: "Stand-in.",
      id: "storage::deleteObject",
      input: Schema.Struct(Stored),
      output: Schema.Struct({ deleted: Schema.Boolean }),
    }),
    ({ bucket, key }) =>
      Effect.succeed({ deleted: objects.delete(`${bucket}/${key}`) })
  ),
];

const events: WideEvent[] = [];
// The engine's answer to every event raised while a test sets it: a timeout or a refusal.
let raisesFail: "TIMEOUT" | "FORBIDDEN" | undefined;
const raises: { readonly id: string; readonly dispatch: string | undefined }[] =
  [];
/** approval-gate's receipts, standing in: only a person's allow of a call lets it run. */
const gate = new GateStandIn();
const fromSession = { metadata: { __harness_session: "s_1" } };
/** The person approves exactly this call, and the agent harness makes it. */
const approvedCall = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) => {
  gate.allow(contract, input, "s_1");
  return call(contract, input, fromSession);
};

const runtime = ManagedRuntime.make(
  serve(...functions, secrets, ...storage, gate.consume).pipe(
    Layer.provide([bridgeLive, syncServerLive]),
    Layer.provideMerge(activityLive),
    Layer.provide(
      settings.of({
        checkEveryMinutes: 1,
        maxFileMegabytes: 1,
        serve: true,
        syncAfterWrites: true,
        syncEveryMinutes: 10,
      })
    ),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "harness" },
        intercept: (made, proceed) => {
          if (!made.functionId.startsWith("anki::on-")) {
            return proceed;
          }
          raises.push({ dispatch: made.dispatch, id: made.functionId });
          return raisesFail === undefined
            ? proceed
            : Effect.fail(
                new CallFailed({
                  code: raisesFail,
                  functionId: made.functionId,
                  message: `the engine answered ${raisesFail}`,
                })
              );
        },
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  )
);

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
  await runtime.runPromise(Effect.result(effect));

const ok = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>): Promise<A> => {
  const result = await run(effect);
  if (result._tag === "Failure") {
    assert.fail(`expected success, got ${JSON.stringify(result.failure)}`);
  }
  return result.success;
};

let computer: Awaited<ReturnType<typeof device>>;

test("before first sync collection reads cannot report an empty collection", async () => {
  const answers = await Promise.all([
    run(call(due, {})),
    run(call(stats, {})),
    run(call(notesFind, { query: "deck:*" })),
    run(call(reviewNext, {})),
    run(call(exportDeck, {})),
  ]);
  for (const answer of answers) {
    assert.ok(
      answer._tag === "Failure" && answer.failure._tag === "NotSyncedYet"
    );
  }
});

test("before its first sync the worker writes nothing", async () => {
  const result = await run(
    call(notesAdd, {
      deck: "Default",
      fields: { Front: "x" },
      note_type: "Basic",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "NotSyncedYet"
  );
});

test("a new worker and a new server: the first sync makes the worker the server's", async () => {
  // The tick starts the sync server. Both sides are empty, so Anki would sync nothing and mark
  // nothing; the worker takes the server's empty copy, which loses nothing and lets it write.
  const ticked = await ok(call(tick, {}));
  assert.equal(ticked.server, null);
  let last: unknown;
  await Effect.runPromise(
    waitFor(
      "the worker's first sync",
      Effect.promise(async () => {
        last = await run(call(sync, {}));
        const status = await ok(call(syncStatus, {}));
        return status.last_sync !== null;
      }).pipe(Effect.delay("100 millis")),
      { seen: () => last, within: "20 seconds" }
    )
  );
  const empty = await ok(call(notesFind, { query: "deck:*" }));
  assert.equal(empty.total, 0);
  const status = await ok(call(syncStatus, {}));
  assert.equal(typeof status.last_sync, "string");
  assert.equal(empty.last_sync, status.last_sync);
  const forecast = await ok(call(due, {}));
  assert.equal(forecast.last_sync, status.last_sync);
  assert.equal(forecast.sync_configured, true);
});

test("the sync server says it listens on loopback at the account's port, nowhere else", async () => {
  // From the server's own startup line, so a server bound to every interface fails here even
  // though syncing through 127.0.0.1 would still work.
  let ticked = await ok(call(tick, {}));
  assert.equal(ticked.server, null);
  await Effect.runPromise(
    waitFor(
      "the sync server's startup line",
      Effect.promise(async () => {
        ticked = await ok(call(tick, {}));
        return ticked.listening !== null;
      }).pipe(Effect.delay("100 millis")),
      { seen: () => ticked, within: "20 seconds" }
    )
  );
  assert.equal(ticked.listening, `127.0.0.1:${port}`);
  assert.equal(ticked.server_code, null);
  // Its pid is kept, so a worker that starts after this one was killed can stop it.
  assert.match(readFileSync(pidfileOf(workerFolder), "utf-8"), /^\d+\n$/u);
});

test("a computer with reviews uploads to the worker's new sync server", async () => {
  // The computer has years of reviews; the server holds nothing yet.
  computer = await device();
  await computer.must("configure", { folder: computerFolder });
  await computer.must("notes.add-many", {
    dry_run: false,
    notes: [
      ["hola", "hello"],
      ["gato", "cat"],
      ["perro", "dog"],
    ].map(([front, back]) => ({
      deck: "Default",
      fields: { Back: back, Front: front },
      note_type: "Basic",
    })),
  });
  const shown = await computer.must("review.next", {});
  const next = Schema.decodeUnknownSync(
    Schema.Struct({ card: Schema.Struct({ id: Schema.Int }) })
  )(shown);
  await computer.must("review.answer", {
    card_id: next.card.id,
    rating: "good",
  });
  await computer.must("configure", {
    folder: computerFolder,
    sync: { endpoint, password: PASSWORD, username: "tester", wanted: true },
  });
  // The server holds nothing, so the computer's first sync asks for an upload, which the computer
  // makes, as Anki on a computer offers to.
  const first = await computer.ask("sync", {});
  assert.equal(first.failure?._tag, "FullSyncRequired");
  await computer.must("sync.full-upload", { dry_run: false });
});

test("every function the worker serves is an operation of the bridge", async () => {
  const known = Schema.decodeUnknownSync(Schema.Array(Schema.String))(
    await computer.must("operations")
  );
  for (const served of functions) {
    const { id } = served.spec;
    if (
      !id.endsWith("::describe") &&
      ![
        "anki::backups::restore",
        "anki::tick",
        "anki::on-due",
        "anki::on-deck-finished",
        "anki::on-synced",
      ].includes(id)
    ) {
      assert.ok(
        known.includes(operationOf(id)),
        `${id} has no bridge operation`
      );
    }
  }
});

test("its next sync takes the computer's collection, review history included", async () => {
  const synced = await ok(call(sync, {}));
  assert.equal(synced.full_sync, "download");
  const found = await ok(call(notesFind, { query: "deck:Default" }));
  assert.equal(found.total, 3);
  const reviews = await ok(call(reviewsList, {}));
  assert.equal(reviews.total, 1);
  assert.equal(reviews.reviews[0]?.rating, "good");
  const status = await ok(call(syncStatus, {}));
  assert.equal(status.server, "no_changes");
});

test("a card an agent adds reaches the computer at its next sync", async () => {
  await ok(call(decksCreate, { name: "Spanish::Verbs" }));
  const note = await ok(
    call(notesAdd, {
      deck: "Spanish::Verbs",
      fields: { Back: "to eat", Front: "comer" },
      note_type: "Basic",
      tags: ["verb"],
    })
  );
  assert.equal(note.decks[0], "Spanish::Verbs");
  // Within a minute after a write, the tick syncs it.
  const ticked = await ok(call(tick, {}));
  assert.equal(ticked.synced, "ok");
  await computer.must("sync");
  const found = await computer.must("notes.find", { query: "front:comer" });
  const there = Schema.decodeUnknownSync(Schema.Struct({ total: Schema.Int }))(
    found
  );
  assert.equal(there.total, 1);
  assert.ok(events.some((event) => event.action === "anki::on-synced"));
});

test("a duplicate is refused, an edit made meanwhile is not overwritten", async () => {
  const duplicate = await run(
    call(notesAdd, {
      deck: "Default",
      fields: { Front: "hola" },
      note_type: "Basic",
    })
  );
  assert.ok(
    duplicate._tag === "Failure" && duplicate.failure instanceof DuplicateNote
  );
  const read = await ok(call(notesFind, { query: "front:hola" }));
  const [note] = read.notes;
  assert.ok(note !== undefined);
  // The computer edits it and syncs; the worker syncs and then tries an edit from the old read.
  // Anki keeps modification times in seconds, so the computer saves until its edit carries a
  // later time than the worker read: the condition itself, not a guess at how long that takes.
  // Each save writes a new value, since Anki skips a save that changes nothing; the last is "hi".
  const Edited = Schema.Struct({
    notes: Schema.Array(Schema.Struct({ modified: Schema.Int })),
  });
  let saves = 0;
  await Effect.runPromise(
    waitFor(
      "the computer's edit to carry a later modification time",
      Effect.promise(async () => {
        saves += 1;
        await computer.must("notes.update", {
          fields: { Back: `hi ${saves}` },
          id: note.id,
        });
        const after = Schema.decodeUnknownSync(Edited)(
          await computer.must("notes.get", { ids: [note.id] })
        );
        return (after.notes[0]?.modified ?? 0) > note.modified;
      }).pipe(Effect.delay("100 millis"))
    )
  );
  await computer.must("notes.update", { fields: { Back: "hi" }, id: note.id });
  await computer.must("sync");
  await ok(call(sync, {}));
  const stale = await run(
    call(notesUpdate, {
      expected_modified: note.modified,
      fields: { Back: "overwritten" },
      id: note.id,
    })
  );
  assert.ok(stale._tag === "Failure" && stale.failure instanceof ChangedSince);
  const again = await ok(call(notesFind, { query: "front:hola" }));
  assert.equal(again.notes[0]?.fields.Back, "hi");
});

test("bulk writes are dry runs unless told otherwise", async () => {
  const dry = await ok(
    call(tagsAdd, { query: "deck:Default", tags: ["checked"] })
  );
  assert.equal(dry.dry_run, true);
  assert.equal(dry.matched, 3);
  const untouched = await ok(call(notesFind, { query: "tag:checked" }));
  assert.equal(untouched.total, 0);
  const done = await ok(
    call(tagsAdd, { dry_run: false, query: "deck:Default", tags: ["checked"] })
  );
  assert.equal(done.changed, 3);
  const replaced = await ok(
    call(notesFindReplacePreview, {
      query: "deck:Default",
      replacement: "X",
      search: "o",
    })
  );
  assert.ok(replaced.would_change > 0);
  const unchanged = await ok(call(notesFind, { query: "front:*X*" }));
  assert.equal(unchanged.total, 0);
  const bad = await run(call(notesFind, { query: "deck:( secretword" }));
  assert.ok(bad._tag === "Failure" && bad.failure instanceof BadInput);
  // Anki's message quotes the search, which can hold a card's words: it is not passed on.
  assert.ok(!bad.failure.reason.includes("secretword"));
  // Decks whose names read as searches are still counted by their own cards only.
  await ok(call(decksCreate, { name: "axb" }));
  await ok(
    call(notesAdd, {
      deck: "axb",
      fields: { Front: "wildcard" },
      note_type: "Basic",
    })
  );
  const counted = async (name: string) => {
    await ok(call(decksCreate, { name }));
    const odd = await ok(call(decksDeletePreview, { deck: name }));
    await ok(
      approvedCall(decksDelete, {
        deck: name,
        seen: odd.seen,
        subdecks_now: odd.subdecks,
      })
    );
    return odd.seen.matched;
  };
  assert.equal(await counted("a_b"), 0);
  assert.equal(await counted('say "hi"'), 0);
});

type Ask = <I, O, E extends { readonly _tag: string }>(
  contract: FunctionSpec<I, O, E>,
  input: I
) => Effect.Effect<unknown, { readonly _tag: string }, IIIWorker>;

/** How each call ended, one after the other: there is one collection. */
const endings = async (calls: readonly ReturnType<Ask>[]) =>
  await runtime.runPromise(
    Effect.all(
      calls.map((each) =>
        Effect.result(each).pipe(
          Effect.map((result) =>
            result._tag === "Success" ? "ran" : result.failure._tag
          )
        )
      )
    )
  );

/** Every change of the notes tagged "gone" that asks the person, held to what they read. */
const changesOf = (
  ask: Ask,
  seen: typeof Seen.Type,
  cardsSeen: typeof Seen.Type
) => {
  const query = "tag:gone";
  return [
    ask(cardsForget, { query, seen: cardsSeen }),
    ask(cardsReschedule, { days: "3", query, seen: cardsSeen }),
    ask(notesFindReplace, {
      query,
      replacement: "hasta luego",
      search: "adiós",
      seen,
      would_change_now: 1,
    }),
    ask(notesDelete, { cards_now: seen.matched, query, seen }),
  ];
};

/** The same call, which nobody approved. */
const unasked: Ask = (contract, input) => call(contract, input, fromSession);

test("what Anki cannot give back runs only on the person's approval, on exactly what they read about", async () => {
  await ok(call(decksCreate, { name: "Going::Below" }));
  const add = async (front: string) =>
    await ok(
      call(notesAdd, {
        deck: "Going",
        fields: { Back: "bye", Front: front },
        note_type: "Basic",
        tags: ["gone"],
      })
    );
  const preview = async () =>
    await ok(call(notesDeletePreview, { query: "tag:gone" }));
  const cardsNow = async () => {
    const read = await ok(call(cardsForgetPreview, { query: "tag:gone" }));
    return read.seen;
  };
  await add("<b>adiós</b>");
  const { cards, seen } = await preview();
  const cardsSeen = await cardsNow();
  assert.deepEqual(seen.examples, ["adiós"]);
  assert.equal(cards, 1);

  gate.clear();
  assert.deepEqual(
    await endings(changesOf(unasked, seen, cardsSeen)),
    Array.from({ length: 4 }, () => "NeedsPersonApproval")
  );
  // Another note got the tag after the person read about the first.
  await add("ciao");
  assert.deepEqual(
    await endings(changesOf(approvedCall, seen, cardsSeen)),
    Array.from({ length: 4 }, () => "NotWhatWasApproved")
  );
  const both = await preview();
  assert.equal(both.matched, 2);
  const [forget, reschedule, replace] = changesOf(
    approvedCall,
    both.seen,
    await cardsNow()
  );
  assert.ok(forget && reschedule && replace);
  assert.deepEqual(await endings([forget, reschedule, replace]), [
    "ran",
    "ran",
    "ran",
  ]);
  // The notes read otherwise now, so what the person read before no longer covers deleting them.
  const input = { cards_now: 2, query: "tag:gone", seen: both.seen };
  const now = await preview();
  assert.deepEqual(now.seen.examples, ["hasta luego", "ciao"]);
  assert.deepEqual(
    await endings([
      approvedCall(notesDelete, input),
      approvedCall(notesDelete, { ...input, seen: now.seen }),
    ]),
    ["NotWhatWasApproved", "ran"]
  );
  const gone = await preview();
  assert.equal(gone.matched, 0);
  // The deck: its cards and subdecks are what the person read, or it stays.
  const { seen: none } = await ok(call(decksDeletePreview, { deck: "Going" }));
  assert.equal(none.matched, 0);
  const deck = { deck: "Going", seen: none, subdecks_now: ["Going::Below"] };
  assert.deepEqual(
    await endings([
      approvedCall(decksDelete, { ...deck, subdecks_now: [] }),
      approvedCall(decksDelete, { ...deck, seen: both.seen }),
      approvedCall(decksDelete, deck),
    ]),
    ["NotWhatWasApproved", "NotWhatWasApproved", "ran"]
  );
});

const rename = async (from: string, to: string) =>
  await run(call(tagsRename, { dry_run: false, from, to }));

test("tags come off the notes the person read about, and a rename never merges two tags", async () => {
  const tag = async (query: string, name: string) =>
    await ok(call(tagsAdd, { dry_run: false, query, tags: [name] }));
  await tag("front:hola", "one");
  await tag("front:gato", "two");
  for (const result of [
    await rename("one", "two"),
    await rename("one", "TWO"),
  ]) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof BadInput,
      JSON.stringify(result)
    );
    assert.match(result.failure.reason, /merge the two for good/u);
  }
  const moved = await rename("one", "first");
  assert.ok(moved._tag === "Success", JSON.stringify(moved));
  const selection = { query: "tag:first", tags: ["first"] };
  const { seen, tags_going } = await ok(call(tagsRemovePreview, selection));
  const input = { ...selection, seen, tags_going_now: tags_going };
  await ok(approvedCall(tagsRemove, input));
  const left = await ok(call(notesFind, { query: "tag:first" }));
  assert.equal(left.total, 0);
});

test("a media file goes only when as many notes use it as the person read", async () => {
  await ok(
    call(mediaAdd, {
      data: Buffer.from("x").toString("base64"),
      filename: "going.txt",
    })
  );
  const filenames = ["going.txt"];
  const { selection: selection_now, still_used } = await ok(
    call(mediaDeletePreview, { filenames })
  );
  assert.deepEqual(still_used, []);
  assert.deepEqual(
    await endings([
      approvedCall(mediaDelete, {
        filenames,
        selection_now,
        still_used_now: 1,
      }),
      approvedCall(mediaDelete, {
        filenames,
        selection_now,
        still_used_now: 0,
      }),
    ]),
    ["NotWhatWasApproved", "ran"]
  );
});

test("restoring a backup refuses, and asks nobody", async () => {
  gate.clear();
  const result = await run(call(backupsRestore, { name: "a" }, fromSession));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.deepEqual(gate.asked, []);
});

test("studying here: next card, answer, and the deck finished event", async () => {
  await ok(call(decksCreate, { name: "Quick" }));
  await ok(call(tick, {}));
  await ok(
    call(notesAdd, {
      deck: "Quick",
      fields: { Back: "b", Front: "quick" },
      note_type: "Basic",
    })
  );
  // The next check sees Quick go from nothing due to one card.
  await ok(call(tick, {}));
  assert.ok(
    events.some((event) => event.action === "anki::on-due"),
    "anki::on-due raised"
  );
  // Reading the next card changes nothing: another deck than the one being studied is refused,
  // and choosing it is a write of its own.
  const elsewhere = await run(call(reviewNext, { deck: "Quick" }));
  assert.ok(
    elsewhere._tag === "Failure" && elsewhere.failure instanceof BadInput,
    JSON.stringify(elsewhere)
  );
  const chosen = await ok(call(decksStudy, { deck: "Quick" }));
  assert.equal(chosen.deck, "Quick");
  const next = await ok(call(reviewNext, { deck: "Quick" }));
  assert.ok(next.card !== null);
  assert.equal(next.card.question, "quick");
  assert.deepEqual(
    next.buttons.map((button) => button.rating),
    ["again", "hard", "good", "easy"]
  );
  // Anki's labels come without the invisible direction marks its translations add.
  assert.ok(
    next.buttons.every((button) => /^[<\d.]+[smhdwy]o?$/u.test(button.next))
  );
  const answered = await ok(
    call(reviewAnswer, { card_id: next.card.id, rating: "easy", seconds: 3 })
  );
  assert.equal(answered.card.type, "review");
  assert.ok(
    events.some((event) => event.action === "anki::on-deck-finished"),
    "anki::on-deck-finished raised"
  );
  const done = await ok(call(reviewNext, { deck: "Quick" }));
  assert.equal(done.card, null);
  // The answer can be taken back while it is the last change, and only then.
  const undone = await ok(call(reviewUndo, { card_id: next.card.id }));
  assert.equal(undone.card.type, "new");
  const twice = await run(call(reviewUndo, { card_id: next.card.id }));
  assert.ok(twice._tag === "Failure" && twice.failure instanceof NotOffered);
  await ok(call(reviewAnswer, { card_id: next.card.id, rating: "easy" }));
  // FSRS on and off syncs normally; fitting it needs more history than a test has.
  const on = await ok(call(fsrsSet, { enabled: true }));
  assert.equal(on.fsrs, true);
  const off = await run(call(fsrsSet, { enabled: false }));
  assert.ok(off._tag === "Failure" && off.failure instanceof AsksFirst);
  assert.equal(off.failure.function_id, fsrsSwitch.id);
  const { cards, cards_lost } = await ok(
    call(fsrsSwitchPreview, { enabled: false })
  );
  const switching = {
    cards_lost_now: cards_lost,
    cards_now: cards,
    enabled: false,
  };
  assert.deepEqual(await endings([unasked(fsrsSwitch, switching)]), [
    "NeedsPersonApproval",
  ]);
  await ok(approvedCall(fsrsSwitch, switching));
  const fitted = await run(call(fsrsOptimizePreview, { deck: "Quick" }));
  assert.ok(fitted._tag === "Failure" && fitted.failure instanceof BadInput);
  const synced = await ok(call(sync, {}));
  assert.equal(synced.full_sync, null);
});

test("a raise the engine times out or refuses fails no tick and no sync", async () => {
  await ok(call(decksCreate, { name: "Unheard" }));
  // A check sees the deck empty first, so the next one sees it come due.
  await ok(call(tick, {}));
  await ok(
    call(notesAdd, {
      deck: "Unheard",
      fields: { Back: "b", Front: "unheard" },
      note_type: "Basic",
    })
  );
  raises.length = 0;
  raisesFail = "TIMEOUT";
  // The write is synced (anki::on-synced) and the deck came due (anki::on-due): both time out.
  const ticked = await ok(call(tick, {}));
  assert.equal(ticked.synced, "ok");
  assert.equal(ticked.checked, true);
  assert.deepEqual(raises, [
    { dispatch: "remote", id: "anki::on-synced" },
    { dispatch: "remote", id: "anki::on-due" },
  ]);
  // Each event that was not raised is on the tick's wide event, with the engine's code.
  assert.partialDeepStrictEqual(
    events.findLast((event) => event.action === "anki::tick"),
    {
      not_raised: { "anki::on-due": "TIMEOUT", "anki::on-synced": "TIMEOUT" },
    }
  );
  raises.length = 0;
  raisesFail = "FORBIDDEN";
  await ok(
    call(notesAdd, {
      deck: "Unheard",
      fields: { Back: "b", Front: "unheard again" },
      note_type: "Basic",
    })
  );
  const synced = await run(call(sync, {}));
  raisesFail = undefined;
  assert.ok(synced._tag === "Success", JSON.stringify(synced));
  assert.deepEqual(raises, [{ dispatch: "remote", id: "anki::on-synced" }]);
  assert.partialDeepStrictEqual(
    events.findLast((event) => event.action === "anki::sync"),
    { not_raised: { "anki::on-synced": "FORBIDDEN" } }
  );
});

test("a buried learning card and a filtered deck read without failing", async () => {
  // A learning card: due at a time later today, or, when its step crosses the collection's day
  // rollover, on a day (Anki's day-learning). Burying keeps that due as it was, whichever it is.
  const learning = await ok(call(cardsFind, { query: "front:hola" }));
  const [before] = learning.cards;
  assert.ok(before !== undefined);
  assert.equal(before.type, "learning");
  assert.ok(["time", "day"].includes(before.due.kind));
  await ok(call(cardsBury, { dry_run: false, query: "front:hola" }));
  const buried = await ok(call(cardsFind, { query: "front:hola" }));
  assert.equal(buried.cards[0]?.queue, "buried");
  assert.deepEqual(buried.cards[0]?.due, before.due);
  await ok(call(cardsUnbury, { dry_run: false, query: "front:hola" }));
  await ok(call(decksCreateFiltered, { name: "Cram", search: "deck:Default" }));
  const options = await run(call(optionsGet, { deck: "Cram" }));
  assert.ok(options._tag === "Failure" && options.failure instanceof BadInput);
  // A filtered deck only borrows its cards: deleting it gives them back, so none go.
  const cram = await ok(call(decksDeletePreview, { deck: "Cram" }));
  assert.equal(cram.seen.matched, 0);
  await ok(
    approvedCall(decksDelete, {
      deck: "Cram",
      seen: cram.seen,
      subdecks_now: [],
    })
  );
});

test("a change that would force a full sync is undone and refused", async () => {
  const refused = await run(
    call(noteTypesEdit, { add_fields: ["Extra"], note_type: "Basic" })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof WouldForceFullSync
  );
  assert.equal(refused.failure.undone, true);
  // Of the two that ask, the preview is refused already: nobody is asked for nothing.
  const previews = [
    await run(call(noteTypesDeletePreview, { note_type: "Basic" })),
    await run(
      call(notesChangeTypePreview, { note_type: "Cloze", query: "front:hola" })
    ),
  ];
  for (const preview of previews) {
    assert.ok(
      preview._tag === "Failure" &&
        preview.failure instanceof WouldForceFullSync
    );
    assert.match(preview.failure.message, /refused and nothing is changed/u);
  }
  const synced = await ok(call(sync, {}));
  assert.equal(synced.full_sync, null);
});

test("export and a dry-run import leave the collection as it was", async () => {
  const exported = await ok(call(exportDeck, { deck: "Spanish" }));
  assert.equal(exported.notes, 1);
  const cardsBefore = await ok(call(cardsFind, { query: "deck:*" }));
  const trial = await ok(
    call(importDeck, { data: exported.data, format: "apkg" })
  );
  assert.equal(trial.dry_run, true);
  assert.equal(trial.found, 1);
  const cardsAfter = await ok(call(cardsFind, { query: "deck:*" }));
  assert.equal(cardsAfter.total, cardsBefore.total);
  const whole = await run(
    call(importDeck, { data: exported.data, format: "colpkg" })
  );
  assert.ok(whole._tag === "Failure" && whole.failure instanceof NotOffered);
  const big = await run(
    call(mediaAdd, { data: "A".repeat(2 * 1024 * 1024), filename: "big.bin" })
  );
  assert.ok(big._tag === "Failure" && big.failure instanceof TooLarge);
});

test("backups exist, have a copy in the storage bucket, and are never restored over the devices", async () => {
  // A copy this folder never held (from a machine before this one) stays in the bucket.
  objects.set("files/anki/backups/backup-from-before.colpkg", 1);
  await ok(call(tick, {}));
  assert.ok(objects.has("files/anki/backups/backup-from-before.colpkg"));
  const { backups, bucket } = await ok(call(backupsList, {}));
  assert.ok(backups.length >= 1);
  assert.equal(bucket, "files");
  assert.ok(backups.every((backup) => backup.stored));
  assert.ok(
    backups.every((backup) => objects.has(`files/anki/backups/${backup.name}`))
  );
  const restore = await run(
    call(backupsRestore, { name: backups[0]?.name ?? "" })
  );
  assert.ok(
    restore._tag === "Failure" && restore.failure instanceof NotOffered
  );
});

test("what a full sync would lose is said without a trace: the last answer can still be taken back", async () => {
  await computer.must("notes.add", {
    deck: "Default",
    fields: { Front: "traza" },
    note_type: "Basic",
  });
  await computer.must("decks.study", { deck: "Default" });
  const { card } = Schema.decodeUnknownSync(
    Schema.Struct({ card: Schema.Struct({ id: Schema.Int }) })
  )(await computer.must("review.next"));
  await computer.must("review.answer", { card_id: card.id, rating: "good" });
  // As a sync leaves it that finds the server asking for a full one.
  const owed = path.join(computerFolder, "full-sync-owed");
  writeFileSync(owed, "either\n");
  const said = await computer.ask("sync.full-download.preview");
  rmSync(owed);
  assert.ok(said.ok, JSON.stringify(said));
  assert.equal(said.wrote, false);
  const undone = await computer.ask("review.undo", { card_id: card.id });
  assert.ok(undone.ok, JSON.stringify(undone));
  await computer.must("sync");
});

test("when the computer forces a full sync, nothing here is overwritten without a person", async () => {
  // Something here the server lacks.
  await ok(
    call(notesAdd, {
      deck: "Default",
      fields: { Back: "fox", Front: "zorro" },
      note_type: "Basic",
    })
  );
  await computer.close();
  assert.equal(
    fullUploadFromComputer(computerFolder, endpoint, "tester", PASSWORD),
    "uploaded"
  );
  const refused = await run(call(sync, {}));
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof FullSyncRequired
  );
  assert.equal(refused.failure.direction, "either");
  assert.equal(refused.failure.pending.notes, 1);
  // Until a person decides, nothing more is written here.
  const held = await run(
    call(notesAdd, {
      deck: "Default",
      fields: { Front: "lobo" },
      note_type: "Basic",
    })
  );
  assert.ok(
    held._tag === "Failure" && held.failure instanceof FullSyncRequired
  );
  // Nor is a person asked about a change that would be refused.
  const cards = { query: "deck:*" };
  const previews = [
    await run(call(cardsForgetPreview, cards)),
    await run(call(cardsReschedulePreview, cards)),
    await run(call(decksDeletePreview, { deck: "Default" })),
    await run(call(mediaDeletePreview, { filenames: ["hola.png"] })),
    await run(call(noteTypesDeletePreview, { note_type: "Basic" })),
    await run(call(notesChangeTypePreview, { ...cards, note_type: "Cloze" })),
    await run(call(notesDeletePreview, cards)),
    await run(
      call(notesFindReplacePreview, { ...cards, replacement: "", search: "z" })
    ),
    await run(call(tagsRemovePreview, { ...cards, tags: ["x"] })),
  ];
  for (const preview of previews) {
    assert.ok(
      preview._tag === "Failure" && preview.failure instanceof FullSyncRequired,
      JSON.stringify(preview)
    );
  }
  const { would_discard } = await ok(call(fullDownloadPreview, {}));
  assert.equal(would_discard.notes, 1);
  const discards_now = { ...would_discard, notes: 0 };
  const other = await run(approvedCall(fullDownload, { discards_now }));
  assert.ok(
    other._tag === "Failure" && other.failure instanceof NotWhatWasApproved
  );
  const taken = await ok(
    approvedCall(fullDownload, { discards_now: would_discard })
  );
  assert.equal(taken.discarded.notes, 1);
  const lost = await ok(call(notesFind, { query: "front:zorro" }));
  assert.equal(lost.total, 0);
  const synced = await ok(call(sync, {}));
  assert.equal(synced.full_sync, null);
  await ok(
    call(notesAdd, {
      deck: "Default",
      fields: { Front: "lobo" },
      note_type: "Basic",
    })
  );
  // Reopen the computer for after().
  computer = await device();
});

test("wide events carry counts, never a card's text", () => {
  const text = JSON.stringify(events);
  for (const word of ["comer", "to eat", "zorro", "perro", PASSWORD]) {
    assert.ok(!text.includes(word), `${word} on a wide event`);
  }
});

test("stops cleanly", async () => {
  signed.close();
  await computer.close();
  await runtime.dispose();
  rmSync(root, { force: true, recursive: true });
});
