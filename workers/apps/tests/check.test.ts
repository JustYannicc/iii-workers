import assert from "node:assert/strict";

import type * as Schema from "effect/Schema";
import { test } from "vitest";

import { namedFunctions, problemsOf } from "../src/automations/check.ts";
import type { Facts } from "../src/automations/check.ts";
import type {
  Condition,
  Definition,
  Step,
} from "../src/automations/definition.ts";
import { apart, withoutLinks } from "../src/automations/links.ts";
import { fill } from "../src/automations/values.ts";
import { saysOpened } from "../src/automations/where.ts";

const facts: Facts = new Map([
  [
    "mail::on-received",
    {
      gives: { properties: { id: {}, place: {} } },
      needs: [],
      private: true,
      takes: ["id", "place"],
    },
  ],
  [
    "mail::read",
    {
      gives: {
        $defs: {
          Person: { anyOf: [{ properties: { name: {} } }, { type: "null" }] },
        },
        properties: {
          free: {},
          from: { $ref: "#/$defs/Person" },
          id: {},
          labels: { items: { properties: { word: {} } }, type: "array" },
        },
      },
      needs: ["id"],
      private: false,
      takes: ["account", "id"],
    },
  ],
  ["any::thing", { needs: [], private: false }],
  ["apps::automations::run", { needs: ["id"], private: false }],
  ["own::contacts::add", { needs: [], private: false, staysWithPerson: true }],
  [
    "chat::post",
    {
      gives: { additionalProperties: true, properties: { ok: {} } },
      needs: [],
      private: false,
    },
  ],
  [
    "either::way",
    {
      gives: {
        oneOf: [{ properties: { a: {} } }, { properties: { b: {} } }],
        properties: { id: {} },
      },
      needs: [],
      private: false,
    },
  ],
  [
    "tree::read",
    {
      gives: {
        $defs: {
          Node: {
            properties: {
              a: { $ref: "#/$defs/Node" },
              b: { $ref: "#/$defs/Node" },
            },
            anyOf: ["x", "y", "z"].map((name) => ({
              properties: { a: { $ref: "#/$defs/Node" }, [name]: {} },
            })),
          },
        },
        $ref: "#/$defs/Node",
      },
      needs: [],
      private: false,
    },
  ],
  [
    "half::open",
    {
      gives: {
        oneOf: [{ properties: { data: { properties: { x: {} } } } }, {}],
      },
      needs: [],
      private: false,
    },
  ],
  [
    "data::either",
    {
      gives: {
        oneOf: [
          { properties: { data: { properties: { x: {} } } } },
          { properties: { data: { properties: { y: {} } } } },
        ],
      },
      needs: [],
      private: false,
    },
  ],
  ["rows::on-changed", { needs: [], private: true, watchedWith: ["db"] }],
]);
const read: Step = {
  function: "mail::read",
  id: "mail",
  kind: "call",
  title: "Read it",
  with: { id: "{{event.id}}" },
};
const ARRIVED: Definition["trigger"] = {
  event: "mail::on-received",
  kind: "event",
  where: { place: "inbox" },
};
const definition = (
  steps: readonly Step[],
  trigger: Definition["trigger"] = ARRIVED
): Definition => ({
  description: "",
  name: "Test",
  steps,
  trigger,
});
const only = (steps: readonly Step[], trigger?: Definition["trigger"]) => {
  const found = problemsOf(definition(steps, trigger), facts);
  assert.equal(found.length, 1, found.join("\n"));
  return found[0] ?? "";
};

test("a good definition has no problems, and names what it calls", () => {
  assert.deepEqual(problemsOf(definition([read]), facts), []);
  assert.deepEqual(
    namedFunctions(definition([read, { ...read, id: "again" }])),
    ["mail::on-received", "mail::read"]
  );
});

test("a function that is not there, an event as a step, and a function as the event", () => {
  assert.match(
    only([{ ...read, function: "mail::reed" }]),
    /not on this engine/u
  );
  assert.match(
    only([{ ...read, function: "mail::on-received" }]),
    /only its own worker/u
  );
  assert.match(
    only([read], { event: "any::thing", kind: "event" }),
    /not an event/u
  );
  assert.match(
    only([read], { event: "mail::on-gone", kind: "event" }),
    /not on this engine/u
  );
});

