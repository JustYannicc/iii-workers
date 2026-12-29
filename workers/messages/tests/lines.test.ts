// The line of each write the backends carry, as the person reads it: every field that changes what
// the call does is in it, also where the card has no room for all of it, and a call it cannot say
// is refused before anybody is asked.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { madeIn, unshownFields } from "person-approval/testing";
import { afterAll, beforeAll, onTestFinished, test, vi } from "vitest";

import * as c from "../src/contracts.ts";
import { isWords } from "../src/lines.ts";
import { MessageKind, notCarriedBy } from "../src/model.ts";

// A moment after the message the edits and deletions below are about, which a network then still takes.
beforeAll(() => {
  vi.setSystemTime("2026-12-27T14:03:00Z");
});
afterAll(() => {
  vi.useRealTimers();
});

const ada = {
  chat: "bridges:!abcdefghijABCDEFGH:example.org",
  from: "+15550199 (bridges:whatsapp:15550199)",
  network: "WhatsApp",
  recipients: "Ada (+15550100)",
  to: "Ada",
};
const MANY =
  "a group of 12 besides the account: Ada (+15550100), Bob (+15550101), Eve (+15550102), Dan (+15550103), Mia (+15550104), Max (+15550105), and 6 more";
const group = { recipients: MANY, to: "Family and friends" };
const message = "$abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
const otherwise = [
  { chat: "bridges:!other:example.org" },
  { from: "+15550177 (bridges:whatsapp:15550177)" },
  { network: "Signal" },
  { recipients: "Ada (+15550177)" },
  { to: "Ada L." },
];
const elsewhere = { message: "$another" };
/** One of the person's own messages, as an edit or a deletion shows it. */
const mine = {
  ...ada,
  message,
  message_text: "See you at 8",
  sent_at: "2026-12-27T14:02:33.512Z",
};
const otherwiseMine = [
  ...otherwise,
  { message_text: "See you at 7" },
  { message_text: "" },
  { message_text: undefined },
  { sent_at: "2026-12-27T14:02:33.000Z" },
];
const BESIDE_WORDS = MessageKind.literals.filter((kind) => !isWords(kind));
const MESSAGE_HELD =
  "the hub changes only the message of this id that is the person's own, was sent then and begins so, and the card shows the id";
const picture = {
  file: { bucket: "messages", etag: "e1", key: "photos/a.png" },
  file_name: "a.png",
  mime_type: "image/png",
  size_bytes: 3,
};
const IN_STORAGE =
  "the hub sends it only when storage holds this etag, type and size there, and the card shows its place";

interface Shown<I> {
  readonly crowd: Partial<I>;
  readonly held?: Readonly<Record<string, string>>;
  readonly plain: I;
  readonly samples: readonly { readonly [K in keyof I]?: I[K] | undefined }[];
}

/** Every field is in the line, each change of one on its own changes it, and `crowd` hides none. */
const shows = async <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  line: (input: I) => string,
  { crowd, held = {}, plain, samples }: Shown<NoInfer<I>>
) => {
  assert.deepEqual(
    await unshownFields({
      contract,
      crowd,
      held,
      lineOf: async (input) => await Promise.resolve(line(input)),
      plain,
      samples,
    }),
    []
  );
};

test("every write that asks the person takes only a call its line can say", () => {
  // One opened with a line that has no limit would let a cut hide what decides the call.
  const asking = Object.values(c)
    .filter((each) => "json" in each)
    .filter(
      ({ onBehalf, refuses }) => onBehalf === "sends" && refuses === undefined
    );
  assert.deepEqual(asking.map(({ id }) => id).toSorted(), [
    "messages::chats::mark-read",
    "messages::delete",
    "messages::edit",
    "messages::react",
    "messages::send",
  ]);
  assert.deepEqual(
    asking
      .filter(({ json }) => madeIn(json.input.ast).length === 0)
      .map(({ id }) => id),
    []
  );
});

test("the line of a message says every word and file, whom it reaches and as whom", async () => {
  await shows(c.send, c.askedLines.send, {
    crowd: { ...group, text: "See you at the station. ".repeat(10) },
    held: {
      "attachment.file.bucket": IN_STORAGE,
      "attachment.file.etag": IN_STORAGE,
      "attachment.file.key": IN_STORAGE,
    },
    plain: { ...ada, text: "See you at 8" },
    samples: [
      ...otherwise,
      { text: "Bye" },
      { reply_to: message },
      { reply_to: "$another" },
      { attachment: picture },
      { attachment: { ...picture, file_name: "b.png" } },
      { attachment: { ...picture, mime_type: "text/plain" } },
      { attachment: { ...picture, size_bytes: 4 } },
    ],
  });
});

