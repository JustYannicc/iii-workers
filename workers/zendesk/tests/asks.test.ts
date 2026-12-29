// The functions that ask: nothing is sent without the person's approval of exactly that call,
// nothing is changed when Zendesk has something else than they read, and what goes out once both
// hold.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/service";
import { call } from "iii-effect";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { changes } from "./changes.ts";
import {
  allowed,
  lineOf,
  linesOf,
  lineOfUntyped,
  unasked,
  untyped,
} from "./gate.ts";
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
    assert.ok(ran.stays);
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

/** A problem with three tickets linked to it as incidents, one of them solved. */
const problem = (sent: Parameters<ReturnType<typeof world>>[0]) => {
  if (sent.method === "PUT") {
    return ok({ ticket: rawTicket(7) });
  }
  if (sent.path === "/api/v2/tickets/7/incidents.json") {
    return ok({
      next_page: null,
      tickets: [{ status: "open" }, { status: "solved" }, { status: "hold" }],
    });
  }
  return sent.path === "/api/v2/tickets/7.json"
    ? ok({
        ticket: rawTicket(7, "acme", { has_incidents: true, type: "problem" }),
      })
    : world()(sent);
};

test("solving a problem says how many incidents are solved with it, and is held to it", async () => {
  const { id: _id, ...on } = update;
  const solved = { ...update, status: "solved" as const };
  const reply = {
    ...on,
    body: "Fixed.",
    public: true,
    status: "solved" as const,
    ticket_id: 7,
  };
  const ran = await Promise.all([
    allowed(contracts.updateTicket, solved, problem),
    allowed(contracts.updateTicket, { ...solved, incidents_now: 3 }, problem),
    allowed(contracts.createComment, reply, problem),
    allowed(contracts.updateTicket, { ...solved, incidents_now: 2 }, problem),
    allowed(contracts.createComment, { ...reply, incidents_now: 2 }, problem),
    // One that solves nothing looks for none.
    allowed(contracts.updateTicket, update, problem),
  ]);
  assert.deepEqual(
    ran.map(({ changes: sent, failure }) => [failure, sent.length]),
    [
      ["reads_otherwise", 0],
      ["reads_otherwise", 0],
      ["reads_otherwise", 0],
      [undefined, 1],
      [undefined, 1],
      [undefined, 1],
    ]
  );
  assert.equal(
    ran.at(-1)?.paths.some((path) => path.includes("incidents")),
    false
  );
  assert.match(
    await lineOf(contracts.describeCreateComment, {
      ...reply,
      incidents_now: 2,
    }),
    /status solved\. SOLVES ITS 2 OPEN INCIDENTS TOO, with this text on each\. They are mailed\. As /u
  );
  assert.equal(
    await lineOf(contracts.describeUpdateTicket, {
      ...update,
      incidents_now: 2,
    }),
    "This will be refused: incidents_now goes with status solved"
  );
});

test("a line with little room still says that the text goes on each incident, or is refused", async () => {
  const reply = {
    account: "work",
    body: "Hi Ada, your order was held up by the printer fault we fixed this morning, so it goes out today. Thanks",
    cc_now: ["bo@example.com"],
    incidents_now: 14,
    public: true,
    requester_now: "ada.lovelace@example.com",
    status: "solved" as const,
    subject_now: "Wireless network drops out twice a day",
    ticket_id: 48_213,
  };
  const line = await lineOf(contracts.describeCreateComment, reply);
  assert.match(
    line,
    /^Reply in PUBLIC on .* SOLVES ITS 14 OPEN INCIDENTS TOO, THIS TEXT ON EACH\. They are mailed\. As account "work"$/u
  );
  const more = Array.from({ length: 60 }, (_, at) => [
    `${"b".repeat(at)}bo@example.com`,
  ]);
  const comment = {
    files: [],
    formatted: false,
    public: true,
    text: reply.body,
    uploads: [],
  };
  const { body: _body, public: _public, status: _status, ...on } = reply;
  const macro = {
    ...on,
    changes: ['status "solved"'],
    comment,
    id: 3,
    left_out: [],
    macro_name: "Close as solved",
  };
  const all = [
    ...(await linesOf(
      contracts.describeCreateComment,
      more.flatMap((cc_now) => [
        { ...reply, cc_now },
        { ...reply, cc_now, public: false },
      ])
    )),
    ...(await linesOf(
      contracts.describeApplyMacro,
      more.flatMap((cc_now) => [
        { ...macro, cc_now },
        { ...macro, cc_now, comment: { ...comment, public: false } },
      ])
    )),
  ];
  const refused = all.filter((one) => one.startsWith("This will be refused"));
  assert.ok(refused.length > 0 && refused.length < all.length);
  for (const one of all.filter((each) => !refused.includes(each))) {
    assert.match(
      one,
      /^(?:Add an internal note|Apply|Reply in PUBLIC).* INCIDENTS TOO, (?:THIS TEXT ON EACH|with this text on each)\. /u
    );
  }
});

