// The writes zendesk::api::write takes, one by one: what the person reads shows every field and what
// each id stands for, the call goes where Zendesk documents it, and nothing goes out when an id
// stands for something else.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import { unmarkedAddresses } from "person-approval/testing";
import { test } from "vitest";

import { plain, TABLE } from "../src/api-table.ts";
import type { Entry } from "../src/api-table.ts";
import {
  apiWrite,
  createTicket,
  describeApiWrite,
  describeCreateTicket,
} from "../src/contracts.ts";
import { callOf } from "./calls.ts";
import { allowed, lineOf, linesOf } from "./gate.ts";
import { ok, rawTicket } from "./harness.ts";
import { comment, world } from "./there.ts";

type Call = typeof apiWrite.input.Type;

const changing = async (entry: Entry, call: Call, otherwise = {}) => {
  const there = world(otherwise);
  return await allowed(apiWrite, call, (sent) =>
    sent.method === "GET" ? there(sent) : ok({ done: entry.path })
  );
};

for (const entry of TABLE) {
  const name = `${entry.method} ${entry.path}`;
  const call = callOf(entry);

  test(`${name}: the person reads every field, what each id stands for, and what follows`, async () => {
    const line = await lineOf(describeApiWrite, call);
    assert.doesNotMatch(line, /refused/u, line);
    assert.ok(
      [entry.effect, entry.brief?.(call.fields ?? {}) ?? entry.effect].some(
        (said) => line.includes(said)
      ),
      line
    );
    for (const [field, value] of Object.entries(call.fields ?? {})) {
      // A merge says a comment's flag as who sees it.
      const flag = value === true ? "PUBLIC" : "private";
      const shown = field.endsWith("_is_public")
        ? [flag]
        : (Array.isArray(value) ? value : [value]).map(plain);
      for (const one of shown) {
        assert.ok(line.includes(one), `${field} is not in: ${line}`);
      }
    }
    for (const [thing, called] of Object.entries(call.now ?? {})) {
      for (const one of called === "nobody" ? [] : called.split(", ")) {
        assert.ok(line.includes(`"${one}"`), `${thing} is not in: ${line}`);
      }
    }
  });

  test(`${name}: goes out once approved, after its ids were read`, async () => {
    const ran = await changing(entry, call);
    assert.equal(ran.failure, undefined, ran.said);
    assert.deepEqual(ran.changes.map(wentTo), [`${entry.method} ${call.path}`]);
    assert.ok(ran.paths.length > entry.named.length);
    assert.ok(ran.stays);
  });

  test(`${name}: refuses a field it does not take, and one it needs left out`, async () => {
    const other = await lineOf(describeApiWrite, {
      ...call,
      fields: { ...call.fields, password: "x" },
    });
    assert.match(other, /^This will be refused: it takes no field password/u);
    const without = await linesOf(
      describeApiWrite,
      entry.required.map((field) => {
        const { [field]: _left, ...rest } = call.fields ?? {};
        return { ...call, fields: rest };
      })
    );
    for (const line of without) {
      assert.match(line, /^This will be refused: it needs the field/u);
    }
  });

  if (entry.named.length > 0) {
    test(`${name}: changes nothing when an id stands for something else`, async () => {
      const ran = await changing(entry, call, {
        name: "Sales",
        subject: "Another jam",
      });
      assert.deepEqual([ran.failure, ran.changes], ["reads_otherwise", []]);
    });
  }
}

const entryAt = (method: Entry["method"], path: string) => {
  const entry = TABLE.find((one) => one.method === method && one.path === path);
  assert.ok(entry !== undefined);
  return entry;
};

const MERGE = entryAt("POST", "/tickets/{ticket_id}/merge");

