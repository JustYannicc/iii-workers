import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { Item } from "../src/contracts.ts";
import { rememberTranscript, titleOne } from "../src/enrichment.ts";
import { admission, settings } from "../src/settings.ts";
import { refOf } from "../src/store-objects.ts";
import { detail, recent, save } from "../src/store.ts";
import { fillTitles } from "../src/title-worker.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const id = "0b9e3c64-6a4f-4c8e-9a51-1f1f3f2d7c10";
const note = {
  audio: "",
  id,
  createdAt: 1,
  text: "Take snow chains and a shovel along for the drive to the Alps",
  source: "mac",
} as const satisfies Item;
const olderId = "f39440d4-146c-42dc-bc2d-86fe069f5573";
const configured = settings.of({
  transcribeNewRecordings: false,
  maxStoredMib: 65_536,
  titleModel: "test",
  cleanupInstructions: "",
  cleanupModel: "",
  titleOlderNotes: false,
});
const withOlder = settings.of({
  transcribeNewRecordings: false,
  maxStoredMib: 65_536,
  titleModel: "test",
  cleanupInstructions: "",
  cleanupModel: "",
  titleOlderNotes: true,
});
const submit = (item: Item) =>
  save(item, undefined).pipe(
    Effect.provide(admission.pipe(Layer.provide(configured)))
  );
const pass = fillTitles.pipe(Effect.provide(configured));

const setup = async (title: string) => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects, title);
  const run = async <A, E>(job: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(job.pipe(Effect.provide(world.layer)));
  const turns = () =>
    world.sent.filter((call) => call.functionId === "router::complete");
  return { ...world, run, turns, storage };
};

test("title permissions depend on configuration at save, not client clocks or retries", async () => {
  const { run, turns, records } = await setup("Snow chains for the Alps");
  const old = {
    ...note,
    id: olderId,
    createdAt: 8_000_000_000_000_000,
    text: "Earlier private text about the drive to the Alps",
  };
  await run(save(old, undefined));
  await run(submit(old));
  await run(submit(note));
  await run(pass);
  assert.equal(turns().length, 1);
  assert.ok(!JSON.stringify(turns()).includes(old.text));
  assert.equal(records.get(olderId)?.title, undefined);
  await run(fillTitles.pipe(Effect.provide(withOlder)));
  assert.equal(turns().length, 2);
  assert.ok(records.get(olderId)?.title);
});

test("a rejected answer spends at most two attempts even across fresh worker layers", async () => {
  const { run, turns, records } = await setup("<invalid>");
  await run(submit(note));
  await run(pass);
  await run(pass);
  await run(pass);
  await run(pass);
  assert.equal(turns().length, 2);
  assert.equal(records.get(id)?.titleAttempts, 2);
  const saved = await run(detail(id));
  assert.equal(saved.title, "Take snow chains and a shovel along…");
});

test("a long German answer is clipped and saved on the first pass", async () => {
  const { run, turns } = await setup(
    "Steuererklärung für das Jahr 2025 vorbereiten"
  );
  await run(submit(note));
  await run(pass);
  await run(pass);
  assert.equal(turns().length, 1);
  const saved = await run(detail(id));
  assert.equal(saved.title, "Steuererklärung für das Jahr 2025");
});

test("the preview flag describes only clipping, not whitespace or the presence of speech", async () => {
  const { run } = await setup("Trip");
  const white = { ...note, text: "hello \n" };
  const voice: Item = {
    ...note,
    id: olderId,
    audio: "wav",
    text: "",
    createdAt: 2,
  };
  const caption: Item = {
    ...note,
    id: "d8544bef-fbb5-470e-ac63-9cbbd0427e9c",
    audio: "wav",
    text: "hello",
    createdAt: 3,
  };
  await run(save(white, undefined));
  await run(save(voice, new Uint8Array([1])));
  await run(save(caption, new Uint8Array([1])));
  await run(rememberTranscript(voice.id, "heard this"));
  await run(rememberTranscript(caption.id, "heard that"));
  const list = await run(recent());
  assert.deepEqual(
    list.map((row) => [row.text, row.truncated]),
    [
      ["hello", false],
      ["heard this", false],
      ["hello \n", false],
    ]
  );
  const saved = await run(detail(voice.id));
  assert.equal(saved.text, "");
});

test("a stale generation drops only its own unreferenced output", async () => {
  const { run, records, storage } = await setup("Snow chains");
  await run(save({ ...note, audio: "wav" }, new Uint8Array([1])));
  const before = records.get(id);
  assert.ok(before);
  await run(
    titleOne(before, () =>
      rememberTranscript(id, "Snowy roads").pipe(Effect.as("Earlier title"))
    )
  );
  assert.equal(records.get(id)?.title, undefined);
  assert.equal(storage.objects.size, 3);
  const saved = await run(detail(id));
  assert.equal(saved.transcript, "Snowy roads");
});

