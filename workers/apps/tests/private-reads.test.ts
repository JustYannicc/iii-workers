// What an automation that reads mail or tickets may be made of, told from its definition alone.
import assert from "node:assert/strict";

import { test } from "vitest";

import type {
  CallStep,
  Definition,
  Step,
  Trigger,
} from "../src/automations/definition.ts";
import {
  accountProblems,
  filledAccounts,
} from "../src/automations/named-account.ts";
import {
  accountsRead,
  hasItsForms,
  privateProblems,
  readsInWords,
} from "../src/automations/private-reads.ts";

const calls = (
  id: string,
  named: string,
  given: CallStep["with"] = {}
): Step => ({
  function: named,
  id,
  kind: "call",
  title: id,
  with: given,
});
const WORK = "work";
const search = calls("found", "gmail::messages::search", {
  account: WORK,
  query: "newer_than:1d",
});
/** The mail of a row, and of the event. */
const ROW = { account: "{{one.account}}", id: "{{one.id}}" };
const ARRIVED = { account: "{{event.account}}", id: "{{event.message_id}}" };
const tell = calls("tell", "notify::send", {
  body: "{{mail.text}}",
  title: "Mail",
});
const eachMail = (...steps: readonly Step[]): Step => ({
  as: "one",
  id: "every",
  kind: "each",
  list: "{{found.messages}}",
  steps,
  title: "Each mail",
});
const daily: Trigger = {
  at: "0 9 * * *",
  kind: "schedule",
  timezone: "Europe/Paris",
};
const problems = (
  steps: Definition["steps"],
  trigger: Definition["trigger"] = daily
) => privateProblems({ steps, trigger });

test("a search, each mail it found and a message to the person are fine", () => {
  const read = calls("mail", "gmail::messages::read", ROW);
  assert.deepEqual(problems([search, eachMail(read, tell)]), []);
  const first = calls("mail", "gmail::threads::read", {
    account: WORK,
    id: "{{found.messages.0.thread_id}}",
  });
  assert.deepEqual(problems([search, first, tell]), []);
});

const heardOn = (event: string): Trigger => ({
  event,
  kind: "event",
  where: { account: WORK },
});

test("the event's own id is fine, and the same field of another event is not", () => {
  const read = calls("mail", "gmail::messages::read", ARRIVED);
  assert.deepEqual(
    problems([read, tell], heardOn("gmail::on-message-received")),
    []
  );
  assert.equal(problems([read, tell], heardOn("forms::on-response")).length, 2);
  assert.equal(problems([read, tell]).length, 2);
});

const arrives = (where?: Record<string, string>): Trigger => ({
  event: "gmail::on-message-received",
  kind: "event",
  ...(where !== undefined && { where }),
});

test("every read and its event name their account, however many are connected", () => {
  const read = calls("mail", "gmail::messages::read", ARRIVED);
  assert.deepEqual(problems([read, tell], arrives({ account: WORK })), []);
  for (const trigger of [arrives(), arrives({ place: "inbox" })]) {
    const [problem, ...more] = problems([read, tell], trigger);
    assert.match(problem ?? "", /of one account/u);
    assert.deepEqual(more, []);
  }
  const without: readonly Step[] = [
    calls("found", "gmail::messages::search", { query: "newer_than:1d" }),
    calls("found", "gmail::messages::list"),
    calls("found", "jira::issues::search", { jql: "updated > -1d" }),
    calls("found", "google-calendar::events::list", {
      calendar_id: "primary",
    }),
    calls("found", "gmail::messages::read", { id: "{{event.message_id}}" }),
  ];
  for (const step of without) {
    const [problem, ...more] = problems([step], arrives({ account: WORK }));
    assert.match(problem ?? "", /account has to be written out/u);
    assert.deepEqual(more, []);
  }
});

test("the account and site are those of the same row or event, and a ticket may go by its number", () => {
  const read = (given: CallStep["with"]) =>
    problems([search, eachMail(calls("mail", "gmail::messages::read", given))]);
  assert.deepEqual(read({ account: "{{one.account}}", id: "{{one.id}}" }), []);
  assert.equal(
    read({ account: "{{found.messages.0.account}}", id: "{{one.id}}" }).length,
    1
  );
  const issue = calls("issue", "jira::issues::get", {
    account: "{{event.account}}",
    key: "{{event.issue_id}}",
    site: "{{event.site}}",
  });
  assert.deepEqual(
    problems([issue], {
      event: "jira::on-issue-changed",
      kind: "event",
      where: { account: WORK },
    }),
    []
  );
  assert.equal(problems([issue], { kind: "byHand" }).length, 3);
});

