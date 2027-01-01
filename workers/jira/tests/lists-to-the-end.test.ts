// Lists that Jira answers in parts: each says whether that was all, also where Jira does not.
import assert from "node:assert/strict";

import type { Answer } from "atlassian/stand-in";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  listCreateFields,
  listIssueTypes,
  searchUsers,
} from "../src/contracts.ts";
import { ok, worker } from "./worker.ts";

/** What a call answers where Jira answers each page with `answers`, and where each page began. */
const asked = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  answers: (start: number) => Answer["body"]
) => {
  const starts: number[] = [];
  const page = (start: number) => {
    starts.push(start);
    return { body: answers(start), status: 200 };
  };
  const { run } = worker({
    instead: ({ query }) =>
      query?.startAt === undefined ? undefined : page(Number(query.startAt)),
  });
  return { answer: ok(await run(call(contract, input))), starts };
};

const people = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    accountId: `u-${from + index}`,
    displayName: "Ada Example",
  }));

/** One page of the thirty people there are: how many, where the next begins, where it began. */
const found = async (input: { limit?: number; start_at?: number }) => {
  const { answer, starts } = await asked(
    searchUsers,
    { ...input, query: "ada" },
    (start) => people(start, Math.min(input.limit ?? 25, 30 - start))
  );
  return [answer.users.length, answer.next_start_at, starts];
};

test("a full page of people says where the next begins, and a page that is not full ends", async () => {
  assert.deepEqual(await found({}), [25, 25, [0]]);
  assert.deepEqual(await found({ start_at: 25 }), [5, null, [25]]);
  assert.deepEqual(await found({ limit: 10, start_at: 10 }), [10, 20, [10]]);
});

test("people end at the thousandth, which is as far as Jira searches", async () => {
  const { answer } = await asked(
    searchUsers,
    { limit: 100, query: "a", start_at: 900 },
    (start) => people(start, 100)
  );
  assert.equal(answer.next_start_at, null);
});

const types = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: String(from + index),
    name: `Type ${from + index}`,
  }));

/** One page of the 250 issue types there are. */
const each = (start: number, size: number) =>
  types(start, Math.max(0, Math.min(size, 250 - start)));

const read = async (answers: (start: number) => Answer["body"]) => {
  const { answer, starts } = await asked(
    listIssueTypes,
    { project: "PROJ" },
    answers
  );
  return [answer.issue_types.length, answer.more, starts];
};

test("issue types are read to the end, with and without a total", async () => {
  assert.deepEqual(
    await read((start) => ({ issueTypes: each(start, 200), total: 250 })),
    [250, false, [0, 200]]
  );
  // Jira leaves the total out, and gives fewer at once than it was asked for.
  assert.deepEqual(
    await read((start) => ({ issueTypes: each(start, 100), maxResults: 100 })),
    [250, false, [0, 100, 200]]
  );
  // There is no end to it: what is read is cut, and says so.
  const endless = await read((start) => ({
    issueTypes: types(start, 200),
    total: 1_000_000,
  }));
  assert.deepEqual(endless.slice(0, 2), [2000, true]);
});

test("a field says how many of its values have no id to set them by", async () => {
  const { answer } = await asked(
    listCreateFields,
    { issue_type: "10001", project: "PROJ" },
    () => ({
      fields: [
        {
          allowedValues: [
            { id: "1", name: "High" },
            { name: "Legacy" },
            { value: "Old" },
          ],
          fieldId: "priority",
          name: "Priority",
          required: false,
        },
      ],
      total: 1,
    })
  );
  const [field] = answer.fields;
  assert.deepEqual(field?.allowed_values, [{ id: "1", name: "High" }]);
  assert.equal(field?.values_without_id, 2);
  assert.equal(answer.more, false);
});