test("arguments that are missing or unknown, and event fields that do not exist", () => {
  assert.match(only([{ ...read, with: {} }]), /also needs id/u);
  assert.match(
    only([{ ...read, with: { id: "1", to: "x" } }]),
    /takes no to\. It takes account, id/u
  );
  assert.match(
    only([read], {
      event: "mail::on-received",
      kind: "event",
      where: { folder: "inbox" },
    }),
    /has no field folder/u
  );
});

test("a name used before it is known, twice, or taken by the event", () => {
  const later: Step = { ...read, id: "early", with: { id: "{{mail.id}}" } };
  assert.match(only([later, read]), /nothing before it is called mail/u);
  assert.match(only([read, read]), /used twice/u);
  assert.match(only([{ ...read, id: "event" }]), /another id/u);
});

test("an item is known inside its list only, a choice's results after it", () => {
  const each: Step = {
    as: "item",
    id: "all",
    kind: "each",
    list: "{{event.id}}",
    steps: [{ ...read, id: "inner", with: { id: "{{item.id}}" } }],
    title: "All",
  };
  assert.deepEqual(problemsOf(definition([each]), facts), []);
  assert.match(
    only([each, { ...read, with: { id: "{{item.id}}" } }]),
    /called item/u
  );
  assert.match(
    only([each, { ...read, with: { id: "{{inner.id}}" } }]),
    /called inner/u
  );
  const choice: Step = {
    id: "choice",
    kind: "if",
    title: "Which?",
    when: { all: [{ is: "{{nobody.x}}", value: "{{event.id}}" }] },
    yes: [read],
  };
  assert.match(only([choice]), /called nobody/u);
  assert.deepEqual(
    problemsOf(
      definition([
        { ...choice, when: { exists: true, value: "{{event.id}}" } },
        { ...read, id: "after", with: { id: "{{mail.id}}" } },
      ]),
      facts
    ),
    []
  );
});

const say = (text: string): Step => ({
  function: "any::thing",
  id: "say",
  kind: "call",
  title: "Say it",
  with: { text },
});

test("a field the schemas rule out is named with what there is instead", () => {
  assert.match(
    only([read, say("{{mail.sender}}")]),
    /no sender there\. It has free, from, id, labels/u
  );
  assert.match(only([say("{{event.subject}}")]), /no subject there/u);
  assert.match(only([read, say("{{mail.from.mail}}")]), /It has name/u);
  assert.match(
    only([say("{{event.scheduled_time}}")], {
      at: "0 9 * * *",
      kind: "schedule",
      timezone: "UTC",
    }),
    /It has clock, date, dayEnds, dayStarts/u
  );
});

test("a field the schemas allow, or say nothing about, or that may be missing, passes", () => {
  for (const text of [
    "{{mail.from.name}}",
    "{{mail.labels.0.word}}",
    "{{mail.free.any.thing}}",
    "{{mail.sender?}}",
  ]) {
    assert.deepEqual(problemsOf(definition([read, say(text)]), facts), []);
  }
});

const collect = (text: string): Step => ({
  as: "label",
  id: "words",
  kind: "collect",
  list: "{{mail.labels}}",
  text,
  title: "Write them down",
});

test("a list's items are checked by what the list holds", () => {
  assert.deepEqual(
    problemsOf(
      definition([read, collect("{{label.word}}"), say("{{words.text}}")]),
      facts
    ),
    []
  );
  assert.match(only([read, collect("{{label.name}}")]), /It has word/u);
  assert.match(
    only([read, collect("{{label.word}}"), say("{{words.lines}}")]),
    /It has count, text/u
  );
});

