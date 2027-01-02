import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Exit, Schema, Semaphore } from "effect";
import { onTestFinished, test } from "vitest";

import type { Item } from "../src/contracts.ts";
import {
  rememberTranscript,
  titleOne,
  transcriptFor,
} from "../src/enrichment.ts";
import { settings } from "../src/settings.ts";
import {
  audioBytes,
  detail,
  MAX_WAV_BYTES,
  read,
  recent,
  save,
  SaveWriter,
  StoreError,
} from "../src/store.ts";
import { fillTitles } from "../src/title-worker.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const ID = "0b9e3c64-6a4f-4c8e-9a51-1f1f3f2d7c10";
const SECRET_TEXT = "remember the blue door code";
const wav = (fill: number, length = 64) => new Uint8Array(length).fill(fill);
const textItem = (overrides: Partial<Item> = {}): Item => ({
  audio: "",
  createdAt: 1_700_000_000_000,
  id: ID,
  source: "android",
  text: SECRET_TEXT,
  ...overrides,
});

const world = async (title?: string) => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const made = storeWorld(storage.base, storage.objects, title);
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Effect.Services<ReturnType<typeof save>>>
  ) => await Effect.runPromise(Effect.exit(Effect.provide(effect, made.layer)));
  return { ...made, run, storage };
};

const reasonOf = <A>(exit: Exit.Exit<A, StoreError>) => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(failure !== undefined && failure._tag === "Fail");
  assert.ok(failure.error instanceof StoreError);
  return failure.error.reason;
};

const valueOf = <A, E>(exit: Exit.Exit<A, E>): A => {
  assert.ok(Exit.isSuccess(exit), `expected success, got ${String(exit)}`);
  return exit.value;
};

test("a capture is kept durably, read back whole, and its text never crosses the engine", async () => {
  const { claims, run, sent, storage } = await world();
  const durable = Schema.is(Schema.Struct({ durable: Schema.Literal(true) }));
  const item = textItem({ audio: "wav", source: "ride" });
  const audio = wav(7);

  assert.deepEqual(valueOf(await run(save(item, audio))), {
    created: true,
    id: ID,
  });
  assert.deepEqual(valueOf(await run(read(ID))), item);
  assert.deepEqual(valueOf(await run(audioBytes(ID))), audio);
  assert.deepEqual(valueOf(await run(recent())), [
    { ...item, title: item.text, truncated: false },
  ]);

  assert.deepEqual([...claims], ["capture.items"]);
  const swaps = sent.filter(
    (call) => call.functionId === "capture::state::compare-and-set"
  );
  assert.equal(swaps.length, 1);
  assert.ok(
    durable(swaps[0]?.payload),
    "the record was written without a flush"
  );
  const engineText = JSON.stringify(sent);
  assert.ok(!engineText.includes(SECRET_TEXT), "the text reached the engine");
  const storageCalls = JSON.stringify(
    sent.filter((call) => call.functionId.startsWith("storage::"))
  );
  assert.ok(!storageCalls.includes(ID), "the id reached a storage key");
  assert.equal(storage.objects.size, 2);
});

test("an exact retry answers created: false and uploads nothing again", async () => {
  const { run, sent } = await world();
  valueOf(await run(save(textItem(), undefined)));
  const before = sent.length;

  assert.deepEqual(valueOf(await run(save(textItem(), undefined))), {
    created: false,
    id: ID,
  });
  const again = sent
    .slice(before)
    .filter(({ functionId }) => functionId !== "engine::functions::list");
  // The second call makes sure that the record is on disk, the third reads the text back.
  assert.deepEqual(
    again.map(({ functionId }) => functionId),
    [
      "capture::state::get",
      "capture::state::compare-and-set",
      "storage::presignUrl",
    ]
  );
  const { method } = Schema.decodeUnknownSync(
    Schema.Struct({ method: Schema.String })
  )(again[2]?.payload);
  assert.equal(method, "GET");
});

test("a retry puts contents back that storage lost or damaged, and a 200 never hides it", async () => {
  const { records, run, storage } = await world();
  const voice = textItem({ audio: "wav" });
  valueOf(await run(save(voice, wav(3))));
  const { text, wav: audio } = records.get(ID) ?? {};
  assert.ok(text && audio);
  const good = new Map(storage.objects);

  // As after a power cut: the record is there, its contents aren't.
  storage.objects.clear();
  storage.failing.puts = true;
  assert.equal(reasonOf(await run(save(voice, wav(3)))), "unavailable");
  storage.failing.puts = false;
  assert.deepEqual(valueOf(await run(save(voice, wav(3)))), {
    created: false,
    id: ID,
  });
  assert.deepEqual(storage.objects, good);

  storage.objects.set(audio.key, Buffer.alloc(audio.bytes, 9));
  storage.objects.set(text.key, Buffer.from("other words"));
  valueOf(await run(save(voice, wav(3))));
  assert.deepEqual(storage.objects, good);
  // Somebody else's contents under this id mend nothing.
  storage.objects.clear();
  assert.equal(reasonOf(await run(save(voice, wav(4)))), "conflict");
  assert.equal(storage.objects.size, 0);
});