/** The preview of a macro that sets a custom status, all that Zendesk says of the status after it. */
const withStatus = async (says: Readonly<Record<string, string>>) => {
  const macro = await macroWith({}, []);
  const { status: _status, ...ticket } = rawTicket(7);
  const { run } = answering((sent) => {
    if (sent.path === "/api/v2/custom_statuses/62.json") {
      return ok({ custom_status: { ...says, agent_label: "Done", id: 62 } });
    }
    if (sent.path === MACRO) {
      return ok({ result: { ticket: { ...ticket, custom_status_id: 62 } } });
    }
    return sent.path.startsWith("/api/v2/tickets/7")
      ? problem(sent)
      : macro.has(sent);
  });
  return await run(call(contracts.previewMacro, { id: 3, ticket_id: 7 }));
};

test("a macro whose custom status stands for solved solves a problem's incidents too", async () => {
  const [solved, held, unsaid] = await Promise.all([
    withStatus({ status_category: "solved" }),
    withStatus({ status_category: "hold" }),
    withStatus({}),
  ]);
  assert.equal(success(solved).incidents_now, 2);
  assert.equal(success(held).incidents_now, undefined);
  assert.match(JSON.stringify(unsaid), /not_found/u);
});

test("a macro that solves a problem says so in its preview, and applying it is held to it", async () => {
  const macro = await macroWith(
    { comment: { body: "Fixed.", public: true }, ticket: { status: "solved" } },
    []
  );
  const has: typeof macro.has = (sent) =>
    sent.path === "/api/v2/tickets/7.json" ||
    sent.path === "/api/v2/tickets/7/incidents.json"
      ? problem(sent)
      : macro.has(sent);
  const { run } = answering(has);
  const preview = success(
    await run(call(contracts.previewMacro, { id: 3, ticket_id: 7 }))
  );
  assert.equal(preview.incidents_now, 2);
  const input = { ...preview, id: 3, ticket_id: 7 };
  assert.match(
    await lineOf(contracts.describeApplyMacro, input),
    /SOLVES ITS 2 OPEN INCIDENTS TOO, with this text on each\. It may mail them/u
  );
  const { incidents_now: _two, ...without } = input;
  const [unsaid, said] = await Promise.all([
    allowed(contracts.applyMacro, without, has),
    allowed(contracts.applyMacro, input, has),
  ]);
  assert.deepEqual([unsaid.failure, unsaid.changes], ["reads_otherwise", []]);
  assert.equal(said.failure, undefined, said.said);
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
      uploads: ["macro-file"],
    },
    followers_now: [],
    left_out: [],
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
        uploads: ["macro-file"],
      },
      id: 3,
      left_out: [],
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
    readonly actions?: readonly {
      readonly field: string;
      readonly value?: unknown;
    }[];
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
    if (sent.path === "/api/v2/macros/3.json") {
      return ok({
        macro: { actions: outcome.actions ?? [], id: 3, title: "Support" },
      });
    }
    if (sent.path === "/api/v2/users/me.json") {
      return ok({ user: { id: 42 } });
    }
    if (sent.path.startsWith("/api/v2/groups/")) {
      return ok({ group: { name: "Support" } });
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
  // The same file by its name and number, handed out as something else.
  const other = await macroWith({ comment: { ...REPLY, uploads: ["u2"] } });
  const swapped = await applied({ has: other.has, preview: before.preview });
  assert.deepEqual([swapped.failure, swapped.changes], ["reads_otherwise", []]);
  // Nobody can say which files it would attach.
  const unclear = await macroWith({ comment: REPLY }, []);
  assert.equal(unclear.preview._tag, "Failure");
});