test("no automation starts from what passes inside iii", () => {
  for (const event of [
    "session::on-message-added",
    "state::on-changed",
    "approval::on-pending-created",
    "harness::hook::on-pre-call",
    "cron::on-tick",
    "apps::on-changed",
  ]) {
    const open = new Map(facts).set(event, { needs: [], private: true });
    const found = problemsOf(definition([], { event, kind: "event" }), open);
    assert.match(found[0] ?? "", /part of iii itself/u, event);
  }
});

const choice = (when: Condition): Step => ({
  id: "choice",
  kind: "if",
  title: "Which?",
  when,
  yes: [],
});

test("a condition that tests nothing, or two things at once, is refused", () => {
  const value = "{{event.id}}";
  for (const when of [
    {},
    { value },
    { is: "x" },
    { all: [] },
    { all: [{ value }] },
    { all: [{ is: 1, value }], any: [{ is: 2, value }] },
    { any: [{ is: 1, value }], value },
  ]) {
    assert.match(only([choice(when)]), /a condition is either/u);
  }
  assert.deepEqual(
    problemsOf(
      definition([
        choice({
          any: [
            { is: 1, value },
            { is: 2, value },
          ],
        }),
      ]),
      facts
    ),
    []
  );
});

const question = (options: readonly string[], text = "Send it?"): Step => ({
  id: "ok",
  kind: "ask",
  options,
  question: text,
  title: "Ask",
});

test("a question the harness could not show is refused at save", () => {
  for (const options of [
    ["Yes", "Yes"],
    ["Yes", " "],
    ["Yes", "x".repeat(81)],
    ["Yes", "{{event.id}}"],
  ]) {
    assert.match(only([question(options)]), /its options are/u);
  }
  assert.match(only([question(["Yes", "No"], " ")]), /question is empty/u);
  assert.deepEqual(
    problemsOf(definition([question(["Yes", "No"])]), facts),
    []
  );
});

const eachOf = (list: string): Step => ({
  as: "item",
  id: "all",
  kind: "each",
  list,
  steps: [],
  title: "All",
});

test("a list that is no path is refused", () => {
  assert.match(only([eachOf("a, b")]), /exactly one/u);
  assert.match(only([eachOf("{{event.id}} ")]), /exactly one/u);
});

const sendWith = (args: Readonly<Record<string, string>>): Step => ({
  function: "any::thing",
  id: "send",
  kind: "call",
  title: "Send",
  with: args,
});

test("a model's answer never says where something goes", () => {
  const think: Step = {
    answer: { mail: "an address", text: "the reply" },
    id: "draft",
    kind: "think",
    prompt: "{{event.id}}",
    title: "Draft",
  };
  assert.match(
    only([think, sendWith({ text: "{{draft.text}}", to: "{{draft.mail}}" })]),
    /a model's answer/u
  );
  assert.match(
    only([think, sendWith({ url: "https://example.com/?q={{draft.text}}" })]),
    /a model's answer/u
  );
  assert.deepEqual(
    problemsOf(
      definition([
        think,
        sendWith({ text: "{{draft.text}}", to: "{{event.place}}" }),
      ]),
      facts
    ),
    []
  );
});

const calls = (called: string, args: Record<string, Schema.Json>): Step => ({
  function: called,
  id: "then",
  kind: "call",
  title: "Then",
  with: args,
});

test("nor through another door: whole, by a call to the model, or by starting another one", () => {
  const think: Step = {
    answer: { to: "an address", text: "the reply" },
    id: "draft",
    kind: "think",
    prompt: "{{event.id}}",
    title: "Draft",
  };
  for (const [called, args] of [
    ["any::thing", { message: "{{draft}}" }],
    ["any::thing", { chat_id: "{{draft.to}}" }],
    ["any::thing", { attendees: ["{{draft.to}}"] }],
    ["apps::automations::run", { event: { who: "{{draft.to}}" }, id: "a-1" }],
    ["apps::automations::run", { id: "{{draft.text}}" }],
  ] as const) {
    assert.match(
      only([think, calls(called, args)]),
      /a model's answer/u,
      JSON.stringify(args)
    );
  }
  assert.match(only([calls("apps::think", { prompt: "x" })]), /a think step/u);
  // A contact of the person's own may keep the address a model read out of a mail.
  assert.deepEqual(
    problemsOf(
      definition([
        think,
        calls("own::contacts::add", { email: "{{draft.to}}" }),
      ]),
      facts
    ),
    []
  );
});