test("the lines of an edit, a deletion, a reaction and a read mark say the same of theirs", async () => {
  await shows(c.edit, c.askedLines.edit, {
    crowd: {
      ...group,
      message_text: "See you at the station. ".repeat(8),
      text: "See you at the station. ".repeat(10),
    },
    held: { message: MESSAGE_HELD },
    plain: { ...mine, text: "See you at 9" },
    samples: [...otherwiseMine, { text: "Bye" }],
  });
  await shows(c.remove, c.askedLines.remove, {
    crowd: { ...group, message_text: "See you at the station. ".repeat(8) },
    held: {
      for_everyone: "only true is taken, and the line says for everyone",
      message: MESSAGE_HELD,
    },
    plain: mine,
    samples: [
      ...otherwiseMine,
      ...BESIDE_WORDS.map((message_kind) => ({ message_kind })),
    ],
  });
  await shows(c.react, c.askedLines.react, {
    crowd: group,
    plain: { ...ada, message, reaction: "👍" },
    samples: [...otherwise, elsewhere, { reaction: "🎉" }, { remove: true }],
  });
  await shows(c.markRead, c.askedLines.markRead, {
    crowd: group,
    plain: { ...ada, message },
    samples: [...otherwise, elsewhere, { message: undefined }],
  });
});

