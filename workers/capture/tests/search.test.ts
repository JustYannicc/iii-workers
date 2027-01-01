import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { search } from "../src/contracts.ts";
import { rememberTranscript } from "../src/enrichment.ts";
import { searchLive } from "../src/handlers.ts";
import { save } from "../src/store.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const idOf = (number: number) =>
  `12345678-aaaa-4321-8000-${String(number).padStart(12, "0")}`;

const setup = async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const worker = serve(searchLive).pipe(Layer.provideMerge(world.layer));
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(effect.pipe(Effect.provide(worker)));
  const note = async (number: number, text: string) =>
    await run(
      save(
        { audio: "", createdAt: number, id: idOf(number), source: "mac", text },
        undefined
      )
    );
  const find = async (query: string, limit?: number) => {
    const { items } = await run(
      call(search, limit === undefined ? { query } : { limit, query })
    );
    return items;
  };
  return { failures: world.failures, find, note, run, storage };
};

test("every word has to be there, in any order and case, in the text or the transcript", async () => {
  const { find, note, run } = await setup();
  await note(1, "Motorrad in die Garage bringen, Ölwechsel fragen");
  await note(2, "Garage aufräumen");
  await run(
    save(
      { audio: "wav", createdAt: 3, id: idOf(3), source: "clip", text: "" },
      new Uint8Array([1, 2])
    )
  );
  await run(rememberTranscript(idOf(3), "Call the garage about the motorrad."));

  const both = await find("GARAGE  motorrad");
  assert.deepEqual(
    both.map((found) => found.id),
    [idOf(3), idOf(1)]
  );
  assert.equal(both[0]?.text, "Call the garage about the motorrad.");
  assert.equal(both[0]?.source, "clip");
  const umlaut = await find("ölwechsel");
  assert.deepEqual(
    umlaut.map((found) => found.id),
    [idOf(1)]
  );
  assert.deepEqual(await find("fahrrad"), []);
});

test("the excerpt shows the words found deep inside a long note", async () => {
  const { find, note } = await setup();
  await note(
    1,
    `${"filler words here ".repeat(200)}the needle is here at last`
  );
  const [found] = await find("needle");
  assert.match(found?.text ?? "", /needle/u);
  assert.ok((found?.text.length ?? 0) <= 280);
  assert.equal(found?.truncated, true);
});

test("one call looks through 400 captures and says that older ones weren't searched", async () => {
  const { note, run, storage } = await setup();
  await Promise.all(
    Array.from(
      { length: 405 },
      async (_, at) => await note(at + 1, at === 0 ? "the needle" : `n ${at}`)
    )
  );
  const first = await run(call(search, { query: "needle" }));
  assert.deepEqual(first.items, []);
  assert.ok(first.next !== null);
  const second = await run(
    call(search, { before: first.next, query: "needle" })
  );
  assert.deepEqual(
    second.items.map((found) => found.id),
    [idOf(1)]
  );
  assert.equal(second.next, null);
  await assert.rejects(run(call(search, { before: "x", query: "needle" })), {
    reason: "invalid",
  });
  assert.equal(storage.objects.size, 405);
});

test("recordings nobody has transcribed are counted, each on one page only", async () => {
  const { note, run } = await setup();
  const record = async (number: number, text = "") =>
    await run(
      save(
        {
          audio: "wav",
          createdAt: number,
          id: idOf(number),
          source: "clip",
          text,
        },
        new Uint8Array([number])
      )
    );
  await record(1);
  await note(2, "Garage aufräumen");
  await record(3, "Garage");
  await record(4);
  await run(rememberTranscript(idOf(4), "Nothing about it."));
  await record(5);
  const none = await run(call(search, { query: "fahrrad" }));
  assert.deepEqual(none, {
    items: [],
    next: null,
    unheard: { count: 3, newest: [idOf(5), idOf(3), idOf(1)] },
  });
  // Found by its caption, so it is an answer and not a gap.
  const first = await run(call(search, { limit: 1, query: "garage" }));
  assert.deepEqual(
    first.items.map((found) => found.id),
    [idOf(3)]
  );
  assert.deepEqual(first.unheard, { count: 1, newest: [idOf(5)] });
  assert.ok(first.next !== null);
  const second = await run(
    call(search, { before: first.next, query: "garage" })
  );
  assert.deepEqual(second.unheard, { count: 1, newest: [idOf(1)] });
});

test("at most 20 recordings are named, all are counted", async () => {
  const { run } = await setup();
  await Promise.all(
    Array.from(
      { length: 23 },
      async (_, at) =>
        await run(
          save(
            {
              audio: "wav",
              createdAt: at + 1,
              id: idOf(at + 1),
              source: "clip",
              text: "",
            },
            new Uint8Array([1])
          )
        )
    )
  );
  const { unheard } = await run(call(search, { query: "garage" }));
  assert.equal(unheard.count, 23);
  assert.equal(unheard.newest.length, 20);
  assert.equal(unheard.newest[0], idOf(23));
});

test("the newest matches win, reading stops there, a damaged note is named and storage that is down is a failure", async () => {
  const { failures, find, note, storage } = await setup();
  await Promise.all(
    Array.from(
      { length: 20 },
      async (_, at) => await note(at + 1, `idea ${at}`)
    )
  );
  const two = await find("idea", 2);
  assert.deepEqual(
    two.map((found) => found.id),
    [idOf(20), idOf(19)]
  );
  storage.objects.clear();
  const [damaged] = await find("idea", 1);
  assert.equal(damaged?.title, "Unreadable capture");
  failures.set("storage::presignUrl", "TIMEOUT");
  await assert.rejects(find("idea"), { reason: "unavailable" });
  await assert.rejects(find("   "));
});
