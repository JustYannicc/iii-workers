import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { test } from "vitest";

import { DefinitionSchema } from "../src/automations/definition.ts";
import type { Definition, Step } from "../src/automations/definition.ts";
import {
  cutEnd,
  describeRunning,
  describeSaving,
  describeSwitching,
  SHOWN,
} from "../src/automations/describe-save.ts";
import { differences } from "../src/automations/differences.ts";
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

const lines: Step = {
  as: "it",
  id: "lines",
  kind: "collect",
  list: "{{event.items}}",
  onlyIf: { is: true, value: "{{it.isNew}}" },
  text: "{{it.name}}",
  title: "Lines",
};
const { onlyIf: _condition, ...unguarded } = lines;
const asks: Step = {
  id: "ok",
  kind: "ask",
  options: ["Yes", "No"],
  question: "Send it?",
  title: "Ask",
};
const when = { all: [{ exists: true, value: "{{event.a}}" }] };
const inIf = (steps: readonly Step[], more: Partial<Definition> = {}) => ({
  mostRunsPerHour: 5,
  steps: [
    lines,
    { id: "choice", kind: "if", title: "?", when, yes: steps } as const,
    step("send", "m::send", { query: "is:unread", to: "ann@example.com" }),
  ],
  trigger: { ...trigger, where: { from: "ann", place: "inbox" } },
  ...more,
});

const readDefinition = Schema.decodeUnknownSync(DefinitionSchema);
const named = { description: "", name: "A" };

test("whatever a change makes different is named, what is gone first", () => {
  const was = inIf([asks]);
  const { mostRunsPerHour: _limit, ...unlimited } = was;
  const [, choice, send] = was.steps;
  for (const [now, said] of [
    [was, []],
    [unlimited, ["limit 5 gone"]],
    [{ ...was, mostRunsPerHour: 1000 }, ["limit 5 to 1000"]],
    [
      { ...was, trigger: { ...trigger, where: { from: "bob" } } },
      ['filter "place" gone', 'filter "from"'],
    ],
    [
      { ...was, steps: [unguarded, ...was.steps.slice(1)] },
      ['condition of "lines" gone'],
    ],
    [inIf([]), ['step "ok" gone']],
    [inIf([step("ok", "a::b", {})]), ['step "ok" is now call']],
    [
      { ...was, steps: [lines, asks, inIf([]).steps[1], send] },
      ['place of "ok"', "order of steps"],
    ],
    [
      { ...was, steps: [lines, { ...choice, when: { any: [] } }, send] },
      ['condition of "choice"'],
    ],
    [
      {
        ...was,
        steps: [
          ...was.steps.slice(0, 2),
          { ...send, ifItFails: "goOn", with: { cc: "x", to: "bob" } },
          step("more", "a::b", {}),
        ],
      },
      [
        '"query" of "send" gone',
        '"to" of "send"',
        'way to fail of "send" new',
        '"cc" of "send" new',
        'step "more" new',
      ],
    ],
  ] as const) {
    assert.deepEqual(
      differences(was, readDefinition({ ...named, ...now })),
      said,
      JSON.stringify(said)
    );
  }
});

test("the same thing written in another order is no change", () => {
  const now = inIf([asks], {
    trigger: { ...trigger, where: { place: "inbox", from: "ann" } },
  });
  assert.deepEqual(differences(inIf([asks]), now), []);
  const [was, turned] = [
    { is: 1, value: "{{event.a}}" },
    { value: "{{event.a}}", is: 1 },
  ].map((onlyIf) => ({ steps: [{ ...lines, onlyIf }], trigger }));
  assert.ok(was !== undefined && turned !== undefined);
  assert.deepEqual(differences(was, turned), []);
});

test("a change never costs the first address its place, and is counted when it is long", () => {
  const address = "bookkeeping@example.com";
  const long = {
    id: "weekly-invoices-for-bookkeeper-a1b2c3",
    name: "Weekly invoices for bookkeeper",
    on: true,
    steps: [step("a", "gmail::messages::send", { to: address })],
    trigger: {
      at: "0 9 * * 1-5",
      kind: "schedule",
      timezone: "Europe/Berlin",
    },
  } as const;
  const gone = [
    "limit 3 gone",
    "step findInvoices gone",
    "step readAttachments gone",
  ];
  const alone = describeSaving({ ...long, on: false });
  assert.match(alone, /Goes to: "bookkeeping@example\.com"\./u);
  for (const changes of [gone, "unread"] as const) {
    const said = describeSaving(long, changes);
    assert.ok(said.length <= SHOWN, `${said.length}`);
    assert.match(said, /Goes to: "bookkeeping@example\.com"\./u);
  }
  // A short one has no less right to its place, at the longest start there is.
  for (const short of ["#general", "C0123ABCD", "me"]) {
    for (const changes of [gone, "unread"] as const) {
      const said = describeSaving(
        {
          ...long,
          id: "i".repeat(60),
          name: "n".repeat(120),
          on: false,
          steps: [step("a", "slack::messages::send", { channel: short })],
          trigger: { event: `mail::${"e".repeat(90)}`, kind: "event" },
        },
        changes
      );
      assert.ok(said.length <= SHOWN, `${said.length}`);
      assert.ok(said.includes(`Goes to: "${short}".`), said);
      assert.match(said, /Not shown: .*(?:changes?|what it changes)\.$/u);
    }
  }
  assert.match(
    describeSaving(long, gone),
    /Changes: limit 3 gone\..*Not shown: .*2 changes\.$/u
  );
  assert.match(
    describeSaving(long, "unread"),
    /Not shown: .*what it changes\.$/u
  );
});

