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

/** The ticket with these fields, read and then changed as `input` says. */
const updated = async (
  more: Parameters<typeof rawTicket>[2],
  input: typeof contracts.updateTicket.input.Type = update
) => {
  const has = world();
  return await allowed(contracts.updateTicket, input, (sent) => {
    if (sent.method === "PUT") {
      return ok({ ticket: rawTicket(7) });
    }
    return sent.path === "/api/v2/tickets/7.json"
      ? ok({ ticket: rawTicket(7, "acme", more) })
      : has(sent);
  });
};

test("somebody copied in who follows too, and a follower, are each named", async () => {
  const both = { email_cc_ids: [77], follower_ids: [77] };
  // An account without the newer CCs may answer the same people twice.
  const older = { collaborator_ids: [77], follower_ids: [77] };
  const missing = await Promise.all([
    updated(both),
    updated(older),
    updated(both, { ...update, followers_now: ["agent77@example.com"] }),
  ]);
  for (const ran of missing) {
    assert.deepEqual([ran.failure, ran.changes], ["reads_otherwise", []]);
  }
  const people = ["Agent77@example.com"];
  const named = await Promise.all([
    updated(both, { ...update, cc_now: people, followers_now: people }),
    updated(older, { ...update, followers_now: people }),
  ]);
  for (const ran of named) {
    assert.equal(ran.failure, undefined, ran.said);
  }
  const line = await lineOf(contracts.describeUpdateTicket, {
    ...update,
    cc_now: ["bo@example.com"],
    followers_now: ["cy@example.com"],
  });
  assert.match(
    line,
    /, copied to "bo@example\.com", followed by "cy@example\.com": /u
  );
});

test("an updated_at that is not the ticket's own stops the change", async () => {
  const ran = await updated(
    {},
    { ...update, updated_at: "2099-01-01T00:00:00Z" }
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
      files: [{ id: 100, name: "manual.pdf" }],
      formatted: true,
      public: true,
      text: "<p>Thanks!</p>",
    },
    followers_now: [],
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
        files: [{ id: 100, name: "manual.pdf" }],
        formatted: true,
        public: true,
        text: "<p>Bye!</p>",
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

const MACRO = "/api/v2/tickets/7/macros/3/apply.json";

/** What the preview of a macro says, and what applying that sends, with this outcome and files. */
const macroWith = async (
  outcome: {
    readonly comment?: object | null;
    readonly ticket?: Parameters<typeof rawTicket>[2];
  },
  files: readonly { readonly filename: string; readonly id: number }[] = [
    { filename: "manual.pdf", id: 100 },
  ]
) => {
  const usual = world();
  const has: typeof usual = (sent) => {
    if (sent.method === "PUT") {
      return ok({ ticket: rawTicket(7) });
    }
    if (sent.path === "/api/v2/macros/3/attachments.json") {
      return ok({ macro_attachments: files });
    }
    return sent.path === MACRO
      ? ok({
          result: {
            comment: outcome.comment ?? null,
            ticket: rawTicket(7, "acme", outcome.ticket ?? {}),
          },
        })
      : usual(sent);
  };
  const { run } = answering(has);
  return {
    has,
    preview: await run(call(contracts.previewMacro, { id: 3, ticket_id: 7 })),
  };
};

const applied = async (made: Awaited<ReturnType<typeof macroWith>>) =>
  await allowed(
    contracts.applyMacro,
    { ...success(made.preview), id: 3, ticket_id: 7 },
    made.has
  );

const REPLY = { body: "Hi", public: true, uploads: ["u1"] };

test("a macro whose file is another one by then is not saved, though as many", async () => {
  const before = await macroWith({ comment: REPLY });
  const after = await macroWith({ comment: REPLY }, [
    { filename: "internal-prices.pdf", id: 101 },
  ]);
  const ran = await applied({ has: after.has, preview: before.preview });
  assert.deepEqual([ran.failure, ran.changes], ["reads_otherwise", []]);
  // Nobody can say which files it would attach.
  const unclear = await macroWith({ comment: REPLY }, []);
  assert.equal(unclear.preview._tag, "Failure");
});

test("a macro's people go as Zendesk takes them, and what is left out is said", async () => {
  const made = await macroWith({
    comment: { body: "Hi", public: true },
    ticket: {
      collaborator_ids: [77, 42],
      email_cc_ids: [77],
      follower_ids: [42],
      share_ticket: "partner",
    },
  });
  assert.deepEqual(success(made.preview).changes, [
    'copied in "agent77@example.com"',
    'followers "agent42@example.com"',
    "leave out share ticket",
    "leave out its 1 files",
  ]);
  const ran = await applied(made);
  assert.equal(ran.failure, undefined, ran.said);
  assert.deepEqual(ran.changes[0]?.body, {
    ticket: {
      comment: { body: "Hi", public: true },
      email_ccs: [{ action: "put", user_id: 77 }],
      followers: [{ action: "put", user_id: 42 }],
      safe_update: true,
      updated_stamp: "2026-12-02T10:00:00Z",
    },
  });
});

test("a macro's CCs stay as they are with an internal note, and the person is told so", async () => {
  const made = await macroWith({
    comment: { body: "Hi", public: false },
    ticket: { due_at: "2026-12-31T10:00:00Z", email_cc_ids: [77] },
  });
  assert.deepEqual(success(made.preview).changes, [
    'due at "2026-12-31T10:00:00Z"',
    "leave the CCs as they are, as Zendesk does with a note",
    "leave out its 1 files",
  ]);
  const ran = await applied(made);
  assert.equal(ran.failure, undefined, ran.said);
  assert.doesNotMatch(JSON.stringify(ran.changes), /email_cc/u);
});

test("a macro's comment that may be public or not is refused", async () => {
  const made = await macroWith({ comment: { body: "Hi" } });
  const line = await lineOf(contracts.describeApplyMacro, {
    ...success(made.preview),
    id: 3,
    ticket_id: 7,
  });
  assert.match(line, /^This will be refused: Zendesk does not say whether/u);
});

test("a mention the cut would hide is named", async () => {
  const reply = {
    body: `${"Road trip ".repeat(20)}@grace please, not me@example.com`,
    public: false,
    requester_now: "ada@example.com",
    subject_now: "Printer jam",
    ticket_id: 7,
  };
  const line = await lineOf(contracts.describeCreateComment, reply);
  assert.match(line, /\(\d+ characters\) naming "@grace"\. /u);
});

test("an address left out of those the person read stops the change of a client", async () => {
  const uri = "https://old.example.com/back";
  const has = world();
  const ran = await allowed(
    contracts.updateOAuthClient,
    {
      id: 9,
      name_now: "Support",
      redirect_uris: [uri],
      redirect_uris_now: [uri, uri],
    },
    (sent) =>
      sent.path === "/api/v2/oauth/clients/9.json"
        ? ok({
            client: {
              id: 9,
              identifier: "agents",
              name: "Support",
              redirect_uri: [uri, "https://connect.example.com/back"],
            },
          })
        : has(sent)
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
  const field = { id: 88, title: "Plan", value: "{{ticket.id}}" };
  const lines = await Promise.all([
    lineOf(contracts.describeCreateComment, reply),
    lineOf(contracts.describeCreateComment, {
      ...reply,
      body: "Hi {% if a %}A{% else %}B{% endif %}",
    }),
    lineOf(contracts.describeUpdateTicket, {
      ...update,
      custom_fields: [field],
    }),
  ]);
  for (const line of lines) {
    assert.match(
      line,
      /^This will be refused: it holds a \{\{placeholder\}\}/u
    );
  }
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
