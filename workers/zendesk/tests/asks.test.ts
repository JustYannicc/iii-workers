// The functions that ask: nothing is sent without the person's approval of exactly that call,
// nothing is changed when Zendesk has something else than they read, and what goes out once both
// hold.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { allowed, lineOf, lineOfUntyped, unasked, untyped } from "./gate.ts";
import { answering, ok, rawTicket, success } from "./harness.ts";
import { world } from "./there.ts";

for (const one of changes) {
  test(`${one.id} sends nothing the person said no to, or that no session asked`, async () => {
    const denied = await one.denied();
    assert.deepEqual([denied.failure, denied.paths], ["not_allowed", []]);
    const outside = await one.unasked();
    assert.deepEqual(
      [outside.failure, outside.paths],
      ["not_through_harness", []]
    );
  });

  test(`${one.id} does exactly what was approved`, async () => {
    const ran = await one.approved();
    assert.equal(ran.failure, undefined, ran.said);
    assert.deepEqual(ran.paths, one.expected.paths);
    assert.equal(ran.changes.length, 1);
    assert.deepEqual(ran.changes[0]?.body, one.expected.body);
  });

  test(`${one.id} tells the person approving it what it does`, async () => {
    assert.equal(await one.line(), one.expected.line);
  });

  for (const [at, elsewhere] of one.elsewhere.entries()) {
    test(`${one.id} changes nothing when Zendesk has it otherwise (${at + 1})`, async () => {
      const ran = await elsewhere();
      assert.deepEqual(ran.changes, []);
      assert.equal(ran.failure, "reads_otherwise");
      // What Zendesk has instead is not said: a failure ends up in traces.
      assert.doesNotMatch(ran.said, /grace|Sales|Another/u);
    });
  }
}

const update = {
  id: 7,
  requester_now: "ada@example.com",
  status: "open",
  subject_now: "Printer jam",
} as const;

test("somebody copied in whom the person did not read stops the change", async () => {
  const has = world();
  const ran = await allowed(contracts.updateTicket, update, (sent) =>
    sent.path === "/api/v2/tickets/7.json"
      ? ok({ ticket: rawTicket(7, "acme", { email_cc_ids: [77] }) })
      : has(sent)
  );
  assert.deepEqual([ran.failure, ran.changes], ["reads_otherwise", []]);
});

test("a person Zendesk does not name stops the change", async () => {
  const has = world();
  const ran = await allowed(contracts.updateTicket, update, (sent) =>
    sent.path === "/api/v2/users/show_many.json" ? ok({ users: [] }) : has(sent)
  );
  assert.deepEqual([ran.failure, ran.changes], ["not_found", []]);
});

test("a change hands back what the ticket was", async () => {
  const has = world();
  const ran = await allowed(contracts.updateTicket, update, (sent) =>
    sent.method === "GET"
      ? has(sent)
      : ok({ ticket: rawTicket(7, "acme", { status: "pending" }) })
  );
  assert.match(JSON.stringify(ran.answer), /"before":\{.*"status":"open"/u);
});

test("the preview of a macro is what applying it takes, and changes nothing", async () => {
  const { run, sent } = answering(world());
  const preview = success(
    await run(call(contracts.previewMacro, { id: 3, ticket_id: 7 }))
  );
  assert.deepEqual(preview, {
    cc_now: [],
    changes: [
      'copied in "agent77@example.com"',
      'status "solved"',
      'add tags "thanked"',
    ],
    comment: {
      files: 1,
      formatted: true,
      public: true,
      text: "<p>Thanks!</p>",
    },
    macro_name: "Support",
    requester_now: "ada@example.com",
    subject_now: "Printer jam",
  });
  assert.ok(sent.every(({ method }) => method === "GET"));
  const has = world();
  const ran = await allowed(
    contracts.applyMacro,
    { ...preview, id: 3, ticket_id: 7 },
    (one) => (one.method === "GET" ? has(one) : ok({ ticket: rawTicket(7) }))
  );
  assert.equal(ran.failure, undefined, ran.said);
});

test("a macro that would say something else by then is not saved", async () => {
  const ran = await allowed(
    contracts.applyMacro,
    {
      changes: [
        'copied in "agent77@example.com"',
        'status "solved"',
        'add tags "thanked"',
      ],
      comment: {
        files: 1,
        formatted: true,
        public: true,
        text: "<p>Thanks a lot!</p>",
      },
      id: 3,
      macro_name: "Support",
      requester_now: "ada@example.com",
      subject_now: "Printer jam",
      ticket_id: 7,
    },
    world()
  );
  assert.deepEqual([ran.failure, ran.changes], ["reads_otherwise", []]);
});

test("a placeholder Zendesk would fill in after the approval is refused", async () => {
  const reply = {
    body: "Hello {{ticket.requester.phone}}",
    public: true,
    requester_now: "ada@example.com",
    subject_now: "Printer jam",
    ticket_id: 7,
  };
  const line = await lineOf(contracts.describeCreateComment, reply);
  assert.match(line, /^This will be refused: it holds a \{\{placeholder\}\}/u);
});

test("a field the function does not take is refused by its name, and the person is told so", async () => {
  const input = { file_name: "a.txt", notify: "team@example.com" };
  const refused = await unasked(
    untyped(contracts.createUpload),
    { ...input, base64: "aGk=", content_type: "text/plain" },
    world()
  );
  assert.match(refused.said, /it takes no field notify/u);
  assert.deepEqual(refused.paths, []);
  const line = await lineOfUntyped(contracts.describeCreateUpload, {
    ...input,
    base64: "aGk=",
    content_type: "text/plain",
  });
  assert.match(line, /^This will be refused: it takes no field notify/u);
});

test("somebody else's sign-in is looked for in the list only an admin gets", async () => {
  const has = world();
  const ran = await allowed(
    contracts.revokeOAuthToken,
    { client_name: "Support", id: 12, user_email: "ada@example.com" },
    (sent) => {
      if (sent.method === "DELETE") {
        return ok(null);
      }
      return sent.path === "/api/v2/oauth/tokens.json" &&
        sent.query?.all !== "true"
        ? ok({ tokens: [] })
        : has(sent);
    }
  );
  assert.equal(ran.failure, undefined, ran.said);
  assert.equal(ran.changes.length, 1);
});
