import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { isPart, readExport, UnreadableError } from "../src/exports.ts";
import type { Parsed } from "../src/parse.ts";
import { parseConversations } from "../src/parse.ts";
import { conversations, dataDir, HIDDEN, zip } from "./fixture.ts";

/** Every part an export yields, merged, as the importer hands them over one by one. */
const readAll = async (
  file: string,
  name: string
): Promise<Parsed & { parts: number }> => {
  const found: Parsed["conversations"][number][] = [];
  let skipped = 0;
  let parts = 0;
  for await (const part of readExport(file, name)) {
    found.push(...part.conversations);
    skipped += part.skipped;
    parts += 1;
  }
  return { conversations: found, parts, skipped };
};

const parsed = () => {
  const result = parseConversations(conversations());
  assert.ok(result !== null);
  return result;
};

const byId = (id: string) => {
  const found = parsed().conversations.find((c) => c.id === id);
  assert.ok(found !== undefined);
  return found;
};

await test("keeps the branch the person last saw, not the regenerated one", () => {
  const sourdough = byId("conv-sourdough");
  assert.deepEqual(
    sourdough.messages.map((m) => m.id),
    ["q1", "a1", "q2", "a2"]
  );
  assert.equal(sourdough.messages[0]?.role, "user");
  assert.equal(
    sourdough.messages[0]?.createdAt,
    Date.parse("2026-03-02T08:00:01Z")
  );
  assert.equal(sourdough.url, "https://chatgpt.com/c/conv-sourdough");
});

await test("leaves out hidden context, reasoning, tool calls and their results", () => {
  const all = JSON.stringify(parsed());
  for (const word of HIDDEN) {
    assert.equal(all.includes(word), false, word);
  }
  assert.deepEqual(
    byId("conv-taxes").messages.map((m) => m.id),
    ["q1", "a2"]
  );
  assert.equal(byId("conv-taxes").archived, true);
});

await test("reads the newer shape: no children, images and voice as text, a blank title", () => {
  const puppy = byId("conv-puppy");
  assert.equal(puppy.title, "Untitled");
  assert.equal(
    puppy.messages[0]?.text,
    "[image]\nOur dog keeps chewing the sofa while we are at work."
  );
  assert.equal(puppy.messages.length, 2);
});

await test("counts entries that are not conversations, refuses what is not a list", () => {
  const result = parseConversations([...conversations(), { nope: true }, 7]);
  assert.equal(result?.skipped, 2);
  assert.equal(parseConversations({ conversations: [] }), null);
});

await test("reads a zip, deflated or stored, and split files in order", async () => {
  const folder = dataDir();
  const [one, two, three] = conversations();
  zip(path.join(folder, "deflated.zip"), {
    "chat.html": "<html></html>",
    "conversations.json": JSON.stringify([one, two, three]),
  });
  zip(
    path.join(folder, "split.zip"),
    {
      "conversations-000.json": JSON.stringify([one]),
      "conversations-001.json": JSON.stringify([two, three]),
      "shared_conversations.json": "[]",
    },
    true
  );
  const read = await Promise.all(
    ["deflated.zip", "split.zip"].map(
      async (name) => await readAll(path.join(folder, name), name)
    )
  );
  assert.deepEqual(
    read.map((each) => each.parts),
    [1, 2]
  );
  for (const each of read) {
    assert.deepEqual(
      each.conversations.map((c) => c.id),
      ["conv-sourdough", "conv-taxes", "conv-puppy"]
    );
  }
});

await test("reads a bare conversations file, and tells a part of a split export from a whole one", async () => {
  const folder = dataDir();
  writeFileSync(
    path.join(folder, "conversations.json"),
    JSON.stringify(conversations())
  );
  const bare = await readAll(
    path.join(folder, "conversations.json"),
    "chatgpt/conversations.json"
  );
  assert.equal(bare.conversations.length, 3);
  assert.equal(isPart("chatgpt/conversations-001.json"), true);
  assert.equal(isPart("chatgpt/conversations.json"), false);
  assert.equal(isPart("chatgpt/export.zip"), false);
});

await test("says why an export cannot be read, without quoting it", async () => {
  const folder = dataDir();
  writeFileSync(path.join(folder, "broken.zip"), "not a zip at all");
  zip(path.join(folder, "empty.zip"), { "chat.html": "x" });
  writeFileSync(path.join(folder, "secret.json"), "{ SECRET-WORD");
  writeFileSync(path.join(folder, "notes.txt"), "not an export");
  const reasons = await Promise.all(
    ["broken.zip", "empty.zip", "secret.json", "notes.txt"].map(
      async (name) => {
        const error: unknown = await readAll(path.join(folder, name), name)
          .then(() => null)
          .catch((error_: unknown) => error_);
        assert.ok(error instanceof UnreadableError);
        return error.message;
      }
    )
  );
  assert.deepEqual(reasons, [
    "not a zip archive",
    "the zip has no conversations.json",
    "secret.json is not JSON",
    "it is neither a .zip nor a .json file",
  ]);
});

