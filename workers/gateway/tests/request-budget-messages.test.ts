import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import type { BudgetRequest } from "../src/request-budget.ts";
import { allowance, create, fixture } from "./request-budget-fixture.ts";

const messages = "/v1/messages";
const responses = "/v1/responses";
const body = JSON.stringify({
  model: "version",
  stream: true,
  max_tokens: 32,
  messages: [{ role: "user", content: "offline test" }],
  context_management: {
    edits: [{ type: "clear_thinking_20251015", keep: "all" }],
  },
});
const post = (target: string): BudgetRequest => ({
  method: "POST",
  target,
  transport: "http",
  body: Buffer.from(body),
});
const success = { kind: "forwarded", value: { kind: "completed" } };
const expectedDebits = (sent: ReturnType<typeof fixture>["sent"]) =>
  sent.map(({ ticket }, index) => ({
    id: ticket.id,
    kind: "messages",
    retry: index === 1,
  }));

test.for([messages, "/v1/messages?beta=true"])(
  "%s charges each send including the retry and keeps the cap after reopening SQLite",
  async (target, { onTestFinished }) => {
    const dir = mkdtempSync(path.join(tmpdir(), "gateway-budget-"));
    onTestFinished(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const file = path.join(dir, "budget.sqlite");
    const initial = allowance(3, file, messages);
    const input = post(target);
    const expected = {
      kind: "messages",
      model: "version",
      billing: "quota",
      target,
      body,
    };
    const before = fixture(initial.store, undefined, messages);
    try {
      before.control.reply = ({ ticket }) => {
        assert.equal(initial.debits().at(-1)?.id, ticket.id);
        input.body.fill(0);
        return ticket.attempt === 1
          ? { kind: "rejected", retryAfterSeconds: 5 }
          : { kind: "completed" };
      };
      assert.deepEqual(await before.run(input), success);
      assert.deepEqual(
        before.sent.map(({ ticket, request }) => [ticket.account, request]),
        [
          ["a", expected],
          ["b", expected],
        ]
      );
      assert.deepEqual(initial.debits(), expectedDebits(before.sent));
    } finally {
      initial.close();
    }

    const reopened = allowance(undefined, file);
    onTestFinished(reopened.close);
    assert.deepEqual(reopened.debits(), expectedDebits(before.sent));
    const after = fixture(reopened.store, undefined, messages);
    after.control.reply = ({ ticket }) => {
      assert.equal(reopened.debits().at(-1)?.id, ticket.id);
      return { kind: "completed" };
    };
    assert.deepEqual(await after.run(post(target)), success);
    assert.deepEqual(await after.run(post(target)), { kind: "exhausted" });
    assert.deepEqual(
      after.sent.map(({ request }) => request),
      [expected]
    );
    const debits = reopened.debits();
    assert.deepEqual(debits, expectedDebits([...before.sent, ...after.sent]));
    assert.equal(new Set(debits.map(({ id }) => id)).size, 3);
  }
);

test.for([
  [messages, responses],
  [responses, messages],
] as const)(
  "budget for %s and slots for %s permit neither endpoint",
  async ([route, slots], { onTestFinished }) => {
    const a = allowance(1, ":memory:", route);
    onTestFinished(a.close);
    const f = fixture(a.store, undefined, slots);
    assert.deepEqual(await f.run(post(messages)), { kind: "denied" });
    assert.deepEqual(await f.run(create()), { kind: "denied" });
    assert.deepEqual(a.debits(), []);
    assert.deepEqual(f.sent, []);
  }
);
