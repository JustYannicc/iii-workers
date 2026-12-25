// What a change leaves out stays, where Zendesk may take it for none, and what a new list takes the
// place of is said to go and read again.
import assert from "node:assert/strict";

import type { Answer } from "connect/testing";
import type { Effect, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  apiWrite,
  describeApiWrite,
  describeApplyMacro,
  describeUpdateOAuthClient,
  describeUpdateTicket,
  applyMacro,
  createComment,
  createTicket,
  previewMacro,
  WhoMayUseIt,
  updateApiToken,
  updateOAuthClient,
  updateTicket,
} from "../src/contracts.ts";
import { allowed, linesOf, untyped } from "./gate.ts";
import type { Has } from "./gate.ts";
import { answering, ok, rawTicket, success } from "./harness.ts";
import { RESTRICTION, world } from "./there.ts";

type Json = typeof Schema.Json.Type;
const has = world();

/** Each in its turn: the gate holds one approval at a time. */
const inTurn = async <A, B>(all: readonly A[], ask: (one: A) => Promise<B>) => {
  const answers: B[] = [];
  for (const one of all) {
    // oxlint-disable-next-line no-await-in-loop -- see above.
    answers.push(await ask(one));
  }
  return answers;
};

/** A change of a view or a macro: who may use it as Zendesk says it before, and once it is made. */
const changed = async (
  thing: "macro" | "view",
  before: Readonly<Record<string, Json>>,
  after: Answer = ok({ [thing]: before })
) => {
  const id = thing === "view" ? 50 : 3;
  const ran = await allowed(
    apiWrite,
    {
      fields: { title: "Mine" },
      method: "PUT",
      now: { [thing]: "Support" },
      path: `/api/v2/${thing}s/${id}`,
    },
    (sent) =>
      sent.method === "GET"
        ? ok({ [thing]: { id, title: "Support", ...before } })
        : after
  );
  return {
    body: ran.changes[0]?.body,
    came: ran.failure ?? ran.answer?.who_may_use_it,
    said: ran.said,
  };
};
const MINE = { id: 901, type: "User" };
const GROUPS = { id: 360, ids: [360, 361], type: "Group" };

const after = (restriction: Json) => ok({ view: { id: 50, restriction } });

const THINGS = ["macro", "view"] as const;

test("a view or a macro with a new title is sent with whom it was for, and nobody is everybody", async () => {
  const cases = THINGS.flatMap((thing) =>
    [RESTRICTION, GROUPS, MINE, null].map(
      (restriction) => [thing, restriction] as const
    )
  );
  const all = await inTurn(
    cases,
    async ([thing, restriction]) => await changed(thing, { restriction })
  );
  assert.deepEqual(
    all.map(({ body, came }) => [body, came]),
    cases.map(([thing, restriction]) => [
      {
        [thing]:
          restriction === null
            ? { title: "Mine" }
            : { restriction, title: "Mine" },
      },
      "as_before",
    ])
  );
});

test("one Zendesk does not say the people of is not changed", async () => {
  const unsaid: readonly Parameters<typeof changed>[1][] = [
    {},
    { restriction: {} },
    { restriction: "all" },
    { restriction: { type: "Group" } },
  ];
  const all = await inTurn(
    THINGS.flatMap((thing) => unsaid.map((before) => [thing, before] as const)),
    async ([thing, before]) => await changed(thing, before)
  );
  for (const { body, came, said } of all) {
    assert.deepEqual([body, came], [undefined, "WhoMayUseIt"]);
    assert.match(said, /"reason":"not_said"/u);
  }
});

test("one whose group may be gone fails with that and Zendesk's status, and any other refusal as it is", async () => {
  const sent = { restriction: RESTRICTION };
  const gone = await inTurn(
    THINGS,
    async (thing) => await changed(thing, sent, ok({}, 422))
  );
  for (const { came, said } of gone) {
    assert.equal(came, "WhoMayUseIt");
    assert.match(said, /"reason":"refused"/u);
    assert.match(said, /"status":422/u);
  }
  assert.match(
    new WhoMayUseIt({ reason: "refused", status: 422 }).message,
    /\(HTTP 422\), and nothing was changed.*may be why/u
  );
  const other = await changed("macro", sent, ok({}, 403));
  const open = await changed("view", { restriction: null }, ok({}, 422));
  assert.deepEqual(
    [other.came, open.came],
    ["ServiceRefused", "ServiceRefused"]
  );
});