/** A zip of one entry whose stated numbers a test then changes, to make it lie. */
const lying = (
  folder: string,
  change: (bytes: Buffer, at: { central: number; end: number }) => void
) => {
  const file = path.join(folder, "lying.zip");
  zip(file, { "conversations.json": `[${"0,".repeat(400_000)}0]` });
  const bytes = readFileSync(file);
  const end = bytes.length - 22;
  change(bytes, { central: bytes.readUInt32LE(end + 16), end });
  writeFileSync(file, bytes);
  return file;
};

const reasonOf = async (file: string) => {
  const error: unknown = await readAll(file, "lying.zip")
    .then(() => null)
    .catch((error_: unknown) => error_);
  assert.ok(error instanceof UnreadableError, String(error));
  return error.message;
};

await test("refuses a zip bomb: an entry that inflates past the size it states", async () => {
  const file = lying(dataDir(), (bytes, { central }) => {
    // Both headers state 100 bytes; the deflated data holds 800 KB.
    bytes.writeUInt32LE(100, 22);
    bytes.writeUInt32LE(100, central + 24);
  });
  assert.match(await reasonOf(file), /inflates past the size it states/u);
});

await test("refuses an entry stated larger than the archive, before reading it", async () => {
  const file = lying(dataDir(), (bytes, { central }) => {
    bytes.writeUInt32LE(0x7f_ff_ff_ff, central + 20);
  });
  assert.match(await reasonOf(file), /stated larger than the archive/u);
});

await test("refuses a deflated entry stated larger compressed than its size allows, before reading it", async () => {
  const folder = dataDir();
  const file = path.join(folder, "lying.zip");
  // Random text barely compresses: its deflated bytes stay near 200 KB.
  zip(file, {
    "conversations.json": JSON.stringify([
      randomBytes(150_000).toString("base64"),
    ]),
  });
  const bytes = readFileSync(file);
  const central = bytes.readUInt32LE(bytes.length - 22 + 16);
  // Both headers now say it inflates to 1,000 bytes; the compressed size still says 200 KB.
  bytes.writeUInt32LE(1000, 22);
  bytes.writeUInt32LE(1000, central + 24);
  writeFileSync(file, bytes);
  assert.match(
    await reasonOf(file),
    /stated larger compressed than it can be/u
  );
});

await test("refuses a bare conversations file too large to read, before loading it", async () => {
  const file = path.join(dataDir(), "conversations.json");
  // A sparse 3 GiB file: nothing is written to disk, and reading it whole would fail outright.
  writeFileSync(file, "");
  truncateSync(file, 3 * 1024 ** 3);
  const error: unknown = await readAll(file, "conversations.json")
    .then(() => null)
    .catch((error_: unknown) => error_);
  assert.ok(error instanceof UnreadableError, String(error));
  assert.match(error.message, /too large to read in one piece/u);
});

await test("refuses an absurd entry count or a directory past the end, before allocating", async () => {
  const many = lying(dataDir(), (bytes, { end }) => {
    bytes.writeUInt16LE(60_000, end + 8);
    bytes.writeUInt16LE(60_000, end + 10);
  });
  assert.match(await reasonOf(many), /directory does not fit/u);
  const far = lying(dataDir(), (bytes, { end }) => {
    bytes.writeUInt32LE(0x7f_ff_ff_ff, end + 12);
  });
  assert.match(await reasonOf(far), /directory does not fit/u);
});

await test("refuses entries that share bytes: one deflated stream inflated over and over", async () => {
  const folder = dataDir();
  const file = path.join(folder, "overlap.zip");
  zip(file, {
    "conversations-000.json": "[]",
    "conversations-001.json": "[]",
  });
  const bytes = readFileSync(file);
  const end = bytes.length - 22;
  const central = bytes.readUInt32LE(end + 16);
  const second = central + 46 + bytes.readUInt16LE(central + 28);
  // The second entry now points at the first one's bytes.
  bytes.writeUInt32LE(0, second + 42);
  writeFileSync(file, bytes);
  const error: unknown = await readAll(file, "overlap.zip")
    .then(() => null)
    .catch((error_: unknown) => error_);
  assert.ok(error instanceof UnreadableError);
  assert.match(error.message, /two entries of the archive overlap/u);
});
