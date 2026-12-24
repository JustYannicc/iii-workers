// The writes zendesk::api::write takes, one by one: what the person reads shows every field and what
// each id stands for, the call goes where Zendesk documents it, and nothing goes out when an id
// stands for something else.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Schema } from "effect";
import { test } from "vitest";

import { plain, TABLE } from "../src/api-table.ts";
import type { Entry } from "../src/api-table.ts";
import { apiWrite, describeApiWrite } from "../src/contracts.ts";
import { allowed, lineOf, linesOf } from "./gate.ts";
import { ok } from "./harness.ts";
import { SIDE, world } from "./there.ts";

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
  ["merged ticket", "Again"],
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
    entry.named.map(({ thing }) => [thing, CALLED.get(thing) ?? "Support"])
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
      const shown = (Array.isArray(value) ? value : [value]).map(plain);
      for (const one of shown) {
        assert.ok(line.includes(one), `${field} is not in: ${line}`);
      }
    }
    for (const [thing, called] of Object.entries(call.now ?? {})) {
      assert.ok(line.includes(`"${called}" (`), `${thing} is not in: ${line}`);
    }
  });

  test(`${name}: goes out once approved, after its ids were read`, async () => {
    const ran = await changing(entry, call);
    assert.equal(ran.failure, undefined, ran.said);
    assert.deepEqual(ran.changes.map(wentTo), [`${entry.method} ${call.path}`]);
    assert.ok(ran.paths.length > entry.named.length);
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