test("the answer says whether who may use it is as before", async () => {
  const before = { restriction: GROUPS };
  const cases: readonly (readonly [Answer, string])[] = [
    [after({ ...GROUPS, ids: [361, 360] }), "as_before"],
    [after(null), "changed"],
    [after(MINE), "changed"],
    [after({ ...GROUPS, ids: [360] }), "changed"],
    [ok({ view: { id: 50 } }), "not_said"],
  ];
  assert.deepEqual(
    await inTurn(cases, async ([then]) => {
      const { came } = await changed("view", before, then);
      return came;
    }),
    cases.map(([, came]) => came)
  );
});

const URI = "https://old.example.com/";
const OTHER = "https://connect.example.com/back";
const NEW = "https://new.example.com/";
const client = { id: 9, name_now: "Support" };

test("a renamed client keeps its addresses, its limit on scopes, its kind, its agent and that its tokens expire", async () => {
  const ran = await allowed(
    updateOAuthClient,
    { ...client, name: "Agents" },
    () =>
      ok({
        client: {
          assignee_id: 42,
          company: null,
          description: "Ours",
          enforce_token_expiration: true,
          id: 9,
          identifier: "agents",
          name: "Support",
          redirect_uri: [URI, OTHER],
          scope: "tickets:read",
          scopes: ["tickets:read"],
          kind: "public",
        },
      })
  );
  assert.equal(ran.failure, undefined, ran.said);
  assert.deepEqual(ran.changes[0]?.body, {
    client: {
      assignee_id: 42,
      description: "Ours",
      enforce_token_expiration: true,
      kind: "public",
      name: "Agents",
      redirect_uri: [URI, OTHER],
      scope: "tickets:read",
      scopes: ["tickets:read"],
    },
  });
});

const RESET = "Zendesk may reset its kind and which agent it acts as. As";

const long = (name: string) => `https://${name}.example.com/${"x".repeat(25)}`;

test("a client's line says in every length that its kind and agent may be reset", async () => {
  const [short = "", brief = "", over = ""] = await linesOf(
    describeUpdateOAuthClient,
    [
      { ...client, name: "Agents" },
      {
        ...client,
        redirect_uris: [long("b")],
        redirect_uris_now: [long("a")],
      },
      {
        ...client,
        redirect_uris: [long("b"), long("c")],
        redirect_uris_now: [long("a")],
      },
    ]
  );
  assert.ok(short.includes(RESET), short);
  assert.match(
    brief,
    /NO LONGER to "https:\/\/a[^"]+"\. May reset its kind and agent\. As default/u
  );
  assert.match(over, /^This will be refused/u);
});

test("a macro's line says in every length that what it does may be reset", async () => {
  const lines = await linesOf(
    describeApiWrite,
    ["Mine", "M".repeat(45)].map((title) => ({
      fields: { active: false, description: title, title },
      method: "PUT",
      now: { macro: "Support" },
      path: "/api/v2/macros/3",
    }))
  );
  const [full = "", brief = ""] = lines;
  assert.match(full, /may reset its actions and whatever else is not given/u);
  assert.match(brief, /its actions, and what is not given, may be reset/u);
});

