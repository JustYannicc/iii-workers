// Smart chips on a test worker with a stand-in for connect: people, dates, links and dropdowns,
// and the ids Google answers for what it made.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createDropdownDefinition,
  deleteDropdownDefinition,
  insertDate,
  insertDropdown,
  insertPerson,
  insertRichLink,
  selectDropdown,
  updateDropdownDefinition,
} from "../src/contracts.ts";
import { once } from "./fixture.ts";

await test("person, date and link chips go at an index or the end, in a header too", async () => {
  const person = await once(insertPerson, {
    document_id: "doc1",
    email: "ada@example.com",
    index: 4,
    name: "Ada",
  });
  assert.deepEqual(person.request, {
    insertPerson: {
      location: { index: 4 },
      personProperties: { email: "ada@example.com", name: "Ada" },
    },
  });
  const date = await once(insertDate, {
    date_format: "DATE_FORMAT_ISO8601",
    document_id: "doc1",
    segment_id: "kix.h1",
    timestamp: "2026-12-08T09:00:00Z",
  });
  assert.deepEqual(date.request, {
    insertDate: {
      dateElementProperties: {
        dateFormat: "DATE_FORMAT_ISO8601",
        timestamp: "2026-12-08T09:00:00Z",
      },
      endOfSegmentLocation: { segmentId: "kix.h1" },
    },
  });
  const link = await once(insertRichLink, {
    document_id: "doc1",
    uri: "https://example.com/plan",
  });
  assert.deepEqual(link.request, {
    insertRichLink: {
      endOfSegmentLocation: {},
      richLinkProperties: { uri: "https://example.com/plan" },
    },
  });
  const bad = await once(insertPerson, {
    document_id: "doc1",
    email: "not an address",
  });
  assert.equal(bad.result._tag, "Failure");
  assert.equal(bad.sent.length, 0);
});

await test("a dropdown is defined with its options, placed, picked, changed and removed", async () => {
  const defined = await once(
    createDropdownDefinition,
    {
      document_id: "doc1",
      options: [{ display_value: "Open" }, { display_value: "Done" }],
      title: "Status",
    },
    [
      {
        createDropdownDefinition: {
          dropdownDefinition: {
            dropdownDefinitionId: "kix.dd1",
            dropdownDefinitionProperties: {
              options: [
                { displayValue: "Open", optionId: "dropdownItem.a1" },
                { displayValue: "Done", optionId: "dropdownItem.b2" },
              ],
              title: "Status",
            },
          },
        },
      },
    ]
  );
  assert.deepEqual(defined.request, {
    createDropdownDefinition: {
      dropdownDefinition: {
        dropdownDefinitionProperties: {
          options: [{ displayValue: "Open" }, { displayValue: "Done" }],
          title: "Status",
        },
      },
    },
  });
  assert.ok(defined.result._tag === "Success");
  assert.equal(defined.result.success.definition_id, "kix.dd1");
  assert.deepEqual(defined.result.success.options, [
    { display_value: "Open", option_id: "dropdownItem.a1" },
    { display_value: "Done", option_id: "dropdownItem.b2" },
  ]);

  const placed = await once(
    insertDropdown,
    { definition_id: "kix.dd1", document_id: "doc1", index: 2 },
    [{ insertDropdown: { dropdown: { dropdownId: "kix.d1" } } }]
  );
  assert.deepEqual(placed.request, {
    insertDropdown: { dropdownDefinitionId: "kix.dd1", location: { index: 2 } },
  });
  assert.ok(placed.result._tag === "Success");
  assert.equal(placed.result.success.dropdown_id, "kix.d1");

  const picked = await once(selectDropdown, {
    document_id: "doc1",
    dropdown_id: "kix.d1",
    option_id: "dropdownItem.b2",
  });
  assert.deepEqual(picked.request, {
    updateDropdownProperties: {
      dropdownId: "kix.d1",
      dropdownProperties: { selectedOptionId: "dropdownItem.b2" },
      fields: "selectedOptionId",
    },
  });

  const renamed = await once(updateDropdownDefinition, {
    definition_id: "kix.dd1",
    document_id: "doc1",
    title: "State",
  });
  assert.deepEqual(renamed.request, {
    updateDropdownDefinitionProperties: {
      dropdownDefinitionId: "kix.dd1",
      dropdownDefinitionProperties: { title: "State" },
      fields: "title",
    },
  });

  const removed = await once(deleteDropdownDefinition, {
    definition_id: "kix.dd1",
    document_id: "doc1",
  });
  assert.deepEqual(removed.request, {
    deleteDropdownDefinition: { dropdownDefinitionId: "kix.dd1" },
  });

  const one = await once(createDropdownDefinition, {
    document_id: "doc1",
    options: [{ display_value: "Only" }],
  });
  assert.equal(one.result._tag, "Failure");
  assert.equal(one.sent.length, 0);
});
