// What runs without asking: it reaches nobody, or hands back what it took away; and what cannot act
// yet, which refuses whatever a person says.
import assert from "node:assert/strict";

import { ServiceRefused } from "connect/service";
import { test } from "vitest";

import {
  batchUpdate,
  deleteDropdownDefinition,
  deleteNamedRange,
  insertBuildingBlock,
  NotOffered,
  runExtension,
} from "../src/contracts.ts";
import { EDITS } from "../src/edit-kinds.ts";
import { allHandlers } from "../src/functions.ts";
import { asked, untyped } from "./approvals.ts";
import { DOCUMENT } from "./fixture.ts";

const [first] = DOCUMENT.tabs;
const options = [
  { displayValue: "Open", optionId: "dropdownItem.a1" },
  { displayValue: "Done", optionId: "dropdownItem.b2" },
];
const there = {
  ...DOCUMENT,
  tabs: [
    {
      ...first,
      documentTab: {
        ...first?.documentTab,
        dropdownDefinitions: {
          "kix.dd1": {
            dropdownDefinitionId: "kix.dd1",
            dropdownDefinitionProperties: { options, title: "Status" },
          },
        },
      },
    },
  ],
};

test("a removed name comes back in the answer with where it was", async () => {
  const removed = await asked(
    deleteNamedRange,
    { document_id: "doc1", name: "greeting" },
    { there }
  );
  assert.deepEqual(removed.changes[0]?.body, {
    requests: [{ deleteNamedRange: { name: "greeting" } }],
    writeControl: { requiredRevisionId: "rev1" },
  });
  assert.ok(removed.result._tag === "Success");
  assert.deepEqual(removed.result.success.before, [
    {
      name: "greeting",
      named_range_id: "kix.range1",
      ranges: [
        { end_index: 6, segment_id: null, start_index: 1, tab_id: "t.0" },
      ],
    },
  ]);
  const elsewhere = await asked(
    deleteNamedRange,
    { document_id: "doc1", name: "greeting", tab_ids: ["t.notes"] },
    { there }
  );
  assert.ok(elsewhere.result._tag === "Success");
  assert.deepEqual(elsewhere.result.success.before, []);
});

test("a removed dropdown list comes back in the answer; one that is not there is not removed", async () => {
  const removed = await asked(
    deleteDropdownDefinition,
    { definition_id: "kix.dd1", document_id: "doc1" },
    { there }
  );
  assert.deepEqual(removed.changes[0]?.body, {
    requests: [
      { deleteDropdownDefinition: { dropdownDefinitionId: "kix.dd1" } },
    ],
    writeControl: { requiredRevisionId: "rev1" },
  });
  assert.ok(removed.result._tag === "Success");
  assert.deepEqual(removed.result.success.before, {
    definition_id: "kix.dd1",
    options: [
      { display_value: "Open", option_id: "dropdownItem.a1" },
      { display_value: "Done", option_id: "dropdownItem.b2" },
    ],
    title: "Status",
  });
  const missing = await asked(
    deleteDropdownDefinition,
    { definition_id: "kix.dd1", document_id: "doc1", tab_id: "t.notes" },
    { there }
  );
  assert.ok(missing.failure instanceof ServiceRefused);
  assert.equal(missing.changes.length, 0);
});

test("a batch takes only the kinds of edit that run, one to a request", async () => {
  const requests = EDITS.map((kind) => ({ [kind]: {} }));
  const taken = await asked(batchUpdate, { document_id: "doc1", requests });
  assert.equal(taken.changes.length, 1);
  for (const [request, why] of [
    [{ insertPerson: {} }, /use google-docs::person-chips::insert/u],
    [{ insertComment: {} }, /use google-docs::comments::create/u],
    [{ addCommentReply: {} }, /use google-docs::comments::reply/u],
    [{ updateCommentPost: {} }, /use google-docs::comments::update/u],
    [{ deleteComment: {} }, /use google-docs::comments::delete/u],
    [{ deleteCommentReply: {} }, /use google-docs::comments::delete-reply/u],
    [{ acceptSuggestion: {} }, /use google-docs::suggestions::accept/u],
    [{ rejectSuggestion: {} }, /use google-docs::suggestions::reject/u],
    [{ deleteSuggestion: {} }, /use google-docs::suggestions::delete/u],
    [{ deleteNamedRange: {} }, /use google-docs::named-ranges::delete/u],
    [
      { deleteDropdownDefinition: {} },
      /use google-docs::dropdowns::delete-definition/u,
    ],
    [{ shareWithEveryone: {} }, /it takes no request shareWithEveryone/u],
    [{ insertComment: {}, insertText: {} }, /comments::create/u],
    [{ deleteTab: {}, insertText: {} }, /one key/u],
    [{}, /one key/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { failure, sent } = await asked(untyped(batchUpdate), {
      document_id: "doc1",
      requests: [{ insertText: {} }, request],
    });
    assert.match(String(failure), why);
    assert.equal(sent.length, 0);
  }
});

test("what cannot act yet refuses though the person allowed it, and sends nothing", async () => {
  const script = await asked(runExtension, {
    document_id: "doc1",
    document_title: "Garden plans",
    function: "go",
    script_id: "s",
  });
  const block = await asked(insertBuildingBlock, {
    document_id: "doc1",
    document_title: "Garden plans",
    kind: "email draft",
  });
  for (const { failure, sent } of [script, block]) {
    assert.ok(failure instanceof NotOffered);
    assert.equal(sent.length, 0);
  }
});

test("each function says whom it acts for; the four that only call Drive say it once Drive's do", () => {
  const unmarked = allHandlers.flatMap(({ spec }) =>
    spec.readOnly === true || spec.onBehalf !== undefined ? [] : [spec.id]
  );
  assert.deepEqual(unmarked.toSorted(), [
    "google-docs::approvals::request",
    "google-docs::documents::move",
    "google-docs::documents::publish",
    "google-docs::documents::share",
  ]);
});