test("a macro's people go as Zendesk takes them", async () => {
  const made = await macroWith(
    {
      comment: { body: "Hi", public: true },
      ticket: {
        collaborator_ids: [77, 42],
        due_at: "2026-12-31T10:00:00Z",
        email_cc_ids: [77],
        follower_ids: [42],
      },
    },
    []
  );
  assert.deepEqual(success(made.preview).changes, [
    'due at "2026-12-31T10:00:00Z"',
    'copied in "agent77@example.com"',
    'followers "agent42@example.com"',
  ]);
  const ran = await applied(made);
  assert.equal(ran.failure, undefined, ran.said);
  assert.deepEqual(ran.changes[0]?.body, {
    ticket: {
      comment: { body: "Hi", public: true },
      due_at: "2026-12-31T10:00:00Z",
      email_ccs: [{ action: "put", user_id: 77 }],
      followers: [{ action: "put", user_id: 42 }],
      safe_update: true,
      updated_stamp: "2026-12-02T10:00:00Z",
    },
  });
});

for (const [what, outcome, files, left] of [
  [
    "a change this worker does not know",
    { ticket: { share_ticket: "partner", status: "solved" } },
    [],
    ["share ticket"],
  ],
  [
    "CCs beside an internal note, which Zendesk does not change then",
    {
      comment: { body: "Hi", public: false },
      ticket: { email_cc_ids: [77], status: "solved" },
    },
    [],
    ["CCs with an internal note"],
  ],
  [
    "a file without any words",
    { ticket: { status: "solved" } },
    [{ filename: "manual.pdf", id: 100 }],
    ['file "manual.pdf" without words'],
  ],
  [
    "a file Zendesk hands no upload for",
    { comment: { body: "Hi", public: true } },
    [{ filename: "manual.pdf", id: 100 }],
    ['file "manual.pdf" that Zendesk gives no upload for'],
  ],
  [
    "a side conversation, which the outcome says nothing of",
    {
      actions: [
        { field: "status", value: "solved" },
        {
          field: "side_conversation",
          value: ["Hi", "<p>x</p>", "di@example.com"],
        },
        { field: "side_conversation_slack", value: ["Hi"] },
      ],
      ticket: { status: "solved" },
    },
    [],
    ["side conversation", "side conversation slack"],
  ],
  [
    "a follower the outcome does not show",
    {
      actions: [{ field: "follower", value: "42" }],
      ticket: { status: "solved" },
    },
    [],
    ["follower"],
  ],
  [
    "changes a full ticket does not have",
    {
      actions: [
        { field: "follower", value: "43" },
        { field: "cc", value: "current_user" },
        { field: "custom_fields_88", value: "gold" },
        { field: "custom_fields_89", value: "blue" },
        { field: "current_tags", value: "thanked vip" },
        { field: "remove_tags", value: "hardware" },
        { field: "priority", value: "low" },
      ],
      ticket: {
        custom_fields: [{ id: 88, value: null }],
        email_cc_ids: [77],
        follower_ids: [42],
        tags: ["hardware", "thanked"],
      },
    },
    [],
    [
      "follower",
      "cc",
      "custom fields 88",
      "custom fields 89",
      "current tags",
      "remove tags",
      "priority",
    ],
  ],
  [
    "words for one channel only",
    {
      actions: [{ field: "comment_value", value: ["channel:chat", "Hey"] }],
      comment: {
        body: "Hi",
        public: true,
        scoped_body: [
          ["channel:all", "Hi"],
          ["channel:chat", "Hey"],
        ],
      },
    },
    [],
    ['comment value for "channel:chat" only', 'other words for "channel:chat"'],
  ],
  [
    "a follower who is only copied in",
    {
      actions: [{ field: "follower", value: "77" }],
      ticket: {
        collaborator_ids: [77],
        email_cc_ids: [77],
        follower_ids: [],
        status: "solved",
      },
    },
    [],
    ["follower"],
  ],
  [
    "plain text that says something else than the formatted one",
    {
      comment: {
        body: "Refund 10",
        html_body: "<p>Refund 100</p>",
        public: true,
      },
    },
    [],
    ["other words as plain text"],
  ],
  [
    "words in angle brackets, or a space, for one channel only",
    {
      comment: {
        body: "Hi, not now here",
        public: true,
        scoped_body: [
          ["channel:all", "Hi, not now here"],
          ["channel:web", "Hi, not now <Ada> here"],
          ["channel:chat", "Hi, not nowhere"],
        ],
      },
    },
    [],
    ['other words for "channel:web"', 'other words for "channel:chat"'],
  ],
  [
    "a link of one channel's own",
    {
      comment: {
        html_body: '<p>See <a href="https://a.example.com">this</a></p>',
        public: true,
        scoped_body: [
          [
            "channel:all",
            '<b>See</b> <a href="https://a.example.com">this</a>',
          ],
          [
            "channel:chat",
            '<p>See <a href="https://b.example.com">this</a></p>',
          ],
        ],
      },
    },
    [],
    ['other words for "channel:chat"'],
  ],
  [
    "a second comment",
    {
      comment: { body: "Hi", public: true },
      ticket: { comment: { body: "Between us", public: false } },
    },
    [],
    ["a second comment"],
  ],
] as const) {
  test(`a macro with ${what} is refused, not done in part`, async () => {
    const made = await macroWith(outcome, files);
    const preview = success(made.preview);
    assert.deepEqual(preview.left_out, left);
    const call_ = { ...preview, id: 3, ticket_id: 7 };
    assert.match(
      await lineOf(contracts.describeApplyMacro, call_),
      /^This will be refused: the macro also does what cannot be done here/u
    );
    // A call that leaves it out by itself is held to the macro as it is.
    const hidden = await allowed(
      contracts.applyMacro,
      { ...call_, left_out: [] },
      made.has
    );
    assert.deepEqual([hidden.failure, hidden.changes], ["reads_otherwise", []]);
  });
}

