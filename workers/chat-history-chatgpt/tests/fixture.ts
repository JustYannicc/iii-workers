// A made-up ChatGPT export, in the shape the real one has (see src/sources/chatgpt.ts): message
// trees with a regenerated branch, hidden context, tool calls and their results, reasoning,
// images and a voice message. Every text is invented. `zip` writes an archive the way an export
// arrives.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

interface Node {
  id: string;
  message: unknown;
  parent: string | null;
  children?: string[];
}

const day = (date: string) => Date.parse(date) / 1000;

const message = (
  id: string,
  role: string,
  at: number | null,
  content: unknown,
  extra: Record<string, unknown> = {}
) => ({
  author: { metadata: {}, name: null, role },
  content,
  create_time: at,
  id,
  metadata: {},
  recipient: "all",
  status: "finished_successfully",
  weight: 1,
  ...extra,
});

const text = (...parts: string[]) => ({ content_type: "text", parts });

/** Builds a mapping from a chain of [id, message] pairs, each the child of the one before. */
const chain = (
  pairs: readonly (readonly [string, unknown])[],
  withChildren: boolean
): Record<string, Node> => {
  const mapping: Record<string, Node> = {};
  let parent: string | null = null;
  for (const [id, body] of pairs) {
    mapping[id] = { id, message: body, parent };
    if (parent !== null && withChildren) {
      const above = mapping[parent];
      if (above !== undefined) {
        above.children = [...(above.children ?? []), id];
      }
    }
    if (withChildren) {
      mapping[id].children = [];
    }
    parent = id;
  }
  return mapping;
};

/** Sourdough: a regenerated answer (two branches), the current one the second. */
const sourdough = () => {
  const start = day("2026-03-02T08:00:00Z");
  const mapping = chain(
    [
      ["root", null],
      [
        "sys",
        message("sys", "system", null, text(""), {
          metadata: { is_visually_hidden_from_conversation: true },
        }),
      ],
      [
        "ctx",
        message(
          "ctx",
          "user",
          start,
          {
            content_type: "user_editable_context",
            user_profile: "HIDDEN-PROFILE",
          },
          { metadata: { is_visually_hidden_from_conversation: true } }
        ),
      ],
      [
        "q1",
        message(
          "q1",
          "user",
          start + 1,
          text(
            "My sourdough starter smells like nail polish remover. Is it dead?"
          )
        ),
      ],
      [
        "a1-old",
        message("a1-old", "assistant", start + 2, text("OLD-BRANCH answer.")),
      ],
    ],
    true
  );
  // The regenerated answer: a sibling of a1-old under q1, and the branch the person kept.
  mapping.a1 = {
    children: ["q2"],
    id: "a1",
    message: message(
      "a1",
      "assistant",
      start + 3,
      text(
        "Not dead: the acetone smell means it is hungry. Feed it twice a day at room temperature."
      )
    ),
    parent: "q1",
  };
  mapping.q1?.children?.push("a1");
  mapping.q2 = {
    children: ["a2"],
    id: "q2",
    message: message(
      "q2",
      "user",
      start + 60,
      text("How much flour per feeding?")
    ),
    parent: "a1",
  };
  mapping.a2 = {
    children: [],
    id: "a2",
    message: message(
      "a2",
      "assistant",
      start + 61,
      text("Equal weights of starter, flour and water, such as 50 g each.")
    ),
    parent: "q2",
  };
  return {
    conversation_id: "conv-sourdough",
    create_time: start,
    current_node: "a2",
    id: "conv-sourdough",
    is_archived: false,
    mapping,
    title: "Sourdough starter rescue",
    update_time: start + 61,
  };
};

/** Taxes: a tool call (code run by the assistant), its result and reasoning, all left out. */
const taxes = () => {
  const start = day("2026-05-10T18:00:00Z");
  return {
    conversation_id: "conv-taxes",
    create_time: start,
    current_node: "a2",
    id: "conv-taxes",
    is_archived: true,
    mapping: chain(
      [
        ["root", null],
        [
          "q1",
          message(
            "q1",
            "user",
            start,
            text("Can I deduct my home office invoice from freelance income?")
          ),
        ],
        [
          "think",
          message("think", "assistant", start + 1, {
            content_type: "thoughts",
            thoughts: [{ content: "HIDDEN-REASONING", summary: "s" }],
          }),
        ],
        [
          "code",
          message(
            "code",
            "assistant",
            start + 2,
            { content_type: "code", language: "python", text: "HIDDEN-CODE" },
            { recipient: "python" }
          ),
        ],
        [
          "out",
          message("out", "tool", start + 3, {
            content_type: "execution_output",
            text: "HIDDEN-OUTPUT",
          }),
        ],
        [
          "a2",
          message(
            "a2",
            "assistant",
            start + 4,
            text(
              "Usually yes, if the room is used only for work. Keep the invoice with your records."
            )
          ),
        ],
      ],
      true
    ),
    title: "Freelance deductions",
    update_time: start + 4,
  };
};

/** Dog training, in the newer export's shape: nodes without `children`, an image and a voice message. */
const puppy = () => {
  const start = day("2026-09-20T07:30:00Z");
  return {
    conversation_id: "conv-puppy",
    create_time: start,
    current_node: "a1",
    id: "conv-puppy",
    is_archived: false,
    mapping: chain(
      [
        ["root", null],
        [
          "q1",
          message("q1", "user", start, {
            content_type: "multimodal_text",
            parts: [
              {
                asset_pointer: "file-service://file-x",
                content_type: "image_asset_pointer",
              },
              {
                content_type: "audio_transcription",
                text: "Our dog keeps chewing the sofa while we are at work.",
              },
            ],
          }),
        ],
        [
          "a1",
          message(
            "a1",
            "assistant",
            start + 5,
            text(
              "Crate training and a frozen chew toy usually stop it within two weeks."
            )
          ),
        ],
      ],
      false
    ),
    title: "",
    update_time: start + 5,
  };
};

export const conversations = () => [sourdough(), taxes(), puppy()];

/** Words that appear only in parts of the export that must be left out. */
export const HIDDEN = [
  "HIDDEN-PROFILE",
  "OLD-BRANCH",
  "HIDDEN-REASONING",
  "HIDDEN-CODE",
  "HIDDEN-OUTPUT",
];

/** A fresh data folder for one test. */
export const dataDir = () =>
  mkdtempSync(path.join(tmpdir(), "chat-history-chatgpt-"));

/** Writes a zip of `files`, deflated (or stored with `store`), as an export arrives. */
export const zip = (
  file: string,
  files: Record<string, string>,
  store = false
) => {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const body = store ? raw : deflateRawSync(raw);
    const nameBytes = Buffer.from(name);
    const sum = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04_03_4b_50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, body);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02_01_4b_50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(store ? 0 : 8, 10);
    entry.writeUInt32LE(sum, 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06_05_4b_50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(file, Buffer.concat([...locals, directory, end]));
};