test("the same id with other metadata, text or audio is a conflict and the winner stays", async () => {
  const { run, storage } = await world();
  const winner = textItem({ audio: "wav" });
  valueOf(await run(save(winner, wav(1))));
  const objects = new Map(storage.objects);

  const others = [
    save(textItem({ audio: "wav", createdAt: 1 }), wav(1)),
    save(textItem({ audio: "wav", source: "mac" }), wav(1)),
    save(textItem({ audio: "wav", text: "other" }), wav(1)),
    save(textItem({ audio: "wav" }), wav(2)),
    save(textItem(), undefined),
  ];
  const exits = await Promise.all(
    others.map(async (effect) => await run(effect))
  );
  const reasons = exits.map((exit) => reasonOf(exit));
  assert.equal(reasons.length, others.length);
  assert.ok(
    reasons.every((reason) => reason === "conflict"),
    String(reasons)
  );
  assert.deepEqual(valueOf(await run(read(ID))), winner);
  assert.deepEqual(storage.objects, objects);
});

test("the engine hears that there is a picture, and nothing else about it", async () => {
  const { run } = await world();
  const picture = Buffer.from("89504e470d0a1a0a00", "hex");
  const sha256 = createHash("sha256").update(picture).digest("hex");
  const item = textItem();
  const pictures = [
    { bytes: picture.length, sha256, type: "image/png" },
  ] as const;
  valueOf(
    await run(save({ ...item, pictures }, undefined, undefined, [picture]))
  );
  const { title } = valueOf(await run(detail(ID)));
  assert.deepEqual(valueOf(await run(detail(ID))), {
    ...item,
    pictureCount: 1,
    title,
  });
});

test("two different writers racing for one id: one wins, the loser's objects go, the winner's stay", async () => {
  const { run, storage } = await world();
  const first = textItem({ text: "first" });
  const second = textItem({ text: "second" });

  const [a, b] = await Promise.all([
    run(save(first, undefined)),
    run(save(second, undefined)),
  ]);
  const outcomes = [a, b].map((exit) =>
    Exit.isSuccess(exit) ? "created" : reasonOf(exit)
  );
  assert.deepEqual(outcomes.toSorted(), ["conflict", "created"]);
  const kept = valueOf(await run(read(ID)));
  assert.ok(kept.text === "first" || kept.text === "second");
  assert.equal(storage.objects.size, 1);
});

test("an unknown id and a capture without audio are missing", async () => {
  const { run } = await world();
  assert.equal(reasonOf(await run(read(ID))), "missing");
  assert.equal(reasonOf(await run(audioBytes(ID))), "missing");
  valueOf(await run(save(textItem(), undefined)));
  assert.equal(reasonOf(await run(audioBytes(ID))), "missing");
});

test("audio that does not match the item, or is over 256 MiB, is refused before anything is sent", async () => {
  const { run, sent } = await world();
  assert.equal(
    reasonOf(await run(save(textItem({ audio: "wav" }), undefined))),
    "conflict"
  );
  assert.equal(reasonOf(await run(save(textItem(), wav(1)))), "conflict");
  assert.equal(
    reasonOf(
      await run(
        save(textItem({ audio: "wav" }), new Uint8Array(MAX_WAV_BYTES + 1))
      )
    ),
    "conflict"
  );
  assert.deepEqual(sent, []);
});

test("storage refusing the upload is unavailable and keeps no record", async () => {
  const { records, run, storage } = await world();
  storage.failing.puts = true;
  assert.equal(reasonOf(await run(save(textItem(), undefined))), "unavailable");
  assert.equal(records.size, 0);
  storage.failing.puts = false;
  assert.deepEqual(valueOf(await run(save(textItem(), undefined))), {
    created: true,
    id: ID,
  });
});

test("contents changed in storage are refused, not served", async () => {
  const { run, storage } = await world();
  valueOf(await run(save(textItem(), undefined)));
  for (const key of storage.objects.keys()) {
    storage.objects.set(key, Buffer.from("tampered"));
  }
  assert.equal(reasonOf(await run(read(ID))), "unavailable");
});

test("recent answers the 100 newest, newest first", async () => {
  const { run } = await world();
  const items = Array.from({ length: 105 }, (_, index) =>
    textItem({
      createdAt: 1_700_000_000_000 + index,
      id: `0b9e3c64-6a4f-4c8e-9a51-${String(index).padStart(12, "0")}`,
      text: `note ${index}`,
    })
  );
  valueOf(await run(Effect.all(items.map((item) => save(item, undefined)))));
  const answered = valueOf(await run(recent()));
  assert.equal(answered.length, 100);
  assert.deepEqual(
    answered,
    items
      .toReversed()
      .slice(0, 100)
      .map((item) => ({ ...item, title: item.text, truncated: false }))
  );
});