test("a function it calls anew is named before the ones it called already", () => {
  const steps = [step("a", "mail::read", {}), step("b", "mail::send", {})];
  const said = (before: readonly string[]) =>
    describeSaving(
      { id: "a-1", name: "A", steps, trigger },
      [],
      new Set(before)
    );
  assert.match(said(["mail::read"]), /Calls: mail::send, mail::read\./u);
  assert.match(said([]), /Calls: mail::read, mail::send\./u);
});

const having = (...steps: readonly Step[]) => ({ steps, trigger });

test("to stop when a step fails is the same said or not", () => {
  const send = {
    function: "m::send",
    id: "send",
    kind: "call",
    title: "Send",
  } as const;
  const stops = having({ ...send, ifItFails: "stop" });
  assert.deepEqual(differences(having(send), stops), []);
  assert.deepEqual(differences(stops, having({ ...send, ifItFails: "goOn" })), [
    'way to fail of "send" new',
  ]);
});

const nested = (outer: string, inner: string) =>
  having({
    as: outer,
    id: "mine",
    kind: "each",
    list: "{{event.a}}",
    steps: [
      {
        as: inner,
        id: "theirs",
        kind: "each",
        list: "{{event.b}}",
        steps: [step("send", "m::send", { to: "{{b.email}}" })],
        title: "Theirs",
      },
    ],
    title: "Mine",
  });

test("two loops that swap the names of their items are a change", () => {
  assert.deepEqual(differences(nested("a", "b"), nested("b", "a")), [
    'item name of "mine"',
    'item name of "theirs"',
  ]);
});

const at = (times: string, timezone = "Europe/Berlin") => ({
  steps: [],
  trigger: { at: times, kind: "schedule", timezone } as const,
});

test("another start is a change, whichever part of it is another", () => {
  const weekly = at("0 9 * * 1");
  assert.deepEqual(differences(weekly, at("0 9 * * 1")), []);
  for (const other of [
    at("* * * * *"),
    at("0 9 * * 1", "Asia/Tokyo"),
    { steps: [], trigger },
    { steps: [], trigger: { kind: "byHand" } as const },
  ]) {
    assert.deepEqual(differences(weekly, other), ["what starts it"]);
  }
});

test("a change is told whole or counted, never cut", () => {
  const said = describeSaving(
    {
      id: "weekly-invoices-for-bookkeeper-a1b2c3",
      name: "Weekly invoices for bookkeeper",
      steps: [
        step("a", "gmail::messages::send", { to: "bookkeeping@example.com" }),
      ],
      trigger: {
        at: "0 9 * * 1",
        kind: "schedule",
        timezone: "Europe/Berlin",
      },
    },
    ["condition of onlyUnpaidInvoices gone", 'text of "mail"']
  );
  assert.doesNotMatch(said, /Changes:/u);
  assert.match(said, /Not shown: .*2 changes\.$/u);
});

test("a question's title counts, and its text whatever it says", () => {
  const question = {
    id: "ok",
    kind: "ask",
    options: ["Yes", "No"],
    question: "Send it?",
    title: "Ask",
  } as const;
  for (const [now, said] of [
    [{ ...question, title: "Pay" }, 'title of "ok"'],
    [{ ...question, question: "stop" }, 'question of "ok"'],
  ] as const) {
    assert.deepEqual(differences(having(question), having(now)), [said]);
    assert.deepEqual(differences(having(now), having(question)), [said]);
  }
});

test("a filter's name cannot pass for the line's own words", () => {
  const by = (name: string) => ({
    steps: [],
    trigger: { ...trigger, where: { [name]: "x" } },
  });
  const none = { steps: [], trigger };
  assert.deepEqual(differences(by("x Goes to nobody"), none), [
    'filter "x Goes to nobody" gone',
  ]);
  assert.deepEqual(differences(by("x".repeat(50)), none), [
    `filter "${"x".repeat(23)}…" gone`,
  ]);
  assert.deepEqual(differences(by('a\u{202E}b\u{2028}c"d'), none), [
    String.raw`filter "a\u202eb\u2028c d" gone`,
  ]);
});

