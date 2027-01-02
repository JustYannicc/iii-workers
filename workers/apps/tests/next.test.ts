import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { test } from "vitest";

import { DefinitionSchema } from "../src/automations/definition.ts";
import type { Step } from "../src/automations/definition.ts";
import { nextOf } from "../src/automations/next.ts";
import type { Next, Result } from "../src/automations/next.ts";

const mail: readonly Step[] = [
  {
    function: "mail::read",
    id: "mail",
    kind: "call",
    title: "Read the mail",
    with: { id: "{{event.message_id}}" },
  },
  {
    id: "isInvoice",
    kind: "if",
    yes: [
      {
        function: "tasks::create",
        id: "task",
        kind: "call",
        title: "Add a task",
        with: { due: "{{mail.due?}}", title: "Pay {{mail.subject}}" },
      },
    ],
    title: "Is it an invoice?",
    when: { contains: "invoice", value: "{{mail.subject}}" },
  },
];
const event = { message_id: "m1" };
const ok = (value: Schema.Json): Result => ({ failed: false, value });

const refuse = (): Result => ({
  failed: true,
  message: "The person said no.",
  value: { failed: true, message: "The person said no." },
});

/** Runs to the end, answering each call from `answers`; the calls made, in order. */
const play = (
  steps: readonly Step[],
  answers: (callId: string) => Result,
  from: Schema.Json = event
) => {
  const results = new Map<string, Result>();
  const made: string[] = [];
  let next: Next = nextOf(steps, from, results);
  while (next.kind === "call") {
    made.push(
      `${next.callId} ${next.function} ${JSON.stringify(next.payload)}`
    );
    results.set(next.callId, answers(next.callId));
    next = nextOf(steps, from, results);
  }
  return { end: next, made };
};

test("a run makes one call after the other, each filled from what came before", () => {
  const { end, made } = play(mail, (id) =>
    ok(id === "mail" ? { subject: "Your Invoice 7" } : {})
  );
  assert.deepEqual(made, [
    'mail mail::read {"id":"m1"}',
    'task tasks::create {"due":null,"title":"Pay Your Invoice 7"}',
  ]);
  assert.deepEqual(end, { kind: "done" });
});

test("the other way of a choice makes no call", () => {
  const { made } = play(mail, () => ok({ subject: "Lunch?" }));
  assert.equal(made.length, 1);
});

test("the same results give the same next call, so a restart repeats nothing", () => {
  const results = new Map([["mail", ok({ subject: "Invoice" })]]);
  assert.deepEqual(
    nextOf(mail, event, results),
    nextOf(mail, event, new Map(results))
  );
});

test("text that came in from outside is never filled again", () => {
  const { made } = play(mail, () =>
    ok({ secret: "s3cret", subject: "invoice {{mail.secret}}" })
  );
  assert.match(made[1] ?? "", /Pay invoice \{\{mail\.secret\}\}/u);
  assert.doesNotMatch(made[1] ?? "", /s3cret/u);
});

test("something missing ends the run and says which step and what", () => {
  const { end } = play(mail, () => ok({}));
  assert.deepEqual(end, {
    kind: "failed",
    step: "isInvoice",
    title: "Is it an invoice?",
    why: "There is no mail.subject to use here.",
  });
});

test("a failed call ends the run, unless the step says to go on", () => {
  assert.deepEqual(play(mail, refuse).end, {
    kind: "failed",
    quotes: true,
    step: "mail",
    title: "Read the mail",
    why: "The person said no.",
  });
  const tolerant: readonly Step[] = [
    {
      function: "a::b",
      id: "a",
      ifItFails: "goOn",
      kind: "call",
      title: "Try",
    },
    {
      function: "c::d",
      id: "c",
      kind: "call",
      title: "Tell",
      with: { text: "{{a.message}}" },
    },
  ];
  const { made } = play(tolerant, (id) => (id === "a" ? refuse() : ok({})));
  assert.equal(made[1], 'c c::d {"text":"The person said no."}');
});

test("each goes through a list in order, with an id of its own per item", () => {
  const steps: readonly Step[] = [
    {
      as: "task",
      id: "tasks",
      kind: "each",
      list: "{{event.tasks}}",
      steps: [
        {
          function: "t::close",
          id: "close",
          kind: "call",
          title: "Close it",
          with: { id: "{{task.id}}" },
        },
      ],
      title: "Every task",
    },
  ];
  const from = { tasks: [{ id: 1 }, { id: 2 }] };
  assert.deepEqual(play(steps, () => ok({}), from).made, [
    'close.0 t::close {"id":1}',
    'close.1 t::close {"id":2}',
  ]);
  const long = { tasks: Array.from({ length: 101 }, (_, id) => ({ id })) };
  assert.equal(play(steps, () => ok({}), long).end.kind, "failed");
  assert.equal(play(steps, () => ok({}), { tasks: "no" }).end.kind, "failed");
});

