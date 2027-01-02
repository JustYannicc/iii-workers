// What runs without asking: it reaches nobody, or hands back what it took away; and what cannot act
// yet, which refuses whatever a person says.
import assert from "node:assert/strict";

import { ServiceRefused } from "connect/service";
import { Schema } from "effect";
import {
  createPermission,
  startApproval,
  updateAnyRevision,
} from "google-drive/contracts";
import { untyped } from "google-suite/testing";
import { test } from "vitest";

import {
  batchUpdate,
  deleteDropdownDefinition,
  deleteNamedRange,
  insertBuildingBlock,
  NotOffered,
  publishDocument,
  requestApproval,
  runExtension,
  updateDropdownDefinition,
  updateTextStyle,
  shareDocument,
} from "../src/contracts.ts";
import { EDITS } from "../src/edit-kinds.ts";
import { allHandlers } from "../src/functions.ts";
import { asked } from "./approvals.ts";
import { DOCUMENT } from "./fixture.ts";

const [first] = DOCUMENT.tabs;
const options = [
  {
    displayValue: "Open",
    optionId: "dropdownItem.a1",
    textStyle: { backgroundColor: { color: { rgbColor: { red: 1 } } } },
  },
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
    { there: { document: there } }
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
    { there: { document: there } }
  );
  assert.ok(elsewhere.result._tag === "Success");
  assert.deepEqual(elsewhere.result.success.before, []);
});

test("a removed dropdown list comes back in the answer; one that is not there is not removed", async () => {
  const removed = await asked(
    deleteDropdownDefinition,
    { definition_id: "kix.dd1", document_id: "doc1" },
    { there: { document: there } }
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
      {
        display_value: "Open",
        option_id: "dropdownItem.a1",
        text_style: { backgroundColor: { color: { rgbColor: { red: 1 } } } },
      },
      {
        display_value: "Done",
        option_id: "dropdownItem.b2",
        text_style: null,
      },
    ],
    title: "Status",
  });
  const missing = await asked(
    deleteDropdownDefinition,
    { definition_id: "kix.dd1", document_id: "doc1", tab_id: "t.notes" },
    { there: { document: there } }
  );
  assert.ok(missing.failure instanceof ServiceRefused);
  assert.equal(missing.changes.length, 0);
});

test("a changed dropdown list comes back in the answer, and can be set back from it", async () => {
  const changed = await asked(
    updateDropdownDefinition,
    {
      definition_id: "kix.dd1",
      document_id: "doc1",
      options: [{ display_value: "New" }, { display_value: "Old" }],
      replacements: { "dropdownItem.a1": "dropdownItem.b2" },
      title: "State",
    },
    { there: { document: there } }
  );
  assert.deepEqual(changed.changes[0]?.body, {
    requests: [
      {
        updateDropdownDefinitionProperties: {
          dropdownDefinitionId: "kix.dd1",
          dropdownDefinitionProperties: {
            options: [{ displayValue: "New" }, { displayValue: "Old" }],
            title: "State",
          },
          fields: "options,title",
          selectedOptionIdReplacements: {
            "dropdownItem.a1": "dropdownItem.b2",
          },
        },
      },
    ],
    writeControl: { requiredRevisionId: "rev1" },
  });
  assert.ok(changed.result._tag === "Success");
  const { before } = changed.result.success;
  const back = await asked(
    updateDropdownDefinition,
    {
      definition_id: before.definition_id,
      document_id: "doc1",
      options: before.options,
      title: before.title ?? "",
    },
    { there: { document: there } }
  );
  assert.deepEqual(back.changes[0]?.body, {
    requests: [
      {
        updateDropdownDefinitionProperties: {
          dropdownDefinitionId: "kix.dd1",
          dropdownDefinitionProperties: { options, title: "Status" },
          fields: "options,title",
        },
      },
    ],
    writeControl: { requiredRevisionId: "rev1" },
  });
});