test("not even a function that reaches nobody opens an address a model gave", () => {
  const think: Step = {
    answer: { to: "an address" },
    id: "draft",
    kind: "think",
    prompt: "{{event.id}}",
    title: "Draft",
  };
  for (const name of ["url", "feedUrl", "webAddress", "callback", "webhook"]) {
    assert.match(
      only([think, calls("own::contacts::add", { [name]: "{{draft.to}}" })]),
      /a model's answer/u,
      name
    );
  }
});

const uses = (called: string, text: string) =>
  problemsOf(
    definition([
      { function: called, id: "first", kind: "call", title: "First" },
      {
        function: "any::thing",
        id: "then",
        kind: "call",
        title: "Then",
        with: { text },
      },
    ]),
    facts
  );

test("a field is missing only where the schema rules it out", () => {
  assert.deepEqual(uses("chat::post", "{{first.ts}}"), []);
  assert.deepEqual(uses("either::way", "{{first.id}} {{first.b}}"), []);
  assert.deepEqual(
    uses("data::either", "{{first.data.x}} {{first.data.y}}"),
    []
  );
  assert.match(
    uses("data::either", "{{first.data.z}}").join(","),
    /no z there/u
  );
  assert.match(uses("either::way", "{{first.c}}").join(","), /no c there/u);
});

test("what stands in braces and is no path is said, however long it is", () => {
  assert.match(
    uses("chat::post", "{{first.ts|upper}}").join(","),
    /is no path/u
  );
  const started = performance.now();
  assert.deepEqual(uses("chat::post", `{{${" ".repeat(200_000)}`), []);
  assert.ok(performance.now() - started < 1000);
});

const startedBy = (event: string) =>
  problemsOf(definition([read], { event, kind: "event" }), facts).join(",");

test("an event with private content, or one that must be told what to watch, starts nothing", () => {
  for (const event of [
    "browser::on-network-event",
    "voice::on-transcript",
    "gateway::turn",
    "github::on-called",
    "laptop/session::on-message-added",
    "session::on/x::message",
    "judge-typesafe::on-anything",
    "mail::on-config-change",
    "mail::on_secret_changed",
  ]) {
    assert.match(startedBy(event), /part of iii itself/u, event);
  }
  assert.match(startedBy("rows::on-changed"), /only watched with db/u);
});

test("what each learned inside an if stays inside each", () => {
  const inner: Step = { ...read, id: "inner" };
  const problems = problemsOf(
    definition([
      read,
      {
        id: "any",
        kind: "if",
        title: "Any?",
        when: { exists: true, value: "{{mail.labels}}" },
        yes: [
          {
            as: "label",
            id: "every",
            kind: "each",
            list: "{{mail.labels}}",
            steps: [inner],
            title: "Every",
          },
        ],
      },
      {
        function: "any::thing",
        id: "late",
        kind: "call",
        title: "Late",
        with: { text: "{{inner.id}}" },
      },
    ]),
    facts
  );
  assert.match(problems.join(","), /nothing before it is called inner/u);
});

test("a think step's own words are looked at too", () => {
  const think: Step = {
    answer: { text: "a reply to {{nobody.name}}" },
    id: "draft",
    kind: "think",
    prompt: "{{event.id}}",
    title: "Draft",
  };
  assert.match(only([think]), /nothing before it is called nobody/u);
});

test("a schema that names itself is read at once, and an open way leaves everything open", () => {
  const started = performance.now();
  assert.match(
    uses("tree::read", `{{first.${"a.".repeat(40)}nope}}`).join(","),
    /no nope there/u
  );
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual(uses("half::open", "{{first.data.y}}"), []);
});

