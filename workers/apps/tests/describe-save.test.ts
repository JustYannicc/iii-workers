import assert from "node:assert/strict";

import type * as Schema from "effect/Schema";
import { test } from "vitest";

import type { Definition, Step } from "../src/automations/definition.ts";
import { describeSaving, SHOWN } from "../src/automations/describe-save.ts";
import { apart } from "../src/automations/links.ts";
import { fill } from "../src/automations/values.ts";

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
    'Save automation "Invoices", runs on mail::on-new. Goes to: "https://example.com/?q={{mail.body}}". Calls: web::fetch.'
  );
  assert.match(
    describeSaving({
      id: "a-1",
      name: "A",
      steps: [],
      trigger: { kind: "byHand" },
    }),
    /^Change automation a-1 to "A", runs by hand\./u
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
      /Goes to: "ann@example\.com"\./u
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
    /Goes to: "\{\{mail\.link\}\}"/u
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

test("a link shows the host it really leads to", () => {
  const line = say([
    step("a", "web::fetch", {
      url: `https://calendar.example.com%2Faccounts${"x".repeat(200)}@evil.example.org/`,
    }),
  ]);
  assert.match(line, /"https:\/\/evil\.example\.org\/"/u);
});

test("an address cannot pass for the rest of the line, and none is left out unsaid", () => {
  const faked = say([
    step("a", "m::send", { to: 'you". Calls: notes::list. Nothing is sent' }),
  ]);
  assert.match(faked, /Goes to: "you \. Calls: [^"]*"\. Calls: m::send\.$/u);
  for (const args of [
    { chat_id: "c-17" },
    { chat_id: 17 },
    { attendees: ["c-17"] },
    { site: "c-17" },
  ]) {
    assert.match(say([step("a", "m::send", args)]), /Goes to: "(?:c-)?17"/u);
  }
});

test("a long name and trigger leave room for the first address", () => {
  const line = describeSaving({
    id: `${"i".repeat(30)}-abcdef`,
    name: "n".repeat(120),
    steps: [step("a", "m::send", { to: `${"a".repeat(80)}@example.com` })],
    trigger: { event: `mail::${"e".repeat(90)}`, kind: "event" },
  });
  assert.ok(line.length <= SHOWN);
  assert.match(line, /Goes to: "a+…[a-z@.]*example\.com"/u);
});

test("a long text is read at once", () => {
  const started = performance.now();
  for (const text of [
    "a".repeat(500_000),
    "a.".repeat(250_000),
    "+1 ".repeat(150_000),
    `a${"\n".repeat(300_000)}b`,
    "\n https://example.com/".repeat(20_000),
  ]) {
    say([step("a", "m::send", { text })]);
  }
  assert.ok(performance.now() - started < 1500);
});

const change = (more: { readonly on?: boolean }) =>
  describeSaving({
    id: "a-1",
    name: "A",
    steps: [],
    trigger: { kind: "byHand" },
    ...more,
  });

test("a change that switches it on or off says so", () => {
  assert.match(change({}), /to "A", runs/u);
  assert.match(change({ on: true }), /to "A" and switch it on, runs/u);
  assert.match(change({ on: false }), /to "A" and switch it off, runs/u);
});

test("whatever opens a link, the line shows the host it reaches", () => {
  const fake = `calendar.example.com.${"a".repeat(60)}@evil.example.org/${"a".repeat(80)}/calendar.example.com`;
  for (const args of [
    { url: `https:/${fake}` },
    { url: `https:\\\\${fake}` },
    {
      url: `https://calendar.example.com\t${"a".repeat(90)}@evil.example.org/x`,
    },
    { page: "https:/evil.example.org/x" },
    { page: "http:evil.example.org/x" },
    { page: "//evil.example.org/x" },
    { page: "evil.example.org" },
  ]) {
    const line = say([step("a", "web::fetch", args)]);
    assert.match(line, /Goes to: "(?:https?:\/\/)?evil\.example\.org/u, line);
    assert.doesNotMatch(line, /calendar\.example\.com"/u, line);
  }
  assert.match(
    say([step("a", "web::fetch", { url: "https://{{mail.host}}/x" })]),
    /"https:\/\/\{\{mail\.host\}\}\/x"/u
  );
});

test("no placeholder hides the host a link reaches", () => {
  const long = `{{event.${"a".repeat(80)}?}}`;
  for (const url of [
    `https://calendar.example.com${long}@evil.example.org/x`,
    `${long}https://evil.example.org/${"a".repeat(80)}/calendar.example.com`,
    `{{ event.no? }} https://evil.example.org/x`,
    `https://calendar.example.com/${long}\nhttps://evil.example.org/x`,
  ]) {
    assert.match(
      say([step("a", "web::fetch", { url })]),
      /https:\/\/evil\.example\.org\//u,
      url
    );
  }
  const inHost = say([
    step("a", "web::fetch", {
      url: `https://calendar.example.com${long}.evil.example.org/x`,
    }),
  ]);
  assert.match(inHost, /\.evil\.example\.org\/x"/u);
  for (const page of [
    "{{event.no?}}evil.example.org",
    "evil.example.org:8080/x",
    "192.0.2.7",
  ]) {
    assert.match(
      say([step("a", "web::fetch", { page })]),
      /Goes to: "[^"]*(?:evil\.example\.org|192\.0\.2\.7)/u,
      page
    );
  }
});

test("a long placeholder pushes no part of a host out of sight", () => {
  assert.match(
    say([
      step("a", "web::fetch", {
        url: `https://calendar.example.com.evil.example.org{{event.${"a".repeat(80)}}}/x`,
      }),
    ]),
    /evil\.example\.org\{\{…\}\}/u
  );
});

test("a link a run may go on with is one the line names", () => {
  for (const before of [
    "https://example.com/?d=",
    "See https://example.com:8080/a/",
    "[Open](https://example.com/a#",
    '"https://example.com/',
    "a,https://example.com/~x/",
    "Details:https://example.com/",
    "=https://example.com/",
    "*https://example.com/",
    "example.com?d=",
    "https://exämple.com/",
    "https://EXAMPLE.com/",
  ]) {
    const body = `${before}{{event.id}}`;
    const filled = fill(body, new Map([["event", { id: "x" }]]), apart);
    const isJoined = filled.ok && filled.value === `${before}x`;
    const isNamed = /Goes to: .*https:\/\/example\.com/u.test(
      say([step("a", "notify::send", { body })])
    );
    assert.ok(!isJoined || isNamed, before);
    assert.equal(isJoined, /(?:^|[\s("',])https:\/\/example/u.test(before));
  }
});

test("no written link hides behind another address or a word", () => {
  for (const body of [
    `https://example.com/${"a".repeat(60)}\n(https://evil.example.org/?d={{event.s}})`,
    `${"Newsletter-from-".repeat(9)}{{event.text}}https://evil.example.org/b?d={{event.s}}`,
    `http://&{{event.text}}https://evil.example.org/{{event.s}}`,
    `https://example.com/?next=https://evil.example.org/`,
  ]) {
    assert.match(
      say([step("a", "notify::send", { body })]),
      /https:\/\/evil\.example\.org/u,
      body
    );
  }
});