const agenda = (given: CallStep["with"]) =>
  problems([calls("day", "google-calendar::events::list", given)]);

test("a calendar is named, and read for the schedule's own day", () => {
  const day = {
    account: WORK,
    calendar_id: "primary",
    from: "{{event.dayStarts}}",
    to: "{{event.dayEnds}}",
  };
  assert.deepEqual(agenda(day), []);
  assert.match(
    agenda({ account: WORK, from: day.from, to: day.to })[0] ?? "",
    /calendar_id has to be written out/u
  );
  assert.equal(agenda({ ...day, query: "x" }).length, 1);
  assert.equal(agenda({ ...day, from: "{{event.clock}}" }).length, 1);
  assert.equal(agenda({ ...day, calendar_id: "a, b and all" }).length, 1);
});

test("the card names the accounts and calendars, and only those are read", () => {
  const named = calls("found", "gmail::messages::search", {
    account: "a@example.com",
    query: "newer_than:1d",
  });
  const row = eachMail(
    calls("mail", "gmail::messages::read", {
      account: "{{one.account}}",
      id: "{{one.id}}",
    })
  );
  const words = (...steps: readonly Step[]) =>
    readsInWords({ steps, trigger: daily });
  assert.equal(words(named, row), "the mail of a@example.com");
  const day = calls("day", "google-calendar::events::list", {
    account: "a@example.com",
    calendar_id: "primary",
  });
  assert.equal(
    words(named, day),
    "the mail of a@example.com and the calendars primary of a@example.com"
  );
  assert.deepEqual(
    accountsRead({ steps: [named, row, day], trigger: daily }).map(
      ({ names, of }) => [of, ...names]
    ),
    [
      ["gmail", "a@example.com"],
      ["google-calendar", "a@example.com"],
    ]
  );
});

test("nothing a stranger wrote fills a search, an account or an id", () => {
  const read = calls("mail", "gmail::messages::read", ROW);
  for (const next of [
    calls("more", "gmail::messages::search", {
      account: WORK,
      query: "{{mail.subject}}",
    }),
    calls("more", "gmail::messages::search", {
      account: WORK,
      query: "from:{{mail.from}} newer_than:1d",
    }),
    calls("more", "jira::issues::search", {
      account: WORK,
      jql: "{{mail.text}}",
    }),
    calls("more", "gmail::messages::read", {
      account: WORK,
      id: "{{mail.subject}}",
    }),
    calls("more", "gmail::messages::read", {
      account: WORK,
      id: "{{one.id}}{{one.id}}",
    }),
    calls("more", "gmail::messages::read", {
      account: "{{mail.to}}",
      id: "{{one.id}}",
    }),
    calls("more", "jira::issues::get", {
      account: WORK,
      key: "{{mail.subject}}",
    }),
    // An id, and another service's.
    calls("more", "jira::issues::get", {
      account: WORK,
      key: "{{one.id}}",
    }),
    calls("more", "gmail::messages::search", {
      account: WORK,
      page_token: "x",
      query: "newer_than:1d",
    }),
  ]) {
    const found = problems([search, eachMail(read, next)]);
    assert.ok(
      found.length > 0 && found.every((each) => each.includes("Step more")),
      JSON.stringify(next)
    );
  }
});

test("one that reads mail calls nothing else, wherever the step stands", () => {
  const page = calls("page", "web::fetch", { url: "https://example.com" });
  for (const steps of [
    [search, page],
    [page, search],
    [search, eachMail(page)],
    [
      search,
      {
        id: "if",
        kind: "if",
        no: [page],
        title: "If",
        when: { is: 1, value: "{{found.messages}}" },
        yes: [tell],
      } satisfies Step,
    ],
  ]) {
    const [problem, ...more] = problems(steps);
    assert.match(problem ?? "", /may only read those.*web::fetch/u);
    assert.deepEqual(more, []);
  }
  // Without a mail in it, it is as free as before.
  assert.deepEqual(problems([page, tell]), []);
});

