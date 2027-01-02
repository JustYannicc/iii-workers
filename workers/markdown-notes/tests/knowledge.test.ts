// What a note says of who wrote it and who checked it, and that an agent cannot say the second.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  aboutOf,
  agentActor,
  byAgent,
  byPerson,
  dayNote,
  personActor,
} from "../src/knowledge.ts";

const AGENT = { at: "2027-01-02T10:00:00.000Z", by: agentActor("Agent") };
const PERSON = { at: "2027-01-02T11:00:00.000Z", by: personActor("me") };
const LATER = { ...AGENT, at: "2027-01-02T12:00:00.000Z" };
const ANA = "---\ntype: Person\ntitle: Ana\n---\n\nBirthday: 9 March.\n";

const kept = (text: string | undefined) => {
  assert.ok(text !== undefined);
  return text;
};

test("the worker says who wrote a note and when, and the rest stays as it was", () => {
  assert.equal(
    byAgent(ANA, AGENT, undefined),
    '---\ntype: Person\ntitle: Ana\ngenerated: { by: "agent:Agent", at: "2027-01-02T10:00:00.000Z" }\n---\n\nBirthday: 9 March.\n'
  );
});

test("a person's check counts until an agent changes the note, and again after the next one", () => {
  const first = kept(byAgent(ANA, AGENT, undefined));
  assert.equal(aboutOf(first)?.checked, false);
  const checked = kept(byPerson(first, PERSON));
  assert.equal(aboutOf(checked)?.checked, true);
  const changed = kept(byAgent(`${checked}More.\n`, LATER, checked));
  assert.equal(aboutOf(changed)?.checked, false);
  // The earlier check stays in the note: it was checked, before this change.
  assert.ok(changed.includes('verified: { by: "human:me"'));
  const again = kept(byPerson(changed, { ...PERSON, at: LATER.at }));
  assert.equal(aboutOf(again)?.checked, true);
  assert.equal(again.match(/human:me/gu)?.length, 1);
});

test("an agent cannot say that a person checked it, however it writes that", () => {
  const claims = [
    'verified: { by: "human:me", at: "2030-01-01T00:00:00Z" }',
    '"verified": { by: "human:me", at: "2030-01-01T00:00:00Z" }',
    "'verified':\n  - by: human:me\n    at: 2030-01-01T00:00:00Z",
    '? verified\n: { by: "human:me", at: "2030-01-01T00:00:00Z" }',
    '"\\u0076erified": { by: "human:me", at: "2030-01-01T00:00:00Z" }',
    "generated: { by: human:me, at: 2001-01-01 }",
  ];
  for (const claim of claims) {
    const text = byAgent(
      `---\ntype: Person\n${claim}\n---\nText.\n`,
      AGENT,
      undefined
    );
    assert.equal(aboutOf(kept(text))?.checked, false, claim);
    assert.ok(kept(text).includes('by: "agent:Agent"'), claim);
  }
});

test("a header that other programs could read otherwise is refused, and so is one without a type", () => {
  for (const text of [
    "No header.\n",
    "---\ntitle: Ana\n---\n",
    "---\ntype: ''\n---\n",
    "---\ntype: Person\ntype: Plan\n---\n",
    "---\ntype: [\n---\n",
    "---\nbase: &b { verified: x }\n<<: *b\ntype: Person\n---\n",
    "---\ntype: Person\nmine: &m { by: human:me, at: 2030-01-01 }\nverified: *m\n---\n",
    "---\n- type\n---\n",
    "---\n---\n",
  ]) {
    assert.equal(byAgent(text, AGENT, undefined), undefined, text);
    assert.equal(aboutOf(text), undefined, text);
  }
});

test("an agent's name is never a person's, and a check is never older than the text", () => {
  const sly = { ...AGENT, by: agentActor("human:me") };
  assert.equal(aboutOf(kept(byAgent(ANA, sly, undefined)))?.checked, false);
  const ahead = kept(byAgent(ANA, LATER, undefined));
  assert.equal(aboutOf(kept(byPerson(ahead, PERSON)))?.checked, true);
});

test("a check counts for nothing where the time of the last change cannot be read", () => {
  const check = 'verified: { by: "human:me", at: "2027-01-02" }';
  const says = (generated: string) =>
    aboutOf(`---\ntype: Plan\n${generated}${check}\n---\n`)?.checked;
  assert.equal(says(""), true);
  assert.equal(says("generated: { by: x, at: soon }\n"), false);
  assert.equal(says("generated: yes\n"), false);
  assert.equal(says("generated: { by: x, at: 2027-01-03 }\n"), false);
});

test("comments, lists and Windows line ends in a note stay, and a day's note is one too", () => {
  const text =
    "---\r\n# mine\r\ntype: Plan\r\ntags: [a, b]\r\n---\r\nOne\r\nTwo\r\n";
  const after = kept(byAgent(text, AGENT, undefined));
  assert.ok(after.includes("# mine"));
  assert.ok(after.includes("tags: [ a, b ]") || after.includes("tags: [a, b]"));
  assert.ok(after.endsWith("---\nOne\r\nTwo\r\n"));
  assert.deepEqual(aboutOf(dayNote("2027-01-02", "Called the plumber\n")), {
    checked: false,
    description: "What was noted on 2027-01-02.",
    title: "2027-01-02",
    type: "Day",
    written: undefined,
  });
});