test("each comment of a merge is said with whether it is public, whatever order the fields come in", async () => {
  const call = callOf(MERGE);
  const line = await lineOf(describeApiWrite, {
    ...call,
    fields: {
      source_comment: "Customer is a pain",
      target_comment_is_public: false,
      target_comment: "Same jam",
      source_comment_is_public: true,
      merged_ticket_id: 8,
    },
  });
  assert.match(
    line,
    /closes 8 \(PUBLIC(?: comment)? "Customer is a pain"\), CCs its people on 7 \(private(?: comment)? "Same jam"\)\. No undo/u
  );
});

test("a merge changes nothing when somebody else would be let in", async () => {
  // Without words of its own: with somebody copied in on both, they leave no room.
  const call = {
    ...callOf(MERGE),
    fields: {
      merged_ticket_id: 8,
      source_comment_is_public: false,
      target_comment_is_public: false,
    },
  };
  const others = [
    { "merged requester": "bo@example.com" },
    { "merged copied in": "nobody" },
    { "merged copied in": "agent42@example.com" },
    { requester: "bo@example.com" },
    { "copied in": "agent77@example.com" },
  ];
  const all = await Promise.all(
    others.map(
      async (one) =>
        await changing(MERGE, { ...call, now: { ...call.now, ...one } })
    )
  );
  for (const ran of all) {
    assert.deepEqual([ran.failure, ran.changes], ["reads_otherwise", []]);
  }
});

const PUBLIC_MERGE = {
  ...callOf(MERGE),
  fields: {
    merged_ticket_id: 8,
    source_comment_is_public: false,
    target_comment: "Same jam",
    target_comment_is_public: true,
  },
  now: {
    ...callOf(MERGE).now,
    "merged files": "a.png, a.pdf (internal)",
  },
};
const COMMENTS = "/api/v2/tickets/8/comments.json";

test("the CCs of the ticket that stays are named, and one who is not stops the merge", async () => {
  const there = world();
  const ran = await allowed(apiWrite, PUBLIC_MERGE, (sent) =>
    sent.path === "/api/v2/tickets/7.json"
      ? ok({ ticket: rawTicket(7, "acme", { email_cc_ids: [77] }) })
      : there(sent)
  );
  assert.deepEqual([ran.failure, ran.changes], ["reads_otherwise", []]);
  const line = await lineOf(describeApiWrite, {
    ...PUBLIC_MERGE,
    now: {
      ...PUBLIC_MERGE.now,
      "copied in": "cy@example.com",
      "merged files": "none",
    },
  });
  assert.match(line, /\(7\) of "ada@example\.com" with "cy@example\.com": /u);
});

test("a merge whose comment is public names every file of the merged ticket, or is refused", async () => {
  const { "merged files": _files, ...without } = PUBLIC_MERGE.now;
  assert.match(
    await lineOf(describeApiWrite, { ...PUBLIC_MERGE, now: without }),
    /^This will be refused: give now\["merged files"\]/u
  );
  const there = world();
  /** The merge as approved, with these pages of comments on the merged ticket. */
  const merged = async (...pages: readonly ReturnType<typeof comment>[][]) =>
    await allowed(apiWrite, PUBLIC_MERGE, (sent) => {
      if (sent.path !== COMMENTS) {
        return sent.method === "GET" ? there(sent) : ok({ done: true });
      }
      const at = Number(sent.query?.["page[after]"] ?? 0);
      return ok({
        comments: pages[at],
        meta: { after_cursor: `${at + 1}`, has_more: at + 1 < pages.length },
      });
    });
  const known = [
    comment(1, true, [{ file_name: "a.png", id: 31 }]),
    comment(2, false, [{ file_name: "a.pdf", id: 32 }]),
  ];
  const right = await merged(known.slice(0, 1), known.slice(1));
  assert.equal(right.failure, undefined, right.said);
  // Both tickets with their people, two pages of files, and the merge itself.
  assert.equal(right.paths.length, 7, right.paths.join("\n"));
  assert.ok(right.stays);
  const more = await merged(known, [
    comment(3, true, [{ file_name: "contract.pdf", id: 33 }]),
  ]);
  assert.deepEqual([more.failure, more.changes], ["reads_otherwise", []]);
  const unnamed = await merged(known, [
    comment(3, true, [{ file_name: null, id: 33 }]),
  ]);
  assert.deepEqual([unnamed.failure, unnamed.changes], ["not_found", []]);
});