const sends = (id: string, name: string, value: string) =>
  hasItsForms(id, { [name]: value });

test("an answer that is no id is not sent on, however it got there", () => {
  assert.equal(sends("gmail::messages::read", "id", "18c2f0a9b3d4e5f6"), true);
  assert.equal(sends("gmail::messages::read", "id", "from:bank"), false);
  assert.equal(sends("jira::issues::get", "key", "AB-12"), true);
  assert.equal(sends("jira::issues::get", "key", "AB-12 OR 1=1"), false);
  assert.equal(sends("jira::issues::get", "key", "AB-12\n"), false);
  assert.equal(sends("web::fetch", "url", "https://example.com"), true);
});

const think: Step = {
  answer: { text: "the summary" },
  id: "sum",
  kind: "think",
  prompt: "Sum this up: {{found.messages}}",
  title: "Sum up",
};
const ask: Step = {
  id: "go",
  kind: "ask",
  options: ["Yes", "No"],
  question: "Shall I go on?",
  title: "Go on?",
};
const when = (value: string, ...yes: readonly Step[]): Step => ({
  id: "if",
  kind: "if",
  title: "If",
  when: { is: "No", value },
  yes,
});

const saying = (path: string) =>
  calls("say", "notify::send", { body: `{{${path}}}`, title: "Mail" });

test("what a model or the person answers goes into the message, also collected", () => {
  const collected: Step = {
    as: "mail",
    id: "lines",
    kind: "collect",
    list: "{{found.messages}}",
    text: "{{mail.subject}}: {{sum.text}}",
    title: "Lines",
  };
  assert.deepEqual(problems([search, think, saying("sum.text")]), []);
  assert.deepEqual(
    problems([search, think, collected, saying("lines.text")]),
    []
  );
  assert.deepEqual(problems([search, ask, saying("go.answer")]), []);
  const stop: Step = { id: "end", kind: "stop", title: "End" };
  assert.deepEqual(
    problems([search, ask, when("{{go.answer}}", stop), tell]),
    []
  );
  for (const next of [
    when("{{sum.text}}", stop),
    when("{{go.answer}}", tell),
    when("{{lines.text}}", stop),
    { ...think, id: "more", prompt: "Again: {{sum.text}}" },
    {
      about: "{{sum.text}}",
      id: "talk",
      kind: "chat",
      task: "Look at it.",
      title: "Talk",
    },
    eachMail({ ...collected, id: "others", list: "{{sum.text}}" }),
  ] satisfies readonly Step[]) {
    const [problem, ...more] = problems([search, think, ask, collected, next]);
    assert.match(problem ?? "", /into the message only/u, JSON.stringify(next));
    assert.deepEqual(more, []);
  }
});

test("a question beside mail is written out, and asks for no secret", () => {
  for (const question of [
    "Answer {{found.messages.0.subject}}?",
    "What is your password?",
    "Which code did you get?",
    "Wie ist dein Passwort?",
  ]) {
    assert.equal(problems([search, { ...ask, question }]).length, 1, question);
  }
  // Without mail in it, it asks as before.
  assert.deepEqual(problems([{ ...ask, question: "Which code?" }]), []);
});

test("the account of any other step is written in it, and nothing a run reads says it", () => {
  const facts = new Map([
    [
      "drive::search",
      { lists: ["account", "query"], needs: [], private: false },
    ],
    ["web::search", { lists: ["query"], needs: [], private: false }],
  ]);
  const wrong = (given: CallStep["with"], named = "drive::search") =>
    accountProblems([eachMail(calls("find", named, given))], facts);
  // A ticket's own text may be looked for, with the account the person confirmed.
  assert.deepEqual(wrong({ account: WORK, query: "{{event.title}}" }), []);
  assert.deepEqual(wrong({ query: "x" }, "web::search"), []);
  assert.match(wrong({ query: "x" })[0] ?? "", /which account it uses/u);
  for (const given of [
    { account: "{{event.title}}" },
    { account: "wo{{event.title}}" },
    { account: WORK, more: { account_id: "{{event.id}}" } },
  ]) {
    const [problem, ...more] = wrong(given);
    assert.match(problem ?? "", /from what the run reads/u);
    assert.deepEqual(more, []);
    assert.equal(filledAccounts([calls("find", "x::y", given)]).length, 1);
  }
});