test("the line of new addresses names those that go, and says how many stay", async () => {
  const now = { ...client, redirect_uris_now: [URI, OTHER] };
  const lines = await linesOf(describeUpdateOAuthClient, [
    { ...now, redirect_uris: [NEW, OTHER] },
    { ...now, redirect_uris: [URI, OTHER, NEW] },
    { ...now, redirect_uris: [OTHER] },
    { ...now, redirect_uris: [] },
    { ...now, redirect_uris: [OTHER, URI] },
  ]);
  for (const [at, told] of [
    `: send sign-ins to "${NEW}", NO LONGER to "${URI}", where they then fail, the other address stays. ${RESET}`,
    `: send sign-ins to "${NEW}", the other 2 stay. ${RESET}`,
    `: NO LONGER to "${URI}", where they then fail, the other address stays. ${RESET}`,
    `: NO LONGER to "${URI}", "${OTHER}", where they then fail. ${RESET}`,
    "This will be refused: redirect_uris holds just",
  ].entries()) {
    assert.ok((lines[at] ?? "").includes(told), lines[at]);
  }
});

test("a renamed API token stays on or off as it was", async () => {
  const ran = await allowed(
    updateApiToken,
    { description: "Else", description_now: "Support", id: 4 },
    (sent) =>
      sent.method === "GET"
        ? has(sent)
        : ok({ api_token: { active: true, description: "Else", id: 4 } })
  );
  assert.equal(ran.failure, undefined, ran.said);
  assert.deepEqual(ran.changes[0]?.body, {
    api_token: { active: true, description: "Else" },
  });
});

const ticketOn = {
  requester_now: "ada@example.com",
  subject_now: "Printer jam",
};
const ticket = { ...ticketOn, id: 7 };
const FIELD = { id: 88, title: "Support" };

/** A change of the field of a ticket on which the field is as `there` says. */
const setting = async (
  there: readonly { readonly id: number; readonly value: Json }[],
  field: { readonly value: string[] | null; readonly value_now?: string[] }
) => {
  const ran = await allowed(
    updateTicket,
    { ...ticket, custom_fields: [{ ...FIELD, ...field }] },
    (sent) => {
      if (sent.method !== "GET") {
        return ok({ ticket: rawTicket(7) });
      }
      return sent.path === "/api/v2/tickets/7.json"
        ? ok({ ticket: rawTicket(7, "acme", { custom_fields: there }) })
        : has(sent);
    }
  );
  return ran.failure ?? "changed";
};
const holds = (value: Json) => [{ id: 88, value }];

test("a field of several options is set only while it holds the ones the person read", async () => {
  const value = ["gold"];
  const both = holds(["blue", "red"]);
  assert.equal(
    await setting(both, { value, value_now: ["red", "blue"] }),
    "changed"
  );
  assert.equal(await setting(both, { value }), "reads_otherwise");
  assert.equal(await setting(both, { value: null }), "reads_otherwise");
  assert.equal(
    await setting(both, { value, value_now: ["blue"] }),
    "reads_otherwise"
  );
  assert.equal(await setting(holds(null), { value }), "changed");
  assert.equal(await setting(holds([]), { value }), "changed");
  // What is there cannot be read, or Zendesk does not say it.
  assert.equal(await setting(holds([4]), { value }), "not_found");
  assert.equal(await setting([], { value }), "not_found");
  assert.equal(await setting([], { value: null }), "not_found");
});

test("a name a custom field, a requester, a file or a macro's comment does not take is refused by that name", async () => {
  const { run, sent } = answering(world());
  const told = async (made: Effect.Effect<unknown, unknown, IIIWorker>) => {
    const result = await run(made);
    assert.ok(result._tag === "Failure");
    return JSON.stringify(result.failure);
  };
  const field = { ...FIELD, value: ["gold"], value_new: ["blue"] };
  const file = { file_name: "a.txt", name: "a.txt", upload: "up1" };
  assert.match(
    await told(
      call(untyped(updateTicket), { ...ticket, custom_fields: [field] })
    ),
    /it takes no field value_new, only id, title, value, value_now/u
  );
  assert.match(
    await told(
      call(untyped(createTicket), {
        body: "Hi",
        requester: { email: "bo@example.com", nme: "Bo" },
        subject: "Jam",
      })
    ),
    /it takes no field nme/u
  );
  assert.match(
    await told(
      call(untyped(createComment), {
        ...ticketOn,
        body: "Hi",
        public: true,
        ticket_id: 7,
        uploads: [file],
      })
    ),
    /it takes no field name, only/u
  );
  const comment = {
    files: [{ id: 100, name: "manual.pdf" }],
    formatted: false,
    public: true,
    text: "Hi",
    uploads: ["u1"],
  };
  const macro = {
    ...ticketOn,
    changes: [],
    id: 3,
    left_out: [],
    macro_name: "Support",
    ticket_id: 7,
  };
  assert.match(
    await told(
      call(untyped(applyMacro), {
        ...macro,
        comment: { ...comment, publc: false },
      })
    ),
    /it takes no field publc, only/u
  );
  assert.match(
    await told(
      call(untyped(applyMacro), {
        ...macro,
        comment: {
          ...comment,
          files: [{ id: 100, name: "manual.pdf", nme: "a.pdf" }],
        },
      })
    ),
    /it takes no field nme, only id, name/u
  );
  assert.equal(sent.length, 0);
});