test("a refused request repeats neither the extra field nor the text to insert", async () => {
  const { failure, sent } = await asked(untyped(batchUpdate), {
    document_id: "doc1",
    requests: [
      { insertText: { text: "private paragraph", privateColumn: true } },
    ],
  });
  assert.match(String(failure), /no field … in Google's InsertTextRequest/u);
  assert.doesNotMatch(String(failure), /privateColumn|private paragraph/u);
  assert.equal(sent.length, 0);
});

test("a field Google does not document is refused at any depth", async () => {
  for (const [request, why] of [
    [
      { insertText: { text: "x", notify: true } },
      /no field … in Google's InsertTextRequest/u,
    ],
    [
      { insertText: { location: { index: 1, share: "all" }, text: "x" } },
      /no field … in Google's Location/u,
    ],
    [{ insert_text: { text: "x" } }, /it takes no request …/u],
    [
      {
        createDropdownDefinition: {
          dropdownDefinition: {
            dropdownDefinitionProperties: {
              options: [{ displayValue: "a" }, { displayValue: "b", ping: 1 }],
            },
          },
        },
      },
      /no field … in Google's DropdownOption/u,
    ],
    [{ insertText: { text: { anything: 1 } } }, /no field … there/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { failure, sent } = await asked(untyped(batchUpdate), {
      document_id: "doc1",
      requests: [request],
    });
    assert.match(String(failure), why);
    assert.equal(sent.length, 0);
  }
  for (const url of [["https://example.com"], { a: 1 }, 1, null]) {
    // oxlint-disable-next-line no-await-in-loop -- as above
    const { failure, sent } = await asked(untyped(batchUpdate), {
      document_id: "doc1",
      requests: [{ updateTextStyle: { textStyle: { link: { url } } } }],
    });
    assert.match(
      String(failure),
      /url in Google's Link is an address as text/u
    );
    assert.equal(sent.length, 0);
  }
  const styled = await asked(untyped(updateTextStyle), {
    document_id: "doc1",
    end_index: 6,
    start_index: 1,
    style: { bold: true, link: { url: "https://example.com", ping: true } },
  });
  assert.match(String(styled.failure), /no field … in Google's Link/u);
  assert.equal(styled.sent.length, 0);
});

test("a batch resets only what it says", async () => {
  const request = {
    updateTextStyle: {
      fields: "bold,link",
      range: { endIndex: 6, startIndex: 1 },
      textStyle: { bold: true },
    },
  };
  const on = { document_id: "doc1", requests: [request] };
  const refused = await asked(untyped(batchUpdate), on);
  assert.match(
    String(refused.failure),
    /updateTextStyle\.link would go back to Google's default/u
  );
  assert.equal(refused.sent.length, 0);
  const { changes } = await asked(batchUpdate, {
    ...on,
    resets: ["updateTextStyle.link"],
  });
  assert.deepEqual(changes[0]?.body, { requests: [request] });
});

test("a batch takes only the kinds of edit that run, one to a request", async () => {
  const requests = EDITS.map((kind) => ({ [kind]: {} }));
  const taken = await asked(batchUpdate, { document_id: "doc1", requests });
  assert.equal(taken.changes.length, 1);
  for (const [request, why] of [
    [{ insertPerson: {} }, /use google-docs::person-chips::insert/u],
    [
      { updateDropdownDefinitionProperties: {} },
      /use google-docs::dropdowns::update-definition/u,
    ],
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
    [{ shareWithEveryone: {} }, /it takes no request …/u],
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

test("what Drive asks for is left to Drive's own function, named in the refusal", async () => {
  const people = ["bo@example.com"];
  for (const { failure, sent, route } of [
    {
      ...(await asked(shareDocument, {
        document_id: "doc1",
        email: "bo@example.com",
        role: "reader",
      })),
      route: createPermission.id,
    },
    {
      ...(await asked(publishDocument, {
        document_id: "doc1",
        published: true,
      })),
      route: updateAnyRevision.id,
    },
    {
      ...(await asked(requestApproval, {
        document_id: "doc1",
        reviewers: people,
      })),
      route: startApproval.id,
    },
  ]) {
    assert.ok(failure instanceof NotOffered);
    assert.equal(failure.planned_route, route);
    assert.equal(sent.length, 0);
  }
});

test("each function says whom it acts for", () => {
  assert.deepEqual(
    allHandlers.flatMap(({ spec }) =>
      spec.readOnly === true || spec.onBehalf !== undefined ? [] : [spec.id]
    ),
    []
  );
});

test("every edit says that a published document shows it", () => {
  const silent = allHandlers.flatMap(({ spec }) => {
    const edits =
      spec.onBehalf === "nobody_else" &&
      spec.refuses === undefined &&
      !spec.id.startsWith("google-docs::documents::");
    const { schema } = Schema.toJsonSchemaDocument(spec.input);
    return edits && !JSON.stringify(schema).includes("published to the web")
      ? [spec.id]
      : [];
  });
  assert.deepEqual(silent, []);
});