test("every action the worker does is known by its field, and the outcome shows it", async () => {
  const made = await macroWith(
    {
      actions: [
        { field: "assignee_id", value: "current_user" },
        { field: "comment_mode_is_public", value: "true" },
        { field: "comment_value", value: ["channel:all", "Hi & bye"] },
        { field: "comment_value_html", value: "<p>Hi &amp; bye</p>" },
        { field: "custom_fields_88", value: "gold" },
        { field: "group_id", value: "360" },
        { field: "remove_tags", value: "hardware" },
        { field: "type", value: "task" },
        // As they are already, or worked out by Zendesk.
        { field: "priority", value: "high" },
        { field: "current_tags", value: "" },
        { field: "subject", value: "{{ticket.title}}" },
        { field: "follower", value: "current_user" },
        { field: "cc", value: "77" },
      ],
      comment: {
        body: "Hi & bye",
        public: true,
      },
      ticket: {
        assignee_id: 42,
        // The same comment, given a second time, with what the first leaves out.
        comment: {
          body: "Hi & bye",
          html_body: "<p>Hi &amp; bye</p>",
          scoped_body: [
            ["channel:all", "<div>Hi &amp;&nbsp;bye</div>"],
            ["channel:chat", "Hi & bye"],
          ],
        },
        custom_fields: [{ id: 88, value: "gold" }],
        email_cc_ids: [77],
        follower_ids: [42],
        group_id: 361,
        tags: [],
        type: "task",
      },
    },
    []
  );
  const preview = success(made.preview);
  assert.deepEqual(preview.left_out, []);
  // It is sent as formatted as Zendesk has it.
  assert.equal(preview.comment?.text, "<p>Hi &amp; bye</p>");
  // Two groups may be called the same: its number says which.
  assert.ok(preview.changes.includes('group "Support" (361)'));
});