test("a list of files Zendesk does not say is whole refuses the merge", async () => {
  const there = world();
  const known = comment(1, true, []);
  const { attachments: _none, ...unsaid } = known;
  const answers = [
    { comments: [known] },
    { comments: [known], meta: {} },
    { comments: [known], meta: { has_more: true } },
    { comments: [known], meta: { after_cursor: null, has_more: true } },
    { comments: [unsaid], meta: { has_more: false } },
  ];
  const call = {
    ...PUBLIC_MERGE,
    now: { ...PUBLIC_MERGE.now, "merged files": "none" },
  };
  const ran = await Promise.all(
    answers.map(
      async (answer) =>
        await allowed(apiWrite, call, (sent) =>
          sent.path === COMMENTS ? ok(answer) : there(sent)
        )
    )
  );
  assert.deepEqual(
    ran.map(({ changes, failure }) => [failure, changes.length]),
    answers.map(() => ["not_found", 0])
  );
});

test("a public comment of a merge has words of the call's own, or is refused", async () => {
  const lines = await linesOf(
    describeApiWrite,
    [
      { source_comment_is_public: false, target_comment_is_public: true },
      { source_comment_is_public: true, target_comment_is_public: false },
    ].map((flags) => ({
      ...PUBLIC_MERGE,
      fields: { merged_ticket_id: 8, ...flags },
    }))
  );
  assert.match(
    lines[0] ?? "",
    /^This will be refused: it needs the field target_comment when/u
  );
  assert.match(
    lines[1] ?? "",
    /^This will be refused: it needs the field source_comment when/u
  );
});

test("a public comment of a merge that shows nothing is none", async () => {
  const lines = await linesOf(
    describeApiWrite,
    [" ", "\n\t ", "\u00A0", "\u200B\u3164"].map((target_comment) => ({
      ...PUBLIC_MERGE,
      fields: { ...PUBLIC_MERGE.fields, target_comment },
    }))
  );
  for (const line of lines) {
    assert.match(
      line,
      /^This will be refused: it needs the field target_comment when/u
    );
  }
});

test("a group's new name and a recovered ticket have a shorter line, which still says what follows", async () => {
  const group = entryAt("PUT", "/groups/{group_id}");
  const recovered = entryAt(
    "PUT",
    "/suspended_tickets/{suspended_ticket_id}/recover"
  );
  const [renamed, back] = await linesOf(describeApiWrite, [
    {
      ...callOf(group),
      account: "work",
      fields: {
        description:
          "Everyone who answers printers and scanners in Oslo, Norway",
        name: "Printers and scanners in Oslo, Norway",
      },
      now: { group: "Printers and scanners in Oslo and in Bergen" },
    },
    {
      ...callOf(recovered),
      account: "work",
      now: {
        sender: "ada.lovelace@example.com",
        "suspended ticket": "The printer on the third floor jams again",
      },
    },
  ]);
  assert.match(
    renamed ?? "",
    /^Zendesk: .*All agents see it; Explore reports by an old name go empty\. As /u
  );
  assert.match(
    back ?? "",
    /^Zendesk: .* or part of one, this account its requester, NOT the sender; agents may be mailed\. As /u
  );
});

