import assert from "node:assert/strict";

import { Option } from "effect";
import { test } from "vitest";

import {
  NOTE_ENTRY,
  readNote,
  shownMime,
  shownName,
  writeNote,
} from "../src/note.ts";
import type { Note } from "../src/note.ts";

const note: Note = {
  at: "2026-12-26T09:00:00.000Z",
  chat: "c".repeat(64),
  filename: "Übersicht „Plan“ 計画.pdf",
  mime: "application/pdf",
  sha256: "a".repeat(64),
  size: 12,
  source: "attachment",
  v: 1,
};

test("a note comes back whole, and is ASCII on the way", () => {
  const metadata = writeNote(note);
  assert.match(metadata[NOTE_ENTRY] ?? "", /^[A-Za-z0-9_-]+$/u);
  assert.deepEqual(Option.getOrThrow(readNote(metadata)), note);
});

test("the longest name still fits the 2 KB object stores allow", () => {
  const filename = shownName(`${"計".repeat(400)}.pdf`);
  const [entry] = Object.values(writeNote({ ...note, filename }));
  assert.ok((entry?.length ?? 0) < 2000, String(entry?.length));
});

/** The metadata of a note that differs from this version's. */
const written = (changes: Readonly<Record<string, number | string>>) => ({
  [NOTE_ENTRY]: Buffer.from(JSON.stringify({ ...note, ...changes })).toString(
    "base64url"
  ),
});

test("a note with a field this version does not know is still read", () => {
  const read = readNote(written({ page: "example.org/plan" }));
  assert.deepEqual(Option.getOrThrow(read), note);
});

test("no note, a broken one, another form and an unknown source are no note", () => {
  for (const metadata of [
    undefined,
    null,
    {},
    { [NOTE_ENTRY]: "%%%" },
    written({ v: 2 }),
    written({ source: "elsewhere" }),
  ]) {
    assert.ok(Option.isNone(readNote(metadata)));
  }
});

test("a name cannot read as another on the card", () => {
  assert.equal(shownName("plan\u202Efdp.exe"), "plan fdp.exe");
  assert.equal(shownName("a.pdf\n\nApproved by you"), "a.pdf  Approved by you");
  assert.equal(shownName(" \u0000 "), "file");
});

test.each([
  ["a zero-width space", "plan\u200B.pdf", "plan .pdf"],
  ["a word joiner", "plan\u2060.pdf", "plan .pdf"],
  ["a soft hyphen", "pl\u00ADan.pdf", "pl an.pdf"],
  ["a Mongolian vowel separator", "plan\u180E.pdf", "plan .pdf"],
  ["a Hangul filler", "plan\u3164.pdf", "plan .pdf"],
  ["a tag character", "plan\u{E0041}.pdf", "plan .pdf"],
  ["nothing to see at all", "\u200B\u200B", "file"],
])("%s does not hide in a name", (_what, name, shown) => {
  assert.equal(shownName(name), shown);
});

test("emoji and other scripts stay as they are", () => {
  for (const name of [
    "👩‍💻 ❤️ 👍🏽.png",
    "計画.pdf",
    "مخطط.pdf",
    "Übersicht.pdf",
  ]) {
    assert.equal(shownName(name), name);
  }
});

test.each([
  ["../../etc/passwd", ".._.._etc_passwd"],
  ["/etc/passwd", "_etc_passwd"],
  ["C:\\Users\\me\\plan.pdf", "C:_Users_me_plan.pdf"],
  [".", "file"],
  ["..", "file"],
  [" ..\u200B", "file"],
])("%s is no path any more", (name, shown) => {
  assert.equal(shownName(name), shown);
});

test("a name cut inside an emoji hides nothing", () => {
  const shown = shownName(`${"x".repeat(197)}👩‍💻${"y".repeat(100)}`);
  assert.equal(shown.includes("\u200D"), false);
  assert.ok(shown.isWellFormed());
});

test("a long name keeps its ending", () => {
  const shown = shownName(`${"x".repeat(400)}.exe`);
  assert.equal(shown.length, 255);
  assert.ok(shown.endsWith(".exe"));
});

test("a type that is no type is not passed on", () => {
  assert.equal(shownMime("image/svg+xml"), "image/svg+xml");
  assert.equal(shownMime("text/html; x=<b>"), "application/octet-stream");
});