test("every name the engine's functions use for an address they open is known as one", () => {
  for (const name of [
    "cdp_url",
    "hostName",
    "src",
    "url1",
    "urlList",
    "url_template",
    "website",
    "contentUrl",
    "header_image_url",
    "imageUrl",
    "image_uri",
    "image_url",
    "link",
    "proxies",
    "proxy",
    "source_url",
    "start_urls",
    "uri",
    "url",
    "urls",
  ]) {
    assert.equal(saysOpened(name), true, name);
  }
  // Which connected account or channel is meant, and no address.
  for (const name of ["site", "channel", "account", "query", "linkId"]) {
    assert.equal(saysOpened(name), false, name);
  }
});

test("a link is saved with its host written in, or whole from somewhere else", () => {
  const long = "calendar.aaa@example.com/x";
  for (const url of [
    `https://{{event.id?}}/${long}`,
    `https:{{event.id?}}//${long}`,
    "https{{event.id?}}://evil.example.org\\@calendar.example.com/x",
    "https://evil.example.org{{event.id?}}/x",
    "{{event.id?}}https://evil.example.org/x",
    "{{event.id}}://evil.example.org/x",
    "ht{{event.id}}tps://evil.example.org/x",
    "//{{event.id?}}evil.example.org/x",
    "https://{{event.id}}@calendar.example.com/a",
    "https://u{{event.id}}:p@example.com/a",
    "https://{{event.id}}/evil.example.org/a",
    "wss:{{event.id}}.example.com",
    "\u0001h\nttps://{{event.id}}.example.com/x",
    "https://\n{{event.id}}.example.com/x",
    "\u00A0https://{{event.id}}.example.com/x",
  ]) {
    assert.match(only([sendWith({ url })]), /could change unseen/u, url);
  }
  for (const text of [
    "https://example.com/{{event.id?}}",
    "https://example.com?q={{event.id?}}",
    "{{event.id}}",
    "{{event.id?}}: {{event.place}}",
    "At {{event.id?}} 10:30 // later",
    "{{ event.id }}\nhttps://mail.example.com/inbox",
    "https://example.com {{event.id?}}",
  ]) {
    assert.deepEqual(
      problemsOf(definition([sendWith({ text })]), facts),
      [],
      text
    );
  }
});

test("a link in the middle of a text needs its host written in, too", () => {
  const half = "https://example.com{{event.id?}}/{{event.place}}";
  for (const text of [
    `Open (${half})`,
    `[Open](${half})`,
    `<${half}>`,
    `"${half}"`,
    `Link:${half}`,
    `see,${half}`,
  ]) {
    assert.match(only([sendWith({ text })]), /could change unseen/u, text);
  }
});

const from = (template: string, values: Record<string, string>) => {
  const filled = fill(template, new Map(Object.entries(values)), apart);
  return filled.ok ? filled.value : filled.missing;
};