const enabled = fillTitles.pipe(
  Effect.provide(
    settings.of({
      transcribeNewRecordings: false,
      maxStoredMib: 65_536,
      titleModel: "test",
      cleanupInstructions: "",
      cleanupModel: "",
      titleOlderNotes: true,
    })
  )
);
test("one bounded model request titles a note without changing the original", async () => {
  const title = "Motorcycle trip packing list";
  const { run, sent } = await world(title);
  const item = textItem({
    text: `Tire ${"x".repeat(20_000)} OMIT ${"z".repeat(20_000)} packing`,
  });
  valueOf(await run(save(item, undefined)));
  valueOf(
    await run(
      fillTitles.pipe(
        Effect.provide(
          settings.of({
            transcribeNewRecordings: false,
            maxStoredMib: 65_536,
            titleModel: "",
            cleanupInstructions: "",
            cleanupModel: "",
            titleOlderNotes: true,
          })
        )
      )
    )
  );
  const turns = () =>
    sent.filter((entry) => entry.functionId === "router::complete");
  assert.equal(turns().length, 0);
  valueOf(await run(enabled));
  valueOf(await run(enabled));
  assert.equal(turns().length, 1);
  const request = JSON.stringify(turns());
  assert.ok(request.includes("Tire") && request.includes("packing"));
  assert.ok(!request.includes("OMIT"));
  assert.deepEqual(valueOf(await run(detail(ID))), { ...item, title });
  assert.deepEqual(valueOf(await run(save(item, undefined))), {
    created: false,
    id: ID,
  });
  const [preview] = valueOf(await run(recent()));
  assert.equal(preview?.title, title);
  assert.equal(preview?.truncated, true);
  assert.ok(JSON.stringify(preview).length < 500);
});

test("a transcript supersedes a stale title job and keeps the original WAV and caption", async () => {
  const title = "New bike rack dimensions";
  const { run, sent, records } = await world(title);
  const item = textItem({ audio: "wav", text: "Measurements" });
  const audio = wav(7);
  valueOf(await run(save(item, audio)));
  const before = records.get(ID);
  assert.ok(before);
  const speech = "Fit a bike rack below the shelf";
  assert.equal(valueOf(await run(rememberTranscript(ID, speech))), speech);
  valueOf(await run(titleOne(before, () => Effect.succeed("Old caption"))));
  assert.equal(records.get(ID)?.title, undefined);
  valueOf(await run(enabled));
  assert.equal(valueOf(await run(transcriptFor(ID))), speech);
  assert.deepEqual(valueOf(await run(detail(ID))), {
    ...item,
    title,
    transcript: speech,
  });
  assert.deepEqual(valueOf(await run(audioBytes(ID))), audio);
  assert.deepEqual(valueOf(await run(save(item, audio))), {
    id: ID,
    created: false,
  });
  const calls = sent.filter((entry) => entry.functionId === "router::complete");
  assert.equal(calls.length, 1);
  assert.ok(JSON.stringify(calls).includes(speech));
});

test("an unavailable object fails history instead of substituting a placeholder", async () => {
  const { run, storage } = await world();
  valueOf(await run(save(textItem(), undefined)));
  storage.objects.clear();
  const good = textItem({
    id: "d8544bef-fbb5-470e-ac63-9cbbd0427e9c",
    text: "Works",
    createdAt: 1,
  });
  valueOf(await run(save(good, undefined)));
  assert.equal(reasonOf(await run(recent())), "unavailable");
  assert.equal(reasonOf(await run(detail(ID))), "unavailable");
});

test("a racing writer never deletes the text and sample shared with the winner", async () => {
  const { run, storage, sent } = await world();
  const text = "shared".repeat(2000);
  const first = textItem({ text, audio: "wav" });
  const second = { ...first, createdAt: 9 };
  const [a, b] = await Promise.all([
    run(save(first, wav(1))),
    // A second worker has its own writer. Force both to reach the durable compare-and-set.
    run(
      save(second, wav(2)).pipe(
        Effect.provideService(SaveWriter, Semaphore.makeUnsafe(1))
      )
    ),
  ]);
  assert.equal([a, b].filter(Exit.isSuccess).length, 1);
  assert.equal(
    sent.filter((call) => call.functionId === "capture::state::compare-and-set")
      .length,
    2
  );
  const winner = Exit.isSuccess(a) ? first : second;
  assert.deepEqual(valueOf(await run(read(ID))), winner);
  assert.deepEqual(
    valueOf(await run(audioBytes(ID))),
    Exit.isSuccess(a) ? wav(1) : wav(2)
  );
  assert.equal(valueOf(await run(recent()))[0]?.text, text.slice(0, 280));
  assert.equal(storage.objects.size, 3);
});

test("inline reads use the legacy decoder for a leading byte order mark", async () => {
  const { run } = await world();
  const item = textItem({ text: "\uFEFF\uFEFFThree bytes" });
  valueOf(await run(save(item, undefined)));
  assert.equal(valueOf(await run(detail(ID))).text, "\uFEFFThree bytes");
});
