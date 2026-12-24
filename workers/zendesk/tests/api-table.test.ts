// The writes zendesk::api::write takes, one by one: what the person reads shows every field and what
// each id stands for, the call goes where Zendesk documents it, and nothing goes out when an id
// stands for something else.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Schema } from "effect";
import { test } from "vitest";

import { plain, TABLE } from "../src/api-table.ts";
import type { Entry } from "../src/api-table.ts";
import { asksOf } from "../src/api-writes.ts";
import { apiWrite, describeApiWrite } from "../src/contracts.ts";
import { allowed, lineOf, linesOf } from "./gate.ts";
import { ok, rawTicket } from "./harness.ts";
import { comment, SIDE, world } from "./there.ts";

type Call = typeof apiWrite.input.Type;

/** An id Zendesk has a record of in there.ts, by placeholder or field, and what it is called. */
const IDS = new Map([
  ["group_id", "360"],
  ["macro_id", "3"],
  ["merged_ticket_id", "8"],
  ["organization_id", "12"],
  ["side_conversation_id", SIDE],
  ["suspended_ticket_id", "5"],
  ["ticket_id", "7"],
  ["view_id", "50"],
]);
const CALLED = new Map([
  ["copied in", "nobody"],
  ["merged copied in", "agent77@example.com"],
  ["merged requester", "agent905@example.com"],
  ["merged ticket", "Again"],
  ["requester", "ada@example.com"],
  ["sender", "ada@example.com"],
  ["suspended ticket", "Printer jam"],
  ["ticket", "Printer jam"],
]);

const VALUES = new Map<string, typeof Schema.Json.Type>([
  ["a list of email addresses", ["di@example.com", "cy@example.com"]],
  ["an id", 8],
  ["open or closed", "closed"],
  ["true or false", false],
]);

/** The fullest call of an entry; each text holds its field's name, so it is found in the line. */
const callOf = (entry: Entry): Call => ({
  fields: Object.fromEntries(
    Object.entries(entry.fields).map(([name, kind]) => [
      name,
      VALUES.get(kind.takes) ?? `x-${name}`,
    ])
  ),
  method: entry.method,
  now: Object.fromEntries(
    asksOf(entry).map(({ thing }) => [thing, CALLED.get(thing) ?? "Support"])
  ),
  path: `/api/v2${entry.path.replaceAll(/\{(?<name>\w+)\}/gu, (_, name: string) => IDS.get(name) ?? "")}`,
});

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
    assert.ok(line.includes(entry.effect), line);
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
    /comments merged PUBLIC "Customer is a pain"; other private "Same jam"/u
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
    target_comment_is_public: true,
  },
  now: {
    ...callOf(MERGE).now,
    "merged files": "jam.png, prices.pdf (internal)",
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
    comment(1, true, [{ file_name: "jam.png", id: 31 }]),
    comment(2, false, [{ file_name: "prices.pdf", id: 32 }]),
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