test("a formatted comment and its plain text are one, however the plain text marks it", async () => {
  const made = await macroWith(
    {
      comment: {
        body: "Hi **Ada**\n\n1. See [the page](https://a.example.com/x)\n2. Pay 10 & go\n* done",
        html_body:
          '<p>Hi <b>Ada</b></p><ol><li>See <a href="https://a.example.com/x">the page</a></li><li>Pay 10 &amp; go</li></ol><ul><li>done</li></ul>',
        public: true,
      },
    },
    []
  );
  assert.deepEqual(success(made.preview).left_out, []);
});

test("a macro moved to another group of the same name is not saved", async () => {
  const before = await macroWith({ ticket: { group_id: 361 } }, []);
  const after = await macroWith({ ticket: { group_id: 362 } }, []);
  const ran = await applied({ has: after.has, preview: before.preview });
  assert.deepEqual([ran.failure, ran.changes], ["reads_otherwise", []]);
});

test("an API token's line says who made it, for whom and when it was last used, and is held to it", async () => {
  const token = {
    created_now: "2026-01-01",
    description_now: "Support",
    id: 4,
  };
  const known = {
    ...token,
    assigned_to_now: "agent42@example.com",
    last_used_now: "2026-12-20",
    made_by_now: "ada@example.com",
  };
  const raw = {
    created_at: "2026-01-01",
    description: "Support",
    id: 4,
  };
  const has = world();
  const ran = await Promise.all([
    // Read as never used, or as made by nobody.
    allowed(contracts.deleteApiToken, token, has),
    allowed(
      contracts.deleteApiToken,
      { ...known, last_used_now: "2026-01-02" },
      has
    ),
    allowed(contracts.deleteApiToken, { ...known, made_by_now: "x" }, has),
    allowed(contracts.deleteApiToken, { ...known, assigned_to_now: "x" }, has),
    // Zendesk does not say when: that is not never.
    allowed(contracts.deleteApiToken, token, () => ok({ api_tokens: [raw] })),
  ]);
  assert.deepEqual(
    ran.map(({ changes: sent, failure }) => [failure, sent.length]),
    [
      ["reads_otherwise", 0],
      ["reads_otherwise", 0],
      ["reads_otherwise", 0],
      ["reads_otherwise", 0],
      ["not_found", 0],
    ]
  );
  assert.match(
    await lineOf(contracts.describeDeleteApiToken, token),
    /made "2026-01-01" by nobody Zendesk names, NEVER used: /u
  );
  const never = await allowed(contracts.deleteApiToken, token, (sent) =>
    sent.method === "GET"
      ? ok({ api_tokens: [{ ...raw, last_used: null }] })
      : ok(null)
  );
  assert.equal(never.failure, undefined, never.said);
});

test("a token made for an agent who is deleted by now can be deleted", async () => {
  const has = world();
  const input = {
    assigned_to_now: "Gone",
    created_now: "2026-01-01",
    description_now: "Support",
    id: 4,
    last_used_now: "2026-12-20",
    made_by_now: "ada@example.com",
  };
  const ran = await allowed(contracts.deleteApiToken, input, (sent) => {
    if (sent.path === "/api/v2/users/show_many.json") {
      return ok({
        users:
          sent.query?.include_deleted === "true"
            ? [{ email: null, id: 42, name: "Gone" }]
            : [],
      });
    }
    return sent.method === "GET" ? has(sent) : ok(null);
  });
  assert.equal(ran.failure, undefined, ran.said);
});

