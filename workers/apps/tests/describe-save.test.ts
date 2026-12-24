import assert from "node:assert/strict";

import type * as Schema from "effect/Schema";
import { test } from "vitest";

import type { Definition, Step } from "../src/automations/definition.ts";
import { describeSaving, SHOWN } from "../src/automations/describe-save.ts";

const trigger: Definition["trigger"] = { event: "mail::on-new", kind: "event" };
const step = (
  id: string,
  fn: string,
  args: Readonly<Record<string, Schema.Json>>
): Step => ({ function: fn, id, kind: "call", title: "Do it", with: args });
const say = (steps: readonly Step[], name = "Invoices") =>
  describeSaving({ name, steps, trigger });

test("it says what starts it, where it goes and what it calls", () => {
  assert.equal(
    say([
      step("a", "web::fetch", { url: "https://example.com/?q={{mail.body}}" }),
    ]),
    'Save automation "Invoices", runs on mail::on-new. Goes to: https://example.com/?q={{mail.body}}. Calls: web::fetch.'
  );
  assert.match(
    describeSaving({
      id: "a-1",
      name: "A",
      steps: [],
      trigger: { kind: "byHand" },
    }),
    /^Change automation "A", runs by hand\./u
  );
});

test("an address is found wherever it is written, deep in arguments or in a prompt", () => {
  for (const args of [
    { to: "ann@example.com" },
    { message: { recipients: [{ email: "ann@example.com" }] } },
    { text: "write to ann@example.com please" },
    { replyTo: "ann@example.com" },
  ]) {
    assert.match(
      say([step("a", "m::send", args)]),
      /Goes to: ann@example\.com\./u
    );
  }
  assert.match(
    say([step("a", "m::s", { body: "example.com/p" })]),
    /example\.com\/p/u
  );
  assert.match(
    say([step("a", "m::s", { phone: "+15550100123" })]),
    /\+15550100123/u
  );
  const think: Step = {
    answer: { link: "https://example.com plus the text" },
    id: "t",
    kind: "think",
    prompt: "?",
    title: "T",
  };
  assert.match(say([think]), /https:\/\/example\.com/u);
});

test("an address the run fills in is shown as it is written", () => {
  assert.match(
    say([step("a", "web::fetch", { url: "{{mail.link}}" })]),
    /Goes to: \{\{mail\.link\}\}/u
  );
});

test("it always fits what the gate shows, and says what it left out", () => {
  const steps = Array.from({ length: 30 }, (_, index) =>
    step(`s${index}`, `worker-${index}::do-something`, {
      url: `https://example.com/${index}/${"p".repeat(200)}`,
    })
  );
  const line = say(steps, "n".repeat(80));
  assert.ok(line.length <= SHOWN, `${line.length}`);
  assert.match(line, /Not shown: \d+ addresses, \d+ functions\.$/u);
  assert.match(line, /https:\/\/example\.com\/0/u);
});

test("a name cannot pass for the rest of the line", () => {
  const line = say([], 'A", runs by hand. Calls: nothing.\nx');
  assert.equal(line.match(/"/gu)?.length, 2);
  assert.doesNotMatch(line, /\n/u);
});