test("only closing or reopening a side conversation is said to mail nobody in it", async () => {
  const side = entryAt(
    "PUT",
    "/tickets/{ticket_id}/side_conversations/{side_conversation_id}"
  );
  const subject = "Again";
  const lines = await linesOf(
    describeApiWrite,
    [{ state: "closed", subject }, { state: "open", subject }, { subject }].map(
      (fields) => ({
        ...callOf(side),
        fields,
      })
    )
  );
  assert.deepEqual(
    lines.map((line) => /Agents see it.*(?=\. As )/u.exec(line)?.[0]),
    [
      "Agents see it; closing mails nobody in it; triggers may mail others",
      "Agents see it; reopening mails nobody in it; triggers may mail others",
      "Agents see it; triggers may mail others",
    ]
  );
});

test("a file called none is not taken for no file", async () => {
  const there = world();
  const merged = async (files: string) =>
    await allowed(
      apiWrite,
      { ...PUBLIC_MERGE, now: { ...PUBLIC_MERGE.now, "merged files": files } },
      (sent) => {
        if (sent.path === COMMENTS) {
          return ok({
            comments: [comment(1, true, [{ file_name: "none", id: 31 }])],
            meta: { has_more: false },
          });
        }
        return sent.method === "GET" ? there(sent) : ok({ done: true });
      }
    );
  const [hidden, said] = await Promise.all([
    merged("none"),
    merged("none (a file)"),
  ]);
  assert.deepEqual([hidden.failure, hidden.changes], ["reads_otherwise", []]);
  assert.equal(said.failure, undefined, said.said);
});

test("a merge of ordinary length has a line that fits", async () => {
  const line = await lineOf(describeApiWrite, {
    ...PUBLIC_MERGE,
    now: {
      "copied in": "bo.brown@example.com",
      "merged copied in": "cy.clark@example.com",
      "merged files": "none",
      "merged requester": "di.davis@example.com",
      "merged ticket": "The printer on the third floor jams again",
      requester: "ada.adams@example.com",
      ticket: "Printer jam on the third floor since Monday",
    },
  });
  assert.doesNotMatch(line, /refused/u, line);
  assert.ok(line.length <= 256, line);
});

test("fields are told in the table's order, whatever the caller's", async () => {
  const entry = entryAt("PUT", "/organizations/{organization_id}");
  const [one, other] = await linesOf(describeApiWrite, [
    { ...callOf(entry), fields: { details: "Paris", notes: "New" } },
    { ...callOf(entry), fields: { notes: "New", details: "Paris" } },
  ]);
  assert.equal(one, other);
});

test("a deleted ticket is found past the first page, the newest deletion first", async () => {
  const entry = entryAt("PUT", "/deleted_tickets/{ticket_id}/restore");
  const ran = await allowed(apiWrite, callOf(entry), (sent) => {
    if (sent.method === "PUT") {
      return ok(null);
    }
    return sent.query?.page === "2"
      ? ok({
          deleted_tickets: [{ id: 7, subject: "Printer jam" }],
          next_page: null,
        })
      : ok({
          deleted_tickets: [{ id: 6, subject: "Else" }],
          next_page: "https://acme.zendesk.com/api/v2/deleted_tickets?page=2",
        });
  });
  assert.equal(ran.failure, undefined, ran.said);
  assert.equal(
    ran.paths[0],
    "GET /api/v2/deleted_tickets?page=1&sort_by=deleted_at&sort_order=desc"
  );
});

test("a path of the list with .json is told to leave it out", async () => {
  const line = await lineOf(describeApiWrite, {
    method: "DELETE",
    path: "/api/v2/tickets/7.json",
  });
  assert.equal(line, "This will be refused: write the path without .json");
});

test("a side conversation's people go as Zendesk takes them, and a changed organization comes back as it was", async () => {
  const side = entryAt("POST", "/tickets/{ticket_id}/side_conversations");
  const started = await changing(side, callOf(side));
  assert.deepEqual(started.changes[0]?.body, {
    message: {
      body: "x-body",
      subject: "x-subject",
      to: [{ email: "di@example.com" }, { email: "cy@example.com" }],
    },
  });
  const organization = entryAt("PUT", "/organizations/{organization_id}");
  const changed = await changing(organization, {
    ...callOf(organization),
    fields: { notes: "New" },
  });
  assert.deepEqual(changed.changes[0]?.body, {
    organization: { notes: "New" },
  });
  assert.deepEqual(changed.answer, {
    before: { organization: { id: 12, name: "Support", notes: "Old" } },
    body: { done: "/organizations/{organization_id}" },
  });
});