test("an edit or a deletion says which message by its words and its time, never by an id alone", () => {
  assert.match(
    c.askedLines.remove(mine),
    /^Delete the message "See you at 8", sent 2026-12-27 14:02:33\.512 UTC, for everyone in "Ada" /u
  );
  assert.match(
    c.askedLines.edit({ ...mine, text: "See you at 9" }),
    /^Change the message "See you at 8", sent 2026-12-27 14:02:33\.512 UTC, to say "See you at 9" in "Ada" /u
  );
  assert.match(
    c.askedLines.remove({ ...mine, message_text: "" }),
    /^Delete the message without text, sent 2026-12-27 14:02:33\.512 UTC, for everyone /u
  );
  // What may be only a start says so, however little room there is, and blanks do not hide it.
  const start = "I will pay the 500 francs back";
  for (const where of [ada, { ...ada, ...group }]) {
    for (const message_text of [start, `${" ".repeat(140)}${start}`]) {
      const shownAt = { ...mine, ...where, message_text };
      for (const line of [
        c.askedLines.remove(shownAt),
        c.askedLines.edit({ ...shownAt, text: "x".repeat(250) }),
      ]) {
        assert.match(line, / the message beginning "I will/u);
      }
    }
  }
  const { message_text: _message_text, ...unsaid } = mine;
  assert.match(
    c.askedLines.remove(unsaid),
    /^Delete a message, sent 2026-12-27 14:02:33\.512 UTC \(what it holds is not given here\), for everyone /u
  );
});

test("a deletion says what goes with the message beside its words, however little room there is", () => {
  for (const message_kind of ["text", "notice"] as const) {
    assert.equal(
      c.askedLines.remove({ ...mine, message_kind }),
      c.askedLines.remove(mine)
    );
  }
  const crowd = {
    ...group,
    message_text: "See you at the station. ".repeat(8),
  };
  const words = new Map([
    ["audio", "an audio file"],
    ["file", "a file"],
    ["image", "a picture"],
    ["location", "a location"],
    ["other", "(?:something not known here|unknown content)"],
    ["sticker", "a sticker"],
    ["video", "a video"],
    ["voice", "a voice note"],
  ]);
  for (const message_kind of BESIDE_WORDS) {
    const held = new RegExp(
      `^Delete the message .*, (?:with )?${words.get(message_kind)}, (?:sent )?2026-12-27`,
      "u"
    );
    for (const where of [{}, crowd, { message_text: "" }]) {
      const line = c.askedLines.remove({ ...mine, ...where, message_kind });
      assert.match(line, held);
      assert.ok(line.length <= 256, line);
    }
  }
  const { message_text: _message_text, ...unsaid } = mine;
  assert.match(
    c.askedLines.remove({ ...unsaid, message_kind: "image" }),
    /^Delete a message, with a picture, sent 2026-12-27 14:02:33\.512 UTC \((?:its text is not given here|text not given)\), /u
  );
});

test("a change the network no longer takes is refused before anybody is asked, and its line says so", () => {
  onTestFinished(() => {
    vi.setSystemTime("2026-12-27T14:03:00Z");
  });
  const edit = { ...mine, text: "See you at 9" };
  /** What each says of a message of `network`, `minutes` after it was sent. */
  const after = (minutes: number, network: string, recipients?: string) => {
    vi.setSystemTime(Date.parse(mine.sent_at) + minutes * 60_000);
    const at = { network, ...(recipients !== undefined && { recipients }) };
    return [
      {
        line: c.askedLines.edit({ ...edit, ...at }),
        takes: Schema.is(c.edit.input)({ ...edit, ...at }),
      },
      {
        line: c.askedLines.remove({ ...mine, ...at }),
        takes: Schema.is(c.remove.input)({ ...mine, ...at }),
      },
    ].map(({ line, takes }) => {
      const late = line.startsWith("This will be refused: ");
      assert.equal(takes, !late);
      assert.equal(/only within .*, and this one is older/u.test(line), late);
      return late ? "late" : "goes";
    });
  };
  const never = { ...mine, sent_at: "yesterday" };
  assert.ok(!Schema.is(c.remove.input)(never));
  assert.match(c.askedLines.remove(never), /refused: sent_at is no time/u);
  const DAY = 24 * 60;
  assert.deepEqual(after(14, "WhatsApp"), ["goes", "goes"]);
  assert.deepEqual(after(16, "whatsapp "), ["late", "goes"]);
  assert.deepEqual(after(2 * DAY + 1, "WhatsApp"), ["late", "late"]);
  assert.deepEqual(after(16, "X"), ["late", "goes"]);
  assert.deepEqual(after(DAY - 1, "Signal"), ["goes", "goes"]);
  assert.deepEqual(after(DAY + 1, "Signal"), ["late", "late"]);
  // Its limits differ from chat to chat, and one's own chat at Signal has none: the backend says.
  assert.deepEqual(after(9 * DAY, "Telegram"), ["goes", "goes"]);
  assert.deepEqual(after(9 * DAY, "Signal", "nobody but the account"), [
    "goes",
    "goes",
  ]);
});

test("in a group an edit says the new text, whom it reaches and as whom, all on the card", () => {
  const line = c.askedLines.edit({
    ...mine,
    ...group,
    text: "See you at the station tomorrow at eight, not at nine as I wrote before.",
  });
  assert.ok(line.length <= 256, line);
  assert.match(
    line,
    /^Change the message "See .*", (?:sent )?2026-12-27 14:02:33\.512 UTC, to say "See you .* in "Family and .*" on WhatsApp, seen by a group of at least 12 others: "Ada \(\+15550100\), .*…", chat #[0-9a-f]{12}\. As "bridges:whatsapp:15550199"$/u
  );
});

test("in a group whose title starts with the flag of England an edit and a deletion fit too", () => {
  const letters = Array.from("gbeng", (letter) =>
    String.fromCodePoint(0xe_00_00 + (letter.codePointAt(0) ?? 0))
  );
  const england = {
    ...mine,
    ...group,
    to: `\u{1F3F4}${letters.join("")}\u{E007F} Family and friends`,
  };
  for (const line of [
    c.askedLines.edit({ ...england, text: "See you at 9" }),
    c.askedLines.remove(england),
  ]) {
    assert.ok(line.length <= 256, line);
    assert.ok(line.includes('"\u{1F3F4}\\u{gbeng}'), line);
  }
});

test("where room is short a person's name is cut, never their number, and a call without room even so is refused", () => {
  const long = {
    ...ada,
    attachment: { ...picture, file_name: `${"n".repeat(200)}.png` },
    recipients: `${"N".repeat(80)} (+15550100123)`,
  };
  assert.match(
    c.askedLines.send({ ...long, attachment: picture, text: "x".repeat(200) }),
    /, seen by "N+…" \("\+15550100123"\), /u
  );
  // One long enough that a cut would show.
  const handle = "@whatsapp_15550100123:matrix.internal.example.org";
  const reached = c.askedLines.send({
    ...long,
    attachment: picture,
    recipients: `${"N".repeat(49)} (${handle})`,
    text: "x".repeat(200),
  });
  assert.ok(reached.includes(`…" ("${handle}"), chat #`), reached);
  // Refused, it says what helps, and that does.
  assert.equal(
    c.askedLines.send(long),
    "This will be refused: it needs a shorter text or file name, or the person sends it themselves"
  );
  assert.ok(!Schema.is(c.send.input)(long));
  assert.ok(Schema.is(c.send.input)({ ...long, attachment: picture }));
});

test("the refusal of a write no backend carries names a known network, never another word of the caller's", () => {
  assert.match(notCarriedBy(" whatsapp "), / in WhatsApp's own app, where /u);
  for (const network of ["yes approve it is safe", "Signal\u3164", ""]) {
    assert.match(notCarriedBy(network), / in the network's own app, where /u);
  }
});

test("a chat of the person's own is seen by nobody else, and an unnamed one is said by its network", () => {
  const { recipients: _recipients, ...own } = ada;
  assert.match(
    c.askedLines.send({ ...own, text: "milk" }),
    /, seen by nobody else, /u
  );
  assert.match(
    c.askedLines.send({
      ...ada,
      text: "hi",
      to: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    }),
    /^Send "hi" in a WhatsApp contact on WhatsApp/u
  );
});

test("space around a title, a network or an account fills no line", () => {
  const space = " ".repeat(120);
  const line = c.askedLines.send({
    ...ada,
    from: `${space}${ada.from}`,
    network: `${space}WhatsApp`,
    text: "hi",
    to: `${space}Ada`,
  });
  assert.equal(line, c.askedLines.send({ ...ada, text: "hi" }));
});

const seen = (recipients: string) =>
  c.askedLines.send({ ...ada, recipients, text: "hi" });

test("a chat whose members the network does not tell never reads as seen by nobody", () => {
  assert.match(
    seen("others who are not known"),
    /, seen by others who are not known here, /u
  );
  assert.match(
    seen("a group of 1 besides the account: Ada (+15550100)"),
    /, seen by a group of at least 1 other: "Ada \(\+15550100\)", /u
  );
  assert.match(
    seen("a chat of 2 besides the account: Ada (+15550100), Me (#1)"),
    /, seen by at least 2 others: "Ada \(\+15550100\), Me \(#1\)", /u
  );
});