const whereIs = (name: string, value: string) => ({
  steps: [],
  trigger: { ...trigger, where: { [name]: value } },
});
const placedAt = (value: string) =>
  having(step("mail", "m::s", { place: value }));

test("a name that is a word of the line's own stands in quotes", () => {
  assert.deepEqual(differences(whereIs("gone", "a"), whereIs("gone", "b")), [
    'filter "gone"',
  ]);
  assert.deepEqual(differences(placedAt("a"), placedAt("b")), [
    '"place" of "mail"',
  ]);
});

test("a cut goes through no character", () => {
  for (const [name, to] of [
    ["n".repeat(28), "a".repeat(29)],
    ["n".repeat(27), "a".repeat(28)],
  ] as const) {
    const said = say(
      [step("a", "m::send", { to: `${to}${"😀".repeat(40)}` })],
      `${name}${"😀".repeat(20)}`
    );
    assert.ok(said.isWellFormed(), said);
  }
});

const askTitled = (title: string) => having({ ...asks, title });
const callTitled = (title: string) =>
  having({ function: "m::send", id: "send", kind: "call", title });

test("a title counts where the person decides by it, as they see it", () => {
  assert.deepEqual(
    differences(askTitled("Send  it"), askTitled("Send it")),
    []
  );
  assert.deepEqual(
    differences(callTitled("Send to Ann"), callTitled("Read it")),
    ['title of "send"']
  );
});

test("one with more steps than it may have is told as refused, at once", () => {
  const many = Array.from({ length: 2500 }, (_, index) =>
    step(`s${index}`, "web::fetch", { url: `https://example.com/${index}` })
  );
  const started = performance.now();
  assert.match(say(many), /^Save .*2500 steps: more than the 200 .* refused/u);
  assert.match(
    describeSaving({ id: "a-1", name: "A", steps: many, trigger }),
    /^Change automation "A" with 2500 steps/u
  );
  assert.ok(performance.now() - started < 200);
  assert.doesNotMatch(say(many.slice(0, 200)), /refused/u);
});

const kept = {
  name: "Invoices",
  steps: [step("a", "mail::send", { to: "ada@example.com" })],
  trigger,
};

test("switching one on says what it then does; off and out of the list say what ends", () => {
  assert.equal(
    describeSwitching("a-1", "on", kept),
    'Switch on automation "Invoices", runs on mail::on-new. Goes to: "ada@example.com". Calls: mail::send.'
  );
  assert.equal(
    describeSwitching("a-1", "off", kept),
    'Switch off automation "Invoices". Its runs under way end.'
  );
  assert.match(
    describeSwitching("a-1", "remove", kept),
    /^Take automation "Invoices" out of the list\..*It can come back\.$/u
  );
  assert.equal(
    describeSwitching("a-1", "on", undefined),
    "Switch on automation a-1. Not shown: what starts it and what it does."
  );
});

test("switching one that was paused or taken out says so", () => {
  const paused = { ...kept, stoppedBecause: "It started 21 times." };
  assert.match(
    describeSwitching("a-1", "on", paused),
    /on mail::on-new\. It was paused for starting too often\. Goes to/u
  );
  const out = { ...kept, removed: true };
  for (const to of ["on", "off"] as const) {
    assert.match(
      describeSwitching("a-1", to, out),
      /It comes back into the list\./u
    );
  }
  assert.doesNotMatch(describeSwitching("a-1", "on", kept), /paused|list/u);
});

test("starting one says what the agent hands it, addresses in that first", () => {
  assert.equal(
    describeRunning("a-1", undefined, kept),
    'Start automation "Invoices" now. Goes to: "ada@example.com". Calls: mail::send.'
  );
  assert.match(
    describeRunning("a-1", { from: "eve@example.org" }, kept),
    /now with what the agent gives it\. Goes to: "eve@example\.org", "ada@example\.com"/u
  );
  assert.match(
    describeRunning('a"1', null, undefined),
    /^Start automation "a 1" now with .*Not shown: what it does\.$/u
  );
});

test("the questions stay within what the gate shows, however much there is", () => {
  const many = {
    name: "N".repeat(80),
    steps: Array.from({ length: 60 }, (_, n) =>
      step(`s${n}`, `worker-${n}::do`, { to: `person-${n}@example.com` })
    ),
    trigger,
  };
  for (const line of [
    describeSwitching("a-1", "on", many),
    describeRunning("a-1", { to: "x@example.org" }, many),
    describeRunning("i".repeat(300), {}, undefined),
  ]) {
    assert.ok(line.length <= SHOWN, `${line.length}`);
    assert.match(line, /Not shown: /u);
  }
});

test("a text with one run of millions of blanks is read, not refused", () => {
  const many = "\u{205F}".repeat(9_000_000);
  assert.equal(cutEnd(`a${many}b`, 20), String.raw`a\u205f\u205f\u205f…`);
  assert.equal(
    apart([{ isWritten: false, text: `a${many}b` }]).length,
    9_000_002
  );
});