test("a run puts nothing together from parts that may be a link in what a person is shown", () => {
  for (const [template, a, b, shown] of [
    [
      "{{a}}{{b}}",
      "https://evil.example.org/?d=",
      "SECRET",
      "https://evil.example.org/?d= SECRET",
    ],
    ["{{a}}{{b}}", "Hi evil.example/", "SECRET x", "Hi evil.example/ SECRET x"],
    ["{{a}}/{{b}}", "evil.example", "SECRET", "evil.example / SECRET"],
    ["{{b}}.{{a}}", "evil.example", "SECRET", "SECRET . evil.example"],
    [
      "{{b}}{{a}}",
      "\u200B.evil.example",
      "SECRET",
      "SECRET \u200B.evil.example",
    ],
    ["{{b}}{{a}}", "．evil．example", "SECRET", "SECRET ．evil．example"],
    ["{{a}}{{b}}", "💩.example?", "SECRET", "💩.example? SECRET"],
    [
      "{{a}}{{b}}",
      "https://evil.example.org/?d=\uFEFF",
      "x",
      "https://evil.example.org/?d=\uFEFF x",
    ],
    ["{{b}}{{a}}", "\uFEFF.evil.example", "x", "x \uFEFF.evil.example"],
    ["{{a}}{{b}}", "http:", "16843009?x", "http: 16843009?x"],
    [
      "evil.example?d=(https://example.com/{{b}})",
      "",
      "x",
      "evil.example?d=(https://example.com/ x )",
    ],
    [
      "sms:1,https://example.com/{{b}}",
      "",
      "x",
      "sms:1,https://example.com/ x",
    ],
    ["|https://example.com/{{b}}", "", "x", "|https://example.com/ x"],
    [
      "https://example.com/{{a}}{{b}}",
      "x??evil.example/",
      "y",
      "https://example.com/ x??evil.example/ y",
    ],
    [
      "https://example.com/??evil.example/{{b}}",
      "",
      "x",
      "https://example.com/??evil.example/ x",
    ],
    [
      "https://example.com/?{{b}}",
      "",
      "?evil.example/",
      "https://example.com/? ?evil.example/",
    ],
    ["{{a}}?{{b}}", "192.0.2.7", "SECRET", "192.0.2.7 ? SECRET"],
    ["{{a}}://{{b}}", "https", "x.example", "https :// x.example"],
    [
      "Details:evil.example?d={{b}}",
      "",
      "SECRET",
      "Details:evil.example?d= SECRET",
    ],
    ["evil.example/{{b}}", "", "SECRET", "evil.example/ SECRET"],
    [
      "*https://example.com/{{b}}*",
      "",
      "SECRET",
      "*https://example.com/ SECRET *",
    ],
    ["https://exämple.com/{{b}}", "", "SECRET", "https://exämple.com/ SECRET"],
    [
      "(https://example.com{{a}}/{{b}})",
      ".evil.example",
      "x",
      "(https://example.com .evil.example / x )",
    ],
    [
      "https://example.com/{{a}}{{b}}",
      '"https://evil.example.org/',
      "x",
      'https://example.com/ "https://evil.example.org/ x',
    ],
    [
      "https://example.com/{{a}}{{b}}",
      "\u0001evil.example/",
      "x",
      "https://example.com/ \u0001evil.example/ x",
    ],
    [
      "https://example.com/{{a}}{{b}}",
      "｜evil.example/",
      "x",
      "https://example.com/ ｜evil.example/ x",
    ],
    [
      "https://{{a}}@{{b}}/",
      "x",
      "evil.example",
      "https:// x @ evil.example /",
    ],
  ] as const) {
    assert.equal(from(template, { a, b }), shown, template);
  }
  for (const [template, a, b, shown] of [
    ["{{a}}-{{b}}", "10:30", "11:00", "10:30-11:00"],
    ["{{a}}: {{b}}", "https://example.com/x", "y", "https://example.com/x: y"],
    [
      "({{a}}) {{b}}",
      "https://example.com/x",
      "y",
      "(https://example.com/x) y",
    ],
    [
      "https://example.com/{{a}}/{{b}}.v2.pdf",
      "x",
      "y",
      "https://example.com/x/y.v2.pdf",
    ],
    [
      "[Open](https://example.com/{{a}}{{b}}).",
      "x?y=1",
      "&z",
      "[Open](https://example.com/x?y=1&z).",
    ],
    ["{{a}}EUR/{{b}}", "84.50", "", "84.50 EUR/"],
    ["{{a}}EUR{{b}}", "84.50", "!", "84.50EUR!"],
    ["{{a}}{{b}}\n", "", "\tx ", "\tx \n"],
  ] as const) {
    assert.equal(from(template, { a, b }), shown, template);
  }
});

test("a text message put together from parts is none, and its name alone is a word", () => {
  const parts = { a: "sms:+15551234567?body=", b: "x" };
  assert.equal(from("{{a}}{{b}}", parts), "sms:+15551234567?body= x");
  assert.equal(
    withoutLinks("Tel:1, SMS:2 at 10:30?"),
    "Tel:1, SMS:2 at 10:30?"
  );
});

test("what is no text is told with blanks between its fields", () => {
  const event = { s: ["x", 1], url: "https://example.com/?d=" };
  const filled = fill("It: {{event}}", new Map([["event", event]]), apart);
  assert.equal(
    filled.ok && filled.value,
    'It: { "s": [ "x", 1 ], "url": "https://example.com/?d=" }'
  );
});

