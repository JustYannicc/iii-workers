// The line of each write the backends carry, as the person reads it: every field that changes what
// the call does is in it, also where the card has no room for all of it, and a call it cannot say
// is refused before anybody is asked.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import * as c from "../src/contracts.ts";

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
    crowd: { ...group, text: "See you at the station. ".repeat(10) },
    plain: { ...ada, message, text: "See you at 9" },
    samples: [...otherwise, elsewhere, { text: "Bye" }],
  });
  await shows(c.remove, c.askedLines.remove, {
    crowd: group,
    held: {
      for_everyone: "only true is taken, and the line says for everyone",
    },
    plain: { ...ada, message },
    samples: [...otherwise, elsewhere],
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

test("in a group an edit says the new text, whom it reaches and as whom, all on the card", () => {
  const line = c.askedLines.edit({
    ...ada,
    ...group,
    message,
    text: "See you at the station tomorrow at eight, not at nine as I wrote before.",
  });
  assert.ok(line.length <= 256, line);
  assert.match(
    line,
    /^Change message #[0-9a-f]{12} to say "See you at the station .* in "Family and friends" on WhatsApp, seen by a group of at least 12 others: "Ada \(\+15550100\), .*…", chat #[0-9a-f]{12}\. As "bridges:whatsapp:15550199"$/u
  );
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
  assert.match(c.askedLines.send(long), /^This will be refused: /u);
  assert.ok(!Schema.is(c.send.input)(long));
  assert.ok(Schema.is(c.send.input)({ ...long, attachment: picture }));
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
