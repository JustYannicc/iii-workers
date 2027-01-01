// The device routes of the second step: every capture in pages, marks, and what a detail adds.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Schema } from "effect";
import { onTestFinished, test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { refOf } from "../src/store-objects.ts";
import { wav } from "../src/wav.ts";
import { LOGIN, startListener } from "./wire-harness.ts";

const idOf = (number: number) =>
  `12345678-aaaa-4321-8000-${String(number).padStart(12, "0")}`;
const Page = Schema.Struct({
  items: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  next: Schema.NullOr(Schema.String),
});

const setup = async () => {
  const listener = await startListener();
  onTestFinished(listener.close);
  const send = async (
    method: string,
    path: string,
    body?: string | Buffer,
    headers: Record<string, string> = {}
  ) =>
    await fetch(`http://127.0.0.1:${listener.port}${path}`, {
      body: body ?? null,
      headers: { "Tailscale-User-Login": LOGIN, ...headers },
      method,
    });
  const note = async (number: number, text: string, createdAt = number) => {
    const item = {
      audio: "",
      createdAt,
      id: idOf(number),
      source: "mac",
      text,
    };
    const answer = await send(
      "PUT",
      `/v1/items/${item.id}`,
      JSON.stringify(item),
      { "Content-Type": "application/json" }
    );
    assert.equal(answer.status, 201);
  };
  const recording = async (number: number, seconds: number) => {
    const id = idOf(number);
    const samples = Buffer.alloc(seconds * 32_000, 1);
    const item = {
      audio: "wav",
      createdAt: number,
      id,
      source: "clip",
      text: "",
    };
    const answer = await send(
      "PUT",
      `/v1/items/${id}`,
      wav({ frame: 2, rate: 16_000, samples }, 0, samples.length),
      {
        "Content-Type": "audio/wav",
        "X-Flint-Item": Buffer.from(JSON.stringify(item)).toString("base64"),
      }
    );
    assert.equal(answer.status, 201);
    return id;
  };
  const list = async (query: string) => {
    const answer = await send("GET", `/v1/captures${query}`);
    assert.equal(answer.status, 200);
    return Schema.decodeUnknownSync(Page)(await answer.json());
  };
  const json = async (path: string) => {
    const answer = await send("GET", path);
    assert.equal(answer.status, 200);
    return Schema.decodeUnknownSync(
      Schema.Record(Schema.String, Schema.Unknown)
    )(await answer.json());
  };
  return { json, list, listener, note, recording, send };
};

test("pages hold every capture once, also with equal times and after one was added", async () => {
  const { list, note } = await setup();
  for (let at = 1; at <= 7; at += 1) {
    // eslint-disable-next-line no-await-in-loop -- one upload at a time, as devices do
    await note(at, `note ${at}`, at <= 4 ? 100 : 200);
  }
  const first = await list("?limit=3");
  assert.equal(first.items.length, 3);
  await note(9, "newer than all", 900);
  const second = await list(`?limit=3&before=${first.next}`);
  const third = await list(`?before=${second.next}&limit=3`);
  assert.equal(third.next, null);
  const ids = [...first.items, ...second.items, ...third.items].map(
    (item) => item.id
  );
  assert.deepEqual(ids, [5, 6, 7, 1, 2, 3, 4].map(idOf));
  const all = await list("");
  assert.equal(all.items.length, 8);
  assert.equal(all.next, null);
});

test("words are searched through all captures, encoded as an app sends them", async () => {
  const { json, list, note } = await setup();
  await note(1, "Ölwechsel beim Motorrad");
  await note(2, "Milch kaufen");
  await note(3, "Motorrad waschen");
  const both = await list(`?q=${encodeURIComponent("motorrad ölwechsel")}`);
  assert.deepEqual(
    both.items.map((item) => item.id),
    [idOf(1)]
  );
  const wire = await json("/v1/captures?q=motorrad");
  assert.deepEqual(Object.keys(wire).toSorted(), ["items", "next"]);
  const one = await list("?q=motorrad&limit=1");
  assert.deepEqual(
    one.items.map((item) => item.id),
    [idOf(3)]
  );
  const next = await list(`?q=motorrad&limit=1&before=${one.next}`);
  assert.deepEqual(
    next.items.map((item) => item.id),
    [idOf(1)]
  );
});

test("a wrong question is refused", async () => {
  const { send } = await setup();
  const statuses = await Promise.all(
    ["?limit=0", "?limit=101", "?limit=x", "?before=1", "?other=1"].map(
      async (query) => {
        const answer = await send("GET", `/v1/captures${query}`);
        return answer.status;
      }
    )
  );
  assert.deepEqual(
    statuses.map((status) => status === 400 || status === 503),
    statuses.map(() => true)
  );
  assert.ok(statuses.includes(400));
});

test("marks are kept with a recording, replaced, and shown in the list and the detail", async () => {
  const { json, list, note, recording, send } = await setup();
  const id = await recording(1, 3);
  const mark = async (target: string, marks: readonly number[] | string) => {
    const answer = await send(
      "PUT",
      `/v1/items/${target}/marks`,
      JSON.stringify({ marks }),
      { "Content-Type": "application/json" }
    );
    return answer.status;
  };
  const before = await json(`/v1/items/${id}`);
  assert.equal(before.seconds, 3);
  assert.equal(before.marks, undefined);
  assert.equal(await mark(id, [2]), 200);
  assert.equal(await mark(id, [0, 2]), 200);
  const after = await json(`/v1/items/${id}`);
  assert.deepEqual(after.marks, [0, 2]);
  const { items } = await list("");
  assert.equal(items[0]?.marks, 2);
  assert.equal(items[0]?.seconds, 3);
  assert.equal(await mark(idOf(5), [1]), 404);
  await note(2, "no recording");
  assert.equal(await mark(idOf(2), [1]), 400);
  for (const wrong of [[], [2, 1], [1, 1], [-1], [1.5], "1"]) {
    // eslint-disable-next-line no-await-in-loop -- one request at a time
    assert.equal(await mark(id, wrong), 400);
  }
  const kept = await json(`/v1/items/${id}`);
  assert.deepEqual(kept.marks, [0, 2]);
  const audio = await send("GET", `/v1/items/${id}/audio`);
  assert.equal(audio.status, 200);
});

test("nobody but the owner reads the list or writes marks", async () => {
  const { listener, recording } = await setup();
  const id = await recording(1, 1);
  const base = `http://127.0.0.1:${listener.port}`;
  const headers = { "Tailscale-User-Login": "someone@example.com" };
  const read = await fetch(`${base}/v1/captures`, { headers });
  const written = await fetch(`${base}/v1/items/${id}/marks`, {
    body: '{"marks":[1]}',
    headers,
    method: "PUT",
  });
  assert.deepEqual([read.status, written.status], [403, 403]);
  assert.equal(listener.records.get(id)?.marks, undefined);
});

test("a checksum comes from storage, and damage or loss there never answers one", async () => {
  const { json, listener, note, recording, send } = await setup();
  const id = await recording(1, 2);
  const audio = await send("GET", `/v1/items/${id}/audio`);
  const sent = Buffer.from(await audio.arrayBuffer());
  assert.deepEqual(await json(`/v1/items/${id}/checksum`), {
    bytes: sent.length,
    id,
    sha256: createHash("sha256").update(sent).digest("hex"),
  });
  const status = async (target: string) => {
    const answer = await send("GET", `/v1/items/${target}/checksum`);
    await answer.arrayBuffer();
    return answer.status;
  };
  await note(2, "no recording");
  assert.equal(await status(idOf(2)), 404);
  assert.equal(await status(idOf(3)), 404);
  const key = listener.records.get(id)?.wav?.key ?? "";
  const whole = listener.storage.objects.get(key) ?? Buffer.alloc(0);
  const damaged = Buffer.from(whole);
  damaged[100] = 0x7f;
  for (const stored of [damaged, whole.subarray(0, -2)]) {
    listener.storage.objects.set(key, stored);
    // eslint-disable-next-line no-await-in-loop -- one state of the storage after the other
    assert.equal(await status(id), 503);
  }
  listener.storage.objects.delete(key);
  assert.equal(await status(id), 503);
});

test("while the index can't be saved to disk, no upload is confirmed and no checksum answers", async () => {
  const { listener, recording, send } = await setup();
  const id = idOf(1);
  const status = async () => {
    const answer = await send("GET", `/v1/items/${id}/checksum`);
    await answer.arrayBuffer();
    return answer.status;
  };
  listener.disk.full = true;
  await assert.rejects(recording(1, 1), /503/u);
  // The record is in the state worker's memory now, and only there.
  assert.ok(listener.records.has(id));
  await assert.rejects(recording(1, 1), /503/u);
  assert.equal(await status(), 503);
  listener.disk.full = false;
  assert.equal(await status(), 200);
  await assert.rejects(recording(1, 1), /200/u);
});

test("one unreadable capture is named and never hides the older ones", async () => {
  const { list, listener, note } = await setup();
  await note(1, "garage first");
  await note(2, "garage second");
  await note(3, "garage third");
  const key = listener.records.get(idOf(2))?.text?.key ?? "";
  listener.storage.objects.delete(key);
  for (const query of ["", "?q=garage"]) {
    // eslint-disable-next-line no-await-in-loop -- one request at a time
    const { items } = await list(query);
    assert.deepEqual(
      items.map((item) => item.title),
      ["garage third", "Unreadable capture", "garage first"]
    );
  }
});

test("a detail holds the shown words, what was heard and the times", async () => {
  const { json, listener, recording } = await setup();
  const id = await recording(1, 1);
  const store = (kind: string, value: string) => {
    const bytes = Buffer.from(value);
    const ref = refOf(id, "text", bytes);
    const kept = { ...ref, key: `${ref.key}-${kind}` };
    listener.storage.objects.set(kept.key, bytes);
    return kept;
  };
  const words = [{ end: 1, start: 0, text: "Milk." }];
  const record = listener.records.get(id);
  assert.ok(record);
  listener.records.set(id, {
    ...record,
    heard: store("heard", "um milk"),
    transcript: store("transcript", "Milk."),
    words: store("words", JSON.stringify(words)),
  });
  const shown = await json(`/v1/items/${id}`);
  assert.equal(shown.transcript, "Milk.");
  assert.equal(shown.heard, "um milk");
  assert.deepEqual(shown.words, words);
});

test("agents get the three reads and nothing that writes", () => {
  assert.deepEqual(
    [contracts.get, contracts.list, contracts.search].map((spec) => [
      spec.callers,
      spec.readOnly,
    ]),
    [
      ["any", true],
      ["any", true],
      ["any", true],
    ]
  );
  assert.deepEqual(
    [contracts.put.callers, contracts.transcribe.callers],
    ["app", "app"]
  );
});
