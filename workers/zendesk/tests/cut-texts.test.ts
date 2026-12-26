// How a text is shortened in the line a person approves: never inside an address, and with a word of the
// links nobody is shown, which goes before a call is refused for it.
import assert from "node:assert/strict";

import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { cut, quoted } from "../src/words.ts";
import { changes } from "./changes.ts";
import { linesOf } from "./gate.ts";

const HOST = "login.example.com.other.example.org";
const LENGTHS = Array.from({ length: 60 }, (_, at) => at + 8);

test("a text is never cut inside a link, a host or a mail address", () => {
  for (const text of [
    `Our sheet: https://${HOST}/x for all of you`,
    `Please open ${HOST} today or tomorrow`,
    `Write to ada@${HOST} today or tomorrow`,
    `See [our sheet](https://${HOST}/x) for the figures`,
  ]) {
    for (const most of LENGTHS) {
      for (const line of [cut(text, most), quoted(text, most)]) {
        assert.ok(!/login|ada/u.test(line) || line.includes(HOST), line);
      }
    }
  }
});

test("a text that is cut says that links follow, with its length or alone", () => {
  const text = `Our sheet: https://${HOST}/x for all of you`;
  assert.equal(
    quoted(text, 30),
    '"Our sheet:…" (71 characters, a link follows)'
  );
  assert.equal(cut(text, 30), '"Our sheet:…" (a link follows)');
  assert.equal(
    quoted("Road trip to the north", 14),
    '"Road trip t…" (22 characters)'
  );
});

const ROAD = "Road trip ".repeat(20);
const LINK = `Our sheet: https://${HOST}/x `.padEnd(ROAD.length, "and more ");
const isRefused = (line: string) => /refused/u.test(line);

test("no call is refused for the words about its links: every function's fullest calls", async () => {
  for (const one of changes) {
    // oxlint-disable-next-line no-await-in-loop -- one function after the other.
    const [plain, linked] = await Promise.all([
      one.samples(ROAD),
      one.samples(LINK),
    ]);
    for (const [at, [sample, line]] of linked.entries()) {
      assert.ok(line.length <= 256, line);
      assert.ok(!/login/u.test(line) || line.includes(HOST), line);
      assert.ok(
        !isRefused(line) || isRefused(plain[at]?.[1] ?? ""),
        `${one.id}, ${sample}: ${line}`
      );
    }
  }
});

/** A reply that copies in somebody with so long a name. */
const replyTo = (body: string, name: number) => ({
  account: "work",
  body,
  cc_now: [`${"b".repeat(name)}@example.com`],
  public: true,
  requester_now: "ada@example.com",
  subject_now: "Printer jam",
  ticket_id: 7,
});
const read = async (body: string) =>
  await linesOf(
    contracts.describeCreateComment,
    Array.from({ length: 160 }, (_, at) => replyTo(body, at + 1))
  );
test("a fuller and fuller line keeps those words until it has no room for them, and goes on without", async () => {
  const [plain, linked] = await Promise.all([read(ROAD), read(LINK)]);
  const says = linked.map((line) => line.includes("a link follows"));
  // From where the link itself has no room any more.
  const from = linked.findIndex((line) => !line.includes(HOST));
  const until = says.lastIndexOf(true);
  assert.ok(from !== -1 && until > from);
  assert.ok(says.slice(from, until).every(Boolean));
  assert.ok(!isRefused(linked[until + 1] ?? "refused"));
  assert.ok(isRefused(linked.at(-1) ?? ""));
  for (const [at, line] of linked.entries()) {
    assert.ok(!isRefused(line) || isRefused(plain[at] ?? ""), line);
  }
});