test("a token that was turned off and then not deleted is told as one that no longer works", async () => {
  const input = {
    created_now: "2026-01-01",
    description_now: "Support",
    id: 4,
  };
  const kept = { created_at: "2026-01-01", description: "Support", id: 4 };
  const nobody = new ServiceUnavailable({
    not_sent: true,
    reason: "Zendesk did not answer: it could not be reached",
    service: "zendesk",
  });
  for (const answer of [
    { body: { error: "words of the service" }, status: 403 },
    nobody,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate, one call at a time.
    const ran = await allowed(contracts.deleteApiToken, input, (sent) => {
      if (sent.method === "DELETE") {
        return answer;
      }
      return ok(
        sent.method === "GET"
          ? { api_tokens: [{ ...kept, last_used: null }] }
          : null
      );
    });
    assert.deepEqual(
      ran.changes.map(({ method }) => method),
      ["PUT", "DELETE"]
    );
    assert.match(ran.said, /was turned off and no longer works/u);
    assert.doesNotMatch(ran.said, /words of the service|nothing was sent/u);
  }
});

test("an OAuth client Zendesk says nothing of is told as that, not as used by nobody known", async () => {
  const line = await lineOf(contracts.describeDeleteOAuthClient, {
    id: 9,
    identifier_now: "agents",
    name_now: "Support",
  });
  assert.match(line, /Zendesk names no company or maker\. As /u);
});

test("a macro's comment that may be public or not is refused", async () => {
  const made = await macroWith({ comment: { body: "Hi" } }, []);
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
      redirect_uris: ["https://new.example.com/back"],
      redirect_uris_now: [uri],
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
  const twice = await lineOf(contracts.describeUpdateOAuthClient, {
    id: 9,
    name_now: "Support",
    redirect_uris: ["https://new.example.com/back"],
    redirect_uris_now: [uri, uri],
  });
  assert.equal(twice, "This will be refused: it names an address twice");
});

const FILE = {
  base64: "aGk=",
  content_type: "text/plain",
  file_name: "a.txt",
};

test("a reply takes only a file this worker uploaded, by the name it was uploaded as", async () => {
  const usual = world();
  const has: typeof usual = (sent) => {
    if (sent.path === "/api/v2/uploads.json") {
      // Zendesk may keep a name of its own.
      return ok({
        upload: {
          attachment: { file_name: "a_1.txt", id: 77 },
          token: "own-token",
        },
      });
    }
    return sent.method === "PUT" ? ok({ ticket: rawTicket(7) }) : usual(sent);
  };
  const made = await allowed(contracts.createUpload, FILE, has);
  assert.match(JSON.stringify(made.answer), /"file_name":"a_1\.txt"/u);
  const reply = async (file_name: string, upload: string) =>
    await allowed(
      contracts.createComment,
      {
        body: "Here",
        public: true,
        requester_now: "ada@example.com",
        subject_now: "Printer jam",
        ticket_id: 7,
        uploads: [{ file_name, upload }],
      },
      has
    );
  const [right, renamed, foreign] = await Promise.all([
    reply("a_1.txt", "own-token"),
    reply("a.txt", "own-token"),
    reply("a_1.txt", "somebody-elses"),
  ]);
  assert.equal(right.failure, undefined, right.said);
  assert.deepEqual([renamed.failure, renamed.paths], ["reads_otherwise", []]);
  assert.deepEqual([foreign.failure, foreign.paths], ["not_found", []]);
  // A token opens the file: no failure repeats it.
  assert.doesNotMatch(`${renamed.said}${foreign.said}`, /own-token|somebody/u);
});

test("a ticket's first comment goes out as public as the line says", async () => {
  const has = world();
  const ran = await allowed(
    contracts.createTicket,
    { body: "It jams.", subject: "Printer jam" },
    (sent) =>
      sent.method === "POST" ? ok({ ticket: rawTicket(7) }) : has(sent)
  );
  assert.deepEqual(ran.changes[0]?.body, {
    ticket: {
      comment: { body: "It jams.", public: true },
      subject: "Printer jam",
    },
  });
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
    lineOf(contracts.describeUpdateTicket, {
      ...update,
      add_tags: ["{{ticket.id}}"],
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