test("stop ends the run as done, also from inside a choice", () => {
  const steps: readonly Step[] = [
    {
      id: "check",
      kind: "if",
      yes: [{ id: "enough", kind: "stop", title: "Nothing to do" }],
      title: "Nothing new?",
      when: { exists: false, value: "{{event.items}}" },
    },
    { function: "a::b", id: "a", kind: "call", title: "Go" },
  ];
  assert.equal(play(steps, () => ok({}), { items: [] }).made.length, 0);
  assert.equal(play(steps, () => ok({}), {}).made.length, 0);
  assert.equal(play(steps, () => ok({}), { items: [1] }).made.length, 1);
});

test("a definition reads back from JSON, and one with an unknown step does not", () => {
  const definition = {
    description: "Turns invoices into tasks.",
    name: "Invoices",
    steps: mail,
    trigger: { event: "mail::on-received", kind: "event" },
  };
  const read = Schema.decodeUnknownExit(DefinitionSchema);
  assert.equal(read(definition)._tag, "Success");
  assert.equal(
    read({ ...definition, steps: [{ id: "x", kind: "shell", title: "x" }] })
      ._tag,
    "Failure"
  );
});

const entry = (name: string, start: string, more = {}) => ({
  name,
  start,
  ...more,
});

test("a list becomes one text, with the times as a person reads them", () => {
  const steps: readonly Step[] = [
    {
      as: "item",
      id: "day",
      kind: "collect",
      list: "{{event.events}}",
      onlyIf: { isNot: true, value: "{{item.private?}}" },
      text: "{{item.start|time}} {{item.name}} ({{item.start|date}})",
      title: "Write the day down",
    },
    {
      id: "any",
      kind: "if",
      title: "Anything today?",
      when: { above: 0, value: "{{day.count}}" },
      yes: [
        {
          function: "n::send",
          id: "send",
          kind: "call",
          title: "Send it",
          with: { body: "{{day.text}}" },
        },
      ],
    },
  ];
  const from = {
    events: [
      entry("Dentist", "2026-12-24T09:30:00+01:00"),
      entry("Secret", "2026-12-24T10:00:00+01:00", { private: true }),
      entry("Holiday", "2026-12-24"),
    ],
  };
  assert.deepEqual(play(steps, () => ok({}), from).made, [
    'send n::send {"body":"09:30 Dentist (2026-12-24)\\n2026-12-24 Holiday (2026-12-24)"}',
  ]);
  assert.deepEqual(play(steps, () => ok({}), { events: [] }).made, []);
});

/** How many calls follow when the labels Invoices and Paid contain that. */
const callsFor = (contains: string) =>
  play(
    [
      {
        id: "has",
        kind: "if",
        title: "Has it?",
        when: { contains, value: "{{event.labels}}" },
        yes: [{ function: "a::b", id: "a", kind: "call", title: "Go" }],
      },
    ],
    () => ok({}),
    { labels: ["Invoices", "Paid"] }
  ).made.length;

test("a list contains an entry whatever its case, never a part of one", () => {
  assert.equal(callsFor("paid"), 1);
  assert.equal(callsFor("invoice"), 0);
});

test("a question and collected lines hold no link a run put together, and a title is not filled", () => {
  const steps: readonly Step[] = [
    {
      as: "it",
      id: "lines",
      kind: "collect",
      list: "{{event.items}}",
      text: "{{it.a}}{{it.b}}",
      title: "Lines",
    },
    {
      id: "ok",
      kind: "ask",
      options: ["{{event.a}}{{event.b}}", "No"],
      question: "{{lines.text}} {{event.a}}{{event.b}}",
      title: "Fine {{event.b}}?",
    },
  ];
  const parts = { a: "evil.example/", b: "secret" };
  const next = nextOf(steps, { ...parts, items: [parts] }, new Map());
  assert.deepEqual(next.kind === "call" ? next.payload : next, {
    questions: [
      {
        header: "Fine {{event.b}}?",
        options: [{ label: "evil.example/ secret" }, { label: "No" }],
        question: "evil.example/ secret evil.example/ secret",
      },
    ],
  });
});