test("legacy history stores a sample once and inline detail refuses oversized objects before fetching", async () => {
  const { run, records, storage, sent } = await setup("Long note");
  const bytes = Buffer.alloc(5 * 1024 * 1024, 97);
  const ref = refOf(id, "text", bytes);
  storage.objects.set(ref.key, bytes);
  records.set(id, { ...note, version: 1, wav: null, text: ref });
  const [row] = await run(recent());
  assert.equal(row?.text.length, 280);
  assert.equal(row?.truncated, true);
  assert.ok(records.get(id)?.sample);
  await run(recent());
  await run(fillTitles.pipe(Effect.provide(withOlder)));
  const result = await run(Effect.exit(detail(id)));
  assert.ok(Exit.isFailure(result));
  const reads = sent.filter(
    ({ functionId, payload }) =>
      functionId === "storage::presignUrl" &&
      JSON.stringify(payload).includes(ref.key)
  );
  assert.equal(reads.length, 1);
});

test("only a new transcript resets an exhausted title budget", async () => {
  const { run, turns, records } = await setup("<invalid>");
  const voice: Item = { ...note, audio: "wav" };
  await run(save(voice, new Uint8Array([1])));
  const includeOld = fillTitles.pipe(Effect.provide(withOlder));
  await run(includeOld);
  await run(includeOld);
  await run(includeOld);
  assert.equal(turns().length, 2);
  await run(rememberTranscript(id, "Try the Alpine route"));
  assert.equal(records.get(id)?.titleAttempts, undefined);
  await run(pass);
  assert.equal(turns().length, 2);
  await run(includeOld);
  await run(includeOld);
  await run(rememberTranscript(id, "Another response"));
  await run(includeOld);
  assert.equal(turns().length, 4);
  assert.equal(records.get(id)?.titleAttempts, 2);
  assert.match(JSON.stringify(turns()[2]), /Try the Alpine route/u);
});

test("enabling a model admits only new notes, even after retries and late transcripts", async () => {
  const { run, storage, sent, turns, records } = await setup("Winter drive");
  const disabled = settings.of({
    transcribeNewRecordings: false,
    maxStoredMib: 65_536,
    titleModel: "",
    cleanupInstructions: "",
    cleanupModel: "",
    titleOlderNotes: false,
  });
  const off = admission.pipe(Layer.provide(disabled));
  const bytes = Buffer.from("Private legacy text about the drive to the Alps");
  const text = refOf(olderId, "text", bytes);
  storage.objects.set(text.key, bytes);
  records.set(olderId, { ...note, id: olderId, text, wav: null, version: 1 });
  const savedOff = {
    ...note,
    id: "30000000-0000-4000-8000-000000000001",
    text: "Private disabled note about the drive to the Alps",
  };
  await run(save(savedOff, undefined).pipe(Effect.provide(off)));
  const voice: Item = {
    ...note,
    id: "30000000-0000-4000-8000-000000000002",
    audio: "wav",
    text: "Private caption",
  };
  await run(save(voice, new Uint8Array([1])).pipe(Effect.provide(off)));
  const retry = {
    ...note,
    id: "30000000-0000-4000-8000-000000000003",
    text: "Private retry about the drive to the Alps",
  };
  await run(save(retry, undefined).pipe(Effect.provide(off)));
  const receipt = await run(submit(retry));
  assert.equal(receipt.created, false);
  await run(
    rememberTranscript(voice.id, "Private transcript").pipe(
      Effect.provide(admission.pipe(Layer.provide(configured)))
    )
  );
  await run(submit(note));
  await run(pass);
  await run(pass);
  await run(
    fillTitles.pipe(
      Effect.provide(
        settings.of({
          transcribeNewRecordings: false,
          maxStoredMib: 65_536,
          titleModel: "other",
          cleanupInstructions: "",
          cleanupModel: "",
          titleOlderNotes: false,
        })
      )
    )
  );
  assert.equal(turns().length, 1);
  assert.ok(JSON.stringify(turns()).includes(note.text));
  const requests = sent.filter((call) =>
    call.functionId.startsWith("router::")
  );
  assert.ok(!JSON.stringify(requests).includes("Private"));
  assert.ok(records.get(id)?.title);
  for (const key of [olderId, savedOff.id, voice.id, retry.id]) {
    assert.equal(records.get(key)?.title, undefined);
  }
});