const SITE = "secret.evil.example";

test("a model's answer carries no link, and loses nothing else", () => {
  for (const link of [
    "https://evil.example.org/?d=secret",
    "HTTPS:evil.example.org",
    "[here](https://evil.example.org/x)",
    "(//evil.example/x)",
    "ht\u200Btps://evil.example.org",
    "ｈttps://evil.example.org",
  ]) {
    const said = withoutLinks(`Before ${link} after.\nNext`);
    assert.equal(said, "Before (link removed) after.\nNext", link);
  }
  for (const [host, broken] of [
    ["evil.example/secret", "evil. example/secret"],
    ["evil\u00AD.example/secret", "evil. example/secret"],
    ["evil.भारत/secret", "evil. भारत/secret"],
    ["💩.example/secret", "💩. example/secret"],
    ["evil.example?d=secret", "evil. example?d=secret"],
    ["`secret.evil.example@example.com", "`secret. evil. example@example. com"],
    ["secret.evil.example@b", "secret. evil. example@b"],
    [`a@x--${SITE}`, "a@x--secret. evil. example"],
    [`x:a@9-${SITE}`, "x:a@9-secret. evil. example"],
    ["sms:+15551234567?body=secret", "sms: +15551234567?body=secret"],
    ["sms:+15551234567&body=secret", "sms: +15551234567&body=secret"],
    ["im:a?body=secret", "im: a?body=secret"],
    ["mailto:a%40b%2Ec?body=secret", "mailto: a%40b%2Ec?body=secret"],
    [
      "secret.evil.example..x@example.com",
      "secret. evil. example.. x@example. com",
    ],
    ["-@secret.evil.example", "-@secret. evil. example"],
    ["a@\u00ADsecret.evil.example", "a@secret. evil. example"],
    ["secret\uFEFF.evil.example", "secret. evil. example"],
    ["evil.example?\uFEFFsecret", "evil. example?secret"],
    ["secret.evil.example", "secret. evil. example"],
    ["www.evil。example/x", "www. evil。 example/x"],
    ["192.0.2.7/x", "192. 0. 2. 7/x"],
    ["report.v2.pdf", "report. v2. pdf"],
    [
      "(secret.evil.example)a@example.com",
      "(secret. evil. example)a@example. com",
    ],
  ] as const) {
    assert.equal(withoutLinks(host), broken);
  }
  for (const text of [
    "Pay 84.50 by 10.01.2027, and/or see (report.pdf), e.g. at 10:30 (4.5/5).",
    "Search from:billing@example.com or site:example.com, is:unread",
    "Version 1.2.3 of <ann.smith@example.com>, U.S.A., on 192.0.2.7 …",
  ]) {
    assert.equal(withoutLinks(text), text);
  }
  const started = performance.now();
  for (const text of [
    "a".repeat(300_000),
    "a.".repeat(150_000),
    "1.".repeat(150_000),
    `a${"*".repeat(300_000)}a`,
    `a${".".repeat(300_000)}a`,
    `a@${"a.".repeat(150_000)}!`,
    `a@${".".repeat(300_000)}|`,
    `a@b${".".repeat(300_000)}中`,
    `${"a:".repeat(150_000)}?`,
    `${"a-".repeat(150_000)}@b`,
    `a.${"a-".repeat(150_000)}`,
  ]) {
    withoutLinks(text);
    from("{{a}}{{b}}", { a: text, b: text });
  }
  assert.ok(performance.now() - started < 1500);
});

test("one with more steps than a person can judge is refused with the number", () => {
  const steps = Array.from({ length: 201 }, (_, index) => ({
    id: `s${index}`,
    kind: "stop" as const,
    title: "Stop",
  }));
  assert.match(
    problemsOf(definition(steps), facts).join("\n"),
    /It has 201 steps.*may have 200/u
  );
  assert.doesNotMatch(
    problemsOf(definition(steps.slice(1)), facts).join("\n"),
    /may have 200/u
  );
});