test("the line says which options a new list adds and takes off", async () => {
  const now = { ...FIELD, value_now: ["blue", "red"] };
  const lines = await linesOf(
    describeUpdateTicket,
    [["red", "gold"], null, "gold", ["red", "blue"]].map((value) => ({
      ...ticket,
      custom_fields: [{ ...now, value }],
    }))
  );
  for (const [at, told] of [
    '"Support" (88) add "gold", take off "blue". They',
    '"Support" (88) take off "blue", "red". They',
    '"Support" (88) "gold" in place of "blue", "red". They',
    '"Support" (88) as it is. They',
  ].entries()) {
    assert.ok((lines[at] ?? "").includes(told), lines[at]);
  }
});

/** What the preview of a macro words, and applying just that: the ticket before it, and what it changes. */
const macroOf = async (
  before: Readonly<Record<string, Json>>,
  then: Readonly<Record<string, Json>>
) => {
  const named = new Map([
    ["/api/v2/brands/61.json", { brand: { name: "Acme" } }],
    [
      "/api/v2/custom_statuses/62.json",
      { custom_status: { agent_label: "Parts", status_category: "hold" } },
    ],
    ["/api/v2/ticket_forms/63.json", { ticket_form: { name: "Fault" } }],
  ]);
  const there: Has = (sent) => {
    if (sent.method === "PUT") {
      return ok({ ticket: rawTicket(7) });
    }
    if (sent.path === "/api/v2/tickets/7.json") {
      return ok({ ticket: rawTicket(7, "acme", before) });
    }
    if (sent.path === "/api/v2/macros/3.json") {
      return ok({ macro: { actions: [], id: 3, title: "Support" } });
    }
    if (sent.path === "/api/v2/macros/3/attachments.json") {
      return ok({ macro_attachments: [] });
    }
    if (sent.path === "/api/v2/tickets/7/macros/3/apply.json") {
      const left = rawTicket(7, "acme", { ...before, ...then });
      return ok({ result: { ticket: left } });
    }
    const name = named.get(sent.path);
    return name === undefined ? has(sent) : ok(name);
  };
  const { run } = answering(there);
  const on = { id: 3, ticket_id: 7 };
  const preview = success(await run(call(previewMacro, on)));
  const ran = await allowed(applyMacro, { ...preview, ...on }, there);
  return { applied: ran.failure ?? ran.changes.length, words: preview.changes };
};