test("a ticket's people are said with what is odd about their address, and a name as it is", async () => {
  const entry = TABLE.find(({ named }) =>
    named.some(({ people }) => people?.others === "copied in")
  );
  assert.ok(entry);
  const said = async (requester: string, others: string) =>
    await lineOf(describeApiWrite, {
      ...callOf(entry),
      now: {
        ...callOf(entry).now,
        "copied in": others,
        "merged copied in": "nobody",
        requester,
      },
    });
  assert.match(
    await said("ada@ex\u0430mple.com", "nobody"),
    / of "ada@ex\u0430mple\.com" \(CYRILLIC \u0430\)/u
  );
  assert.match(
    await said("Bo M\u00FCller", "nobody"),
    / of "Bo M\u00FCller"(?! \()/u
  );
  assert.match(
    await said("Bo", "c@ex\u0430mple.com"),
    / with "c@ex\u0430mple\.com" \(CYRILLIC \u0430\)/u
  );
});

const SIDE = "/tickets/{ticket_id}/side_conversations";
test("whom a side conversation mails is said with what is odd about their address", async () => {
  const reply = TABLE.filter(
    ({ fields, path }) => path.startsWith(SIDE) && "to" in fields
  );
  assert.ok(reply.length > 1);
  const lines = await Promise.all(
    reply.map(async (entry) => {
      const call = callOf(entry);
      return await lineOf(describeApiWrite, {
        ...call,
        fields: { ...call.fields, to: ["di@ex\u0430mple.com"] },
      });
    })
  );
  for (const line of lines) {
    assert.match(line, / "di@ex\u0430mple\.com" \(CYRILLIC \u0430\)/u);
  }
});

test("a letter such as \u00FC refuses no side conversation a plain one would not", async () => {
  const { fields, now, ...call } = callOf(entryAt("POST", SIDE));
  // A short subject is longer as shown once it is cut, with how long it is.
  const isRefused = async (host: string) => {
    const lines = await linesOf(
      describeApiWrite,
      Array.from({ length: 150 }, (_, length) => ({
        ...call,
        fields: { ...fields, subject: "x-subject", to: [`di@${host}`] },
        now: { ...now, requester: `${"a".repeat(length + 1)}@example.com` },
      }))
    );
    return lines.map((line) => line.includes("be refused"));
  };
  const known = await isRefused("example.com");
  assert.ok(known.includes(true) && known.includes(false));
  assert.deepEqual(await isRefused("ex\u00E4mple.com"), known);
  // check-public: allow-next-line example.com with an umlaut, nobody's host
  assert.deepEqual(await isRefused("xn--exmple-cua.com"), known);
});

test("who sent a suspended ticket is said with what is odd about their address", async () => {
  const entries = TABLE.filter(({ says }) => says.includes("{now:sender}"));
  assert.equal(entries.length, 2);
  for (const entry of entries) {
    const call = callOf(entry);
    const now = { ...call.now, sender: "di@ex\u0430mple.com" };
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const line = await lineOf(describeApiWrite, { ...call, now });
    assert.match(line, / from "di@ex\u0430mple\.com" \(CYRILLIC \u0430\)/u);
  }
});

test("whom a new ticket is for is said with what is odd about their address", async () => {
  assert.deepEqual(
    await unmarkedAddresses({
      calls: [
        {
          body: "Hello",
          requester: { email: "bo@example.com", name: "Bo" },
          subject: "The roof",
        },
      ],
      contract: createTicket,
      lineOf: async (input) => await lineOf(describeCreateTicket, input),
    }),
    []
  );
});
