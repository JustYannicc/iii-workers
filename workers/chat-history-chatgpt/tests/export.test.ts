import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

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
  let otherVersions = 0;
  let skipped = 0;
  let toolTexts = 0;
  let parts = 0;
  for await (const part of readExport(file, name)) {
    found.push(...part.conversations);
    otherVersions += part.otherVersions;
    skipped += part.skipped;
    toolTexts += part.toolTexts;
    parts += 1;
  }
  return { conversations: found, otherVersions, parts, skipped, toolTexts };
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

test("keeps the branch the person last saw, not the regenerated one", () => {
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

test("leaves out hidden context, reasoning, tool calls and their results", () => {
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

test("reads the newer shape: no children, images and voice as text, a blank title", () => {
  const puppy = byId("conv-puppy");
  assert.equal(puppy.title, "Untitled");
  assert.equal(
    puppy.messages[0]?.text,
    "[image]\nOur dog keeps chewing the sofa while we are at work."
  );
  assert.equal(puppy.messages.length, 2);
});

test("counts entries that are not conversations, refuses what is not a list", () => {
  const result = parseConversations([...conversations(), { nope: true }, 7]);
  assert.equal(result?.skipped, 2);
  assert.equal(parseConversations({ conversations: [] }), null);
});

interface Turn {
  readonly content: unknown;
  readonly id: string;
  readonly parent?: string | null;
  readonly recipient?: string;
  readonly role?: string;
}

/** A made-up conversation from its turns, each the child of the one before it unless it says so. */
const talk = (turns: readonly Turn[], current?: string) => {
  let last = "root";
  const nodes = turns.map(
    ({ content, id, parent = last, recipient = "all", role = "assistant" }) => {
      last = id;
      return {
        id,
        message: {
          author: { role },
          content,
          create_time: 1_780_000_000,
          id,
          recipient,
        },
        parent,
      };
    }
  );
  const root = { id: "root", message: null, parent: null };
  return {
    conversation_id: "conv-talk",
    current_node: current ?? last,
    mapping: Object.fromEntries(
      [root, ...nodes].map((node) => [node.id, node] as const)
    ),
    title: "Talk",
  };
};
const said = (...parts: unknown[]) => ({ content_type: "text", parts });
const question = { content: said("Why?"), id: "q", role: "user" };

/** A conversation of an export, whatever its nodes are. */
type Raw = Omit<ReturnType<typeof talk>, "mapping"> & {
  readonly mapping: Readonly<Record<string, { readonly id: string }>>;
};

const readOne = (raw: Raw) => {
  const result = parseConversations([raw]);
  assert.ok(result !== null);
  const [conversation] = result.conversations;
  assert.ok(conversation !== undefined);
  return {
    ...result,
    incomplete: conversation.incomplete === true,
    texts: conversation.messages.map((message) => message.text),
  };
};

test("counts what it leaves out on purpose: other versions, and what went to a tool", () => {
  const { otherVersions, skipped, toolTexts } = parsed();
  // The answer that was made again, and the code the assistant ran.
  assert.deepEqual(
    { otherVersions, skipped, toolTexts },
    { otherVersions: 1, skipped: 0, toolTexts: 1 }
  );
  const edited = readOne(
    talk([
      question,
      { content: said("Because."), id: "a" },
      { content: said("Why not?"), id: "q2", parent: "root", role: "user" },
      { content: said("Indeed."), id: "a2" },
    ])
  );
  assert.deepEqual(edited.texts, ["Why not?", "Indeed."]);
  assert.equal(edited.otherVersions, 2);
  assert.equal(edited.incomplete, false);
});

const rewrite = (pattern: string, replacement: string) =>
  JSON.stringify({ updates: [{ multiple: false, pattern, replacement }] });
const code = (text: string) => ({ content_type: "code", text });
const canvas = (
  tool: string,
  id: string,
  content: ReturnType<typeof code> | ReturnType<typeof said>
) => ({
  content,
  id,
  recipient: `canmore.${tool}_textdoc`,
});

test("keeps a canvas document written whole, in either shape, and counts a change to a part of one", () => {
  const letter = { content: "Dear Ada,", name: "letter", type: "document" };
  const read = readOne(
    talk([
      question,
      canvas("create", "c1", code(JSON.stringify(letter))),
      canvas("create", "c2", said(JSON.stringify({ content: "Older shape" }))),
      canvas("update", "u1", code(rewrite(".*", "Dear Bob,"))),
      canvas("update", "u2", code(rewrite("Bob", "Cleo"))),
      canvas("create", "c3", code("{ not json")),
      { content: said("Done."), id: "a" },
    ])
  );
  assert.deepEqual(read.texts, [
    "Why?",
    "[document: letter]\nDear Ada,",
    "[document: untitled]\nOlder shape",
    "[document, rewritten]\nDear Bob,",
    "Done.",
  ]);
  assert.equal(read.toolTexts, 2);
  assert.equal(read.incomplete, false);
});

test("a recording without a transcript, reasoning and browsing are known, and leave a conversation whole", () => {
  const read = readOne(
    talk([
      {
        content: {
          content_type: "multimodal_text",
          parts: [
            { content_type: "real_time_user_audio_video_asset_pointer" },
            { content_type: "audio_asset_pointer" },
            { content_type: "audio_transcription", text: "Why?" },
          ],
        },
        id: "q",
        role: "user",
      },
      { content: { content_type: "thoughts", thoughts: [] }, id: "t" },
      { content: { content: "3s", content_type: "reasoning_recap" }, id: "r" },
      { content: { content_type: "tether_quote", text: "x" }, id: "b" },
      { content: said("", "Because."), id: "a" },
    ])
  );
  assert.deepEqual(read.texts, ["Why?", "Because."]);
  assert.equal(read.incomplete, false);
  assert.equal(read.skipped, 0);
});

/** A question and its answer, each node of the tree told otherwise. */
const retold = (
  change: (node: { readonly id: string }) => { readonly id: string }
): Raw => {
  const plain = talk([question, { content: said("Because."), id: "a" }]);
  return {
    ...plain,
    mapping: Object.fromEntries(
      Object.values(plain.mapping).map((node) => [node.id, change(node)])
    ),
  };
};

test("what a person writes to a tool is theirs, and a text part in an object is a text", () => {
  const read = readOne(
    talk([
      { ...question, recipient: "web" },
      {
        content: said({ content_type: "text", text: "Because." }),
        id: "a",
      },
    ])
  );
  assert.deepEqual(read.texts, ["Why?", "Because."]);
  assert.equal(read.incomplete, false);
  assert.equal(read.toolTexts, 0);
});

test("a new conversation nobody wrote in is whole", () => {
  assert.equal(readOne(talk([])).incomplete, false);
});

test("reads group chats: their name, messages and times, and counts what it does not know of them", async () => {
  const chat = {
    created_at: "2026-11-01T10:00:00Z",
    id: "group-1",
    messages: [
      { created_at: "2026-11-01T10:00:01Z", role: "user", text: "Where to?" },
      { created_at: "2026-11-01T10:00:05Z", role: "assistant", text: "Bern." },
      { attachments: [{ id: "file-1" }], role: "user", text: "" },
    ],
    name: "Weekend",
  };
  const odd = { ...chat, id: "group-2", messages: [{ role: "robot" }] };
  const file = path.join(dataDir(), "export.zip");
  zip(file, {
    "conversations.json": JSON.stringify(conversations()),
    "group_chats.json": JSON.stringify({ chats: [chat, odd, { nope: true }] }),
  });
  const read = await readAll(file, "export.zip");
  const [weekend, second] = read.conversations.slice(-2);
  assert.equal(weekend?.title, "Weekend");
  assert.deepEqual(
    weekend.messages.map(({ role, text }) => [role, text]),
    [
      ["user", "Where to?"],
      ["assistant", "Bern."],
    ]
  );
  assert.equal(weekend.updatedAt, Date.parse("2026-11-01T10:00:05Z"));
  assert.equal(weekend.incomplete, undefined);
  assert.equal(second?.incomplete, true);
  assert.equal(read.skipped, 2);
});

/** What this reader does not know, or cannot follow: each must keep the export. */
const UNREADABLE: readonly (readonly [string, Raw])[] = [
  [
    "a content of a type it does not know",
    talk([question, { content: { content_type: "poem", text: "x" }, id: "a" }]),
  ],
  [
    "a part of a type it does not know",
    talk([question, { content: said({ content_type: "chart" }), id: "a" }]),
  ],
  [
    "a text without its parts",
    talk([question, { content: { content_type: "text" }, id: "a" }]),
  ],
  [
    "a message by somebody it does not know",
    talk([question, { content: said("Hm."), id: "a", role: "referee" }]),
  ],
  [
    "a message whose parent is missing",
    talk([question, { content: said("Because."), id: "a", parent: "gone" }]),
  ],
  [
    "messages that are each other's parents",
    talk([
      { content: said("One"), id: "a", parent: "b" },
      { content: said("Two"), id: "b" },
    ]),
  ],
  [
    "a node that says nothing of its message",
    retold((node) => (node.id === "a" ? { id: "a", parent: "q" } : node)),
  ],
  [
    "more than one first node",
    retold((node) => (node.id === "a" ? { ...node, parent: null } : node)),
  ],
  [
    "nodes that all say they have no message",
    retold((node) => ({ ...node, message: null })),
  ],
  [
    "a last message with later ones below it",
    talk([question, { content: said("Because."), id: "a" }], "q"),
  ],
  [
    "a first node that is said to be the last",
    talk([question, { content: said("Because."), id: "a" }], "root"),
  ],
  ["no nodes at all", { ...talk([question]), mapping: {} }],
  ["a last message that is missing", talk([question], "gone")],
];
for (const [what, raw] of UNREADABLE) {
  test(`${what} makes the conversation incomplete, and counts as skipped`, () => {
    const read = readOne(raw);
    assert.equal(read.incomplete, true);
    assert.equal(read.skipped, 1);
  });
}

test("reads a zip, deflated or stored, and split files in order", async () => {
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

test("reads a bare conversations file, and tells a part of a split export from a whole one", async () => {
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
  // The group chats are in a file of their own, so no single file is a whole export.
  assert.equal(isPart("chatgpt/conversations.json"), true);
  assert.equal(isPart("chatgpt/export.zip"), false);
});

test("says why an export cannot be read, without quoting it", async () => {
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

test("refuses a zip bomb: an entry that inflates past the size it states", async () => {
  const file = lying(dataDir(), (bytes, { central }) => {
    // Both headers state 100 bytes; the deflated data holds 800 KB.
    bytes.writeUInt32LE(100, 22);
    bytes.writeUInt32LE(100, central + 24);
  });
  assert.match(await reasonOf(file), /inflates past the size it states/u);
});

test("refuses an entry stated larger than the archive, before reading it", async () => {
  const file = lying(dataDir(), (bytes, { central }) => {
    bytes.writeUInt32LE(0x7f_ff_ff_ff, central + 20);
  });
  assert.match(await reasonOf(file), /stated larger than the archive/u);
});

test("refuses a deflated entry stated larger compressed than its size allows, before reading it", async () => {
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

test("refuses a bare conversations file too large to read, before loading it", async () => {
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

test("refuses an absurd entry count or a directory past the end, before allocating", async () => {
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

test("refuses entries that share bytes: one deflated stream inflated over and over", async () => {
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