test("applying a macro takes every wording of its preview, and is saved", async () => {
  const both = { custom_fields: holds(["blue", "red"]) };
  const none = { custom_fields: holds(null) };
  const copied = { email_cc_ids: [42] };
  const following = { follower_ids: [42] };
  const cases: readonly (readonly [
    Parameters<typeof macroOf>[0],
    Parameters<typeof macroOf>[1],
    readonly string[],
  ])[] = [
    [
      both,
      { custom_fields: holds(["red", "gold"]) },
      ['"Support" (88) add "gold", take off "blue"'],
    ],
    [
      both,
      { custom_fields: holds(["blue", "red", "gold"]) },
      ['"Support" (88) add "gold"'],
    ],
    [
      both,
      { custom_fields: holds(["red"]) },
      ['"Support" (88) take off "blue"'],
    ],
    [
      both,
      { custom_fields: holds(null) },
      ['"Support" (88) take off "blue", "red"'],
    ],
    [
      both,
      { custom_fields: holds("gold") },
      ['"Support" (88) "gold" in place of "blue", "red"'],
    ],
    [
      both,
      { custom_fields: holds(1.5e-7) },
      ['"Support" (88) 1.5e-7 in place of "blue", "red"'],
    ],
    [
      both,
      { custom_fields: holds(["red", "blue"]) },
      ['"Support" (88) as it is'],
    ],
    [
      none,
      { custom_fields: holds('a "b" and no longer c') },
      [String.raw`"Support" (88) "a \"b\" and no longer c"`],
    ],
    [
      none,
      { custom_fields: holds(["red", "gold"]) },
      ['"Support" (88) ["red","gold"]'],
    ],
    [
      none,
      { custom_fields: holds({ a: [true, null, -4] }) },
      ['"Support" (88) {"a":[true,null,-4]}'],
    ],
    [{ custom_fields: holds("gold") }, none, ['"Support" (88) nothing']],
    [
      { fields: holds("gold") },
      { fields: holds(false) },
      ['"Support" (88) false'],
    ],
    [
      copied,
      { email_cc_ids: [77] },
      ['copied in "agent77@example.com" and no longer "agent42@example.com"'],
    ],
    [
      copied,
      { email_cc_ids: [42, 77] },
      ['copied in "agent42@example.com", "agent77@example.com"'],
    ],
    [
      copied,
      { email_cc_ids: [] },
      ['copied in nobody and no longer "agent42@example.com"'],
    ],
    [
      following,
      { follower_ids: [] },
      ['followers nobody and no longer "agent42@example.com"'],
    ],
    [{}, { tags: ["vip"] }, ['add tags "vip"', 'take off tags "hardware"']],
    [{}, { tags: [] }, ['take off tags "hardware"']],
    [{}, { assignee_id: 42 }, ['assignee "agent42@example.com"']],
    [{ assignee_id: 42 }, { assignee_id: null }, ["assignee id nothing"]],
    [{ group_id: null }, { group_id: 360 }, ['group "Support" (360)']],
    [{}, { group_id: null }, ["group id nothing"]],
    [{}, { brand_id: 61 }, ['brand "Acme" (61)']],
    [{}, { custom_status_id: 62 }, ['custom status "Parts" (62)']],
    [{}, { ticket_form_id: 63 }, ['form "Fault" (63)']],
    [
      { ticket_form_id: 63 },
      { ticket_form_id: null },
      ["ticket form id nothing"],
    ],
    [{}, { due_at: "2026-12-30T10:00:00Z" }, ['due at "2026-12-30T10:00:00Z"']],
    [
      {},
      { priority: "low", status: "pending", subject: "Jam", type: "task" },
      ['priority "low"', 'status "pending"', 'subject "Jam"', 'type "task"'],
    ],
  ];
  assert.deepEqual(
    await inTurn(cases, async ([before, then]) => await macroOf(before, then)),
    cases.map(([_before, _then, words]) => ({ applied: 1, words }))
  );
});

test("applying a macro takes no other words outside of quotes", async () => {
  const lines = await linesOf(
    describeApplyMacro,
    [
      "nothing else",
      'copied in "a@example.com" and also "b@example.com"',
      '"Support" (88) stays',
      '"Support" (88) as it is. It mails nobody',
      'status "solved" as it is',
      'add tags "vip", take off tags "new"',
      'status "solved',
    ].map((change) => ({
      ...ticketOn,
      changes: [change],
      comment: null,
      id: 3,
      left_out: [],
      macro_name: "Support",
      ticket_id: 7,
    }))
  );
  for (const line of lines) {
    assert.match(line, /^This will be refused: changes are as/u);
  }
});
