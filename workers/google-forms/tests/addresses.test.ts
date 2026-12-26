// Whose domain can answer a form, and where Google fetches a picture from: each says in the line what is
// odd about it.
import assert from "node:assert/strict";

import { unmarkedAddresses } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { lineOf } from "./approvals.ts";

test("a form that is published says what is odd about a domain it is open to", async () => {
  const form = {
    accepting_responses: true,
    id: "f1",
    may_answer_now: { anyone: false, domains: ["example.com"], named: 0 },
    title_now: "Party",
  };
  assert.deepEqual(
    await unmarkedAddresses({
      calls: [
        { ...form, published: true },
        { ...form, accepting_responses: false, published: true },
      ],
      contract: contracts.setPublishSettings,
      hosts: ["may_answer_now.domains[]"],
      lineOf: async (input) => await lineOf(contracts.describePublish, input),
    }),
    []
  );
});

test("sharing one does too, with a person and with a domain", async () => {
  const form = { id: "f1", role: "editor" } as const;
  assert.deepEqual(
    await unmarkedAddresses({
      calls: [
        { ...form, email: "bo@example.com", type: "user" },
        { ...form, domain: "example.com", type: "domain" },
      ],
      contract: contracts.shareForm,
      hosts: ["domain"],
      lineOf: async (input) => await lineOf(contracts.describeShareForm, input),
    }),
    []
  );
});

test("so does a picture's address, a link's in feedback, and one that goes", async () => {
  const LINK = "https://example.com/more";
  const updating = {
    asks_now: "short_answer",
    item_id: "a1",
    item_kind_now: "question",
    item_title_now: "Food?",
  } as const;
  const grading = (
    generalFeedback:
      | { material: { link: { uri: string } }[]; text: string }
      | { text: string },
    links: readonly string[]
  ) => ({
    ...updating,
    gone: { links },
    updateItem: {
      item: {
        questionItem: {
          question: { grading: { generalFeedback, pointValue: 1 } },
        },
      },
      location: { index: 0 },
      updateMask: "questionItem.question.grading",
    },
  });
  const form = { id: "f1", published_now: false, title_now: "Party" };
  assert.deepEqual(
    await unmarkedAddresses({
      calls: [
        {
          ...form,
          requests: [
            {
              createItem: {
                item: {
                  imageItem: {
                    image: { sourceUri: "https://example.com/a.png" },
                  },
                },
                location: { index: 0 },
              },
            },
          ],
        },
        {
          ...form,
          requests: [
            grading({ material: [{ link: { uri: LINK } }], text: "Well" }, []),
          ],
        },
        { ...form, requests: [grading({ text: "Well" }, [LINK])] },
      ],
      contract: contracts.batchUpdateAny,
      lineOf: async (input) =>
        await lineOf(contracts.describeBatchUpdateAny, input),
    }),
    []
  );
});

test("a form shared with anyone names no address", async () => {
  assert.match(
    await lineOf(contracts.describeShareForm, {
      id: "f1",
      role: "responder",
      type: "anyone",
    }),
    / with anyone with the link \(anyone\) as responder/u
  );
});
