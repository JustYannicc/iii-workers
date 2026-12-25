// What a batch resets by a mask, or takes off a tab's one filter, stands in the call or refuses it.
import assert from "node:assert/strict";

import { given } from "connect/service";
import { untyped } from "google-suite/testing";
import { test } from "vitest";

import { batchUpdateSpreadsheet } from "../src/contracts.ts";
import { asked } from "./approvals.ts";
import type { There } from "./approvals.ts";
import { ID } from "./harness.ts";

const told = ({
  changes,
  failure,
}: Pick<Awaited<ReturnType<typeof asked>>, "changes" | "failure">) => ({
  failure:
    failure === undefined || failure instanceof Error
      ? (failure?.message ?? "")
      : JSON.stringify(failure),
  sent: changes.filter(({ path }) => path.endsWith(":batchUpdate")).length,
});
type Request = (typeof batchUpdateSpreadsheet.input.Type)["requests"][number];
/** What the contract says of a batch. */
const send = async (requests: readonly object[], resets?: readonly string[]) =>
  told(
    await asked(
      untyped(batchUpdateSpreadsheet),
      given({ requests, resets, spreadsheet_id: ID })
    )
  );
/** What the worker makes of a batch the contract takes, with what Google has. */
const over = async (
  there: There,
  requests: readonly Request[],
  resets?: readonly string[]
) =>
  told(
    await asked(
      batchUpdateSpreadsheet,
      given({ requests, resets, spreadsheet_id: ID }),
      { there }
    )
  );

const BOLD = { textFormat: { bold: true } };
const at = (columnIndex: number) => ({ columnIndex, rowIndex: 4, sheetId: 0 });
const written = (values: readonly object[], fields: string) => ({
  updateCells: { fields, rows: [{ values }], start: at(0) },
});

/** Requests whose masks reset what they name without a value, and what that is. */
const RESETTING = [
  [
    {
      updateSheetProperties: {
        fields: "title,tabColor,gridProperties(frozenRowCount,hideGridlines)",
        properties: { gridProperties: { frozenRowCount: 1 }, title: "Costs" },
      },
    },
    [
      "updateSheetProperties.tabColor",
      "updateSheetProperties.gridProperties.hideGridlines",
    ],
  ],
  [
    {
      updateFilterView: {
        fields: "criteria,sortSpecs",
        filter: { filterViewId: 3, sortSpecs: [] },
      },
    },
    ["updateFilterView.criteria", "updateFilterView.sortSpecs"],
  ],
  [
    {
      updateFilterView: { fields: "*", filter: { range: {}, title: "Open" } },
    },
    [
      "updateFilterView.filterSpecs",
      "updateFilterView.namedRangeId",
      "updateFilterView.range",
      "updateFilterView.sortSpecs",
      "updateFilterView.tableId",
    ],
  ],
  [
    written(
      [{ userEnteredValue: { stringValue: "Sum" } }, {}],
      "userEnteredValue,userEnteredFormat"
    ),
    ["updateCells.userEnteredFormat"],
  ],
  [
    {
      repeatCell: {
        cell: { userEnteredFormat: BOLD },
        fields: "userEnteredFormat(textFormat,backgroundColor),note",
        range: { sheetId: 0 },
      },
    },
    ["repeatCell.userEnteredFormat.backgroundColor", "repeatCell.note"],
  ],
  [
    {
      updateEmbeddedObjectPosition: {
        fields: "anchorCell,widthPixels",
        newPosition: { overlayPosition: { anchorCell: at(1) } },
        objectId: 3,
      },
    },
    ["updateEmbeddedObjectPosition.widthPixels"],
  ],
  [
    { updateSlicerSpec: { fields: "title", slicerId: 1, spec: {} } },
    ["updateSlicerSpec.title"],
  ],
] as const;

for (const [request, resets] of RESETTING) {
  const [kind = ""] = Object.keys(request);
  test(`${kind} with ${resets.length} fields without a value says them`, async () => {
    const unsaid = await send([request]);
    for (const field of resets) {
      assert.ok(unsaid.failure.includes(field), unsaid.failure);
    }
    assert.match(unsaid.failure, /would go back to Google's default/u);
    assert.equal(unsaid.sent, 0);
    assert.deepEqual(await send([request], resets), { failure: "", sent: 1 });
    const more = await send([request], [...resets, `${kind}.other`]);
    assert.match(
      more.failure,
      /resets names something that no request takes away/u
    );
  });
}

test("a value under its other name, an empty cell and a thing's own id reset nothing unsaid", async () => {
  for (const request of [
    {
      repeatCell: {
        cell: {
          userEnteredFormat: {
            backgroundColorStyle: { themeColor: "ACCENT1" },
          },
        },
        fields: "userEnteredFormat.backgroundColor",
      },
    },
    { repeatCell: { cell: {}, fields: "userEnteredValue,note" } },
    written([{}, {}], "userEnteredValue,note"),
    {
      updateNamedRange: {
        fields: "*",
        namedRange: { name: "Sum", range: { sheetId: 0 } },
      },
    },
    { appendCells: { fields: "*", rows: [{ values: [{ note: "x" }] }] } },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const taken = await send([request]);
    assert.deepEqual(taken, { failure: "", sent: 1 }, JSON.stringify(request));
  }
});

test("an empty cell may be said in resets too, and black is a color", async () => {
  const emptied = [written([{}], "note")];
  assert.deepEqual(await send(emptied, ["updateCells.note"]), {
    failure: "",
    sent: 1,
  });
  const black = {
    updateSheetProperties: {
      fields: "tabColorStyle",
      properties: { tabColorStyle: { rgbColor: {} } },
    },
  };
  assert.deepEqual(await send([black]), { failure: "", sent: 1 });
});

test("a mask that names no field, and a request in a list, are refused", async () => {
  for (const [request, why] of [
    [
      { updateTable: { fields: "colour", table: { name: "Costs" } } },
      /updateTable: fields names no field colour of Google's Table, which has/u,
    ],
    [
      { repeatCell: { cell: { note: "x" }, fields: "note(" } },
      /repeatCell: fields names no field of that name/u,
    ],
    [
      { repeatCell: { cell: {}, fields: "*", range: { sheetId: 0 } } },
      /repeatCell: name the fields in place of \*, .*: dataValidation, note, pivotTable, textFormatRuns, userEnteredFormat, userEnteredValue/u,
    ],
    [
      written([{ note: "x" }], "note, *"),
      /updateCells: name the fields in place of \*/u,
    ],
    [
      {
        updateSpreadsheetProperties: {
          fields: "*",
          properties: { title: "Plan" },
        },
      },
      /updateSpreadsheetProperties: name the fields .*: autoRecalc, iterativeCalculationSettings, locale, spreadsheetTheme, timeZone, title/u,
    ],
    [
      { repeatCell: { cell: {}, fields: "note,".repeat(1000) } },
      /fields is longer than 4000 characters/u,
    ],
    [
      written([{}], "note,colour"),
      /updateCells: fields names no field colour of Google's CellData/u,
    ],
    [
      { updateSheetProperties: [{ fields: "title", properties: {} }] },
      /updateSheetProperties holds one object/u,
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { failure, sent } = await send([request]);
    assert.match(failure, why);
    assert.equal(sent, 0);
  }
});

const hidden = (...hiddenValues: readonly string[]) => ({ hiddenValues });
/** A filter as Google answers it, with its criteria in both of its forms. */
const FILTER = {
  criteria: { "0": hidden("Done", "Old"), "2": hidden("7") },
  filterSpecs: [
    { filterCriteria: hidden("Done", "Old") },
    { columnIndex: 2, filterCriteria: hidden("7") },
  ],
  range: { endRowIndex: 20, sheetId: 0 },
  sortSpecs: [{ dimensionIndex: 1, sortOrder: "ASCENDING" }],
};
const RANGE = { sheetId: 0 };
const { sortSpecs } = FILTER;

/** A filter on a table, by the table's id alone. */
const on = (tableId: string, more: Request = {}) => [
  { setBasicFilter: { filter: { tableId, ...more } } },
];

test("a new filter keeps what the call does not say the old one loses", async () => {
  const there = { basicFilter: FILTER };
  const all = {
    criteria: { "0": hidden("Old", "Done", "New"), "2": hidden("7") },
    range: RANGE,
    sortSpecs: [{ sortOrder: "DESCENDING" }],
  };
  const { filterSpecs } = FILTER;
  for (const filter of [all, { filterSpecs, range: RANGE, sortSpecs }]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const kept = await over(there, [{ setBasicFilter: { filter } }]);
    assert.deepEqual(kept, { failure: "", sent: 1 });
  }
  const less = [
    {
      setBasicFilter: {
        filter: { criteria: { "0": hidden("Done", "New") }, range: RANGE },
      },
    },
  ];
  const lost = [
    "setBasicFilter.criteria.0.hiddenValues",
    "setBasicFilter.criteria.2",
    "setBasicFilter.sortSpecs",
  ];
  const unsaid = await over(there, less);
  for (const field of lost) {
    assert.ok(unsaid.failure.includes(field), unsaid.failure);
  }
  assert.equal(unsaid.sent, 0);
  assert.deepEqual(await over(there, less, lost), { failure: "", sent: 1 });
  const wrong = await over(there, [{ setBasicFilter: { filter: all } }], lost);
  assert.match(
    wrong.failure,
    /resets names setBasicFilter\.sortSpecs that no chart or filter/u
  );
  assert.equal(wrong.sent, 0);
});

test("a tab without a filter, or whose filter the batch takes off first, loses nothing", async () => {
  const set = { setBasicFilter: { filter: { range: RANGE } } };
  assert.deepEqual(await over({}, [set]), { failure: "", sent: 1 });
  const cleared = await over({ basicFilter: FILTER }, [
    { clearBasicFilter: { sheetId: 0 } },
    set,
  ]);
  assert.deepEqual(cleared, { failure: "", sent: 1 });
});

test("a table's filter is found by its table, and one Google does not show is refused", async () => {
  const there = {
    basicFilter: { ...FILTER, tableId: "t1" },
    tables: [{ tableId: "t1" }],
  };
  const whole = { criteria: FILTER.criteria, sortSpecs };
  assert.deepEqual(await over(there, on("t1", whole)), {
    failure: "",
    sent: 1,
  });
  const bare = await over(there, on("t1"));
  assert.match(
    bare.failure,
    /setBasicFilter\.sortSpecs \(the filter of tab 0\)/u
  );
  assert.doesNotMatch(bare.failure, /setBasicFilter\.range/u);
  const unknown = await over(there, on("t9"));
  assert.match(unknown.failure, /a table that Google does not show there/u);
  assert.equal(unknown.sent + bare.sent, 0);
});

const onTab = (sheetId: number) => ({
  setBasicFilter: { filter: { range: { sheetId } } },
});

test("a filter on a tab or table made first loses nothing, and one on a copied tab waits", async () => {
  const there = { basicFilter: FILTER };
  for (const requests of [
    [{ addSheet: { properties: { sheetId: 555 } } }, onTab(555)],
    [
      { addSheet: { properties: { sheetId: 555 } } },
      { addTable: { table: { range: { sheetId: 555 }, tableId: "t5" } } },
      ...on("t5"),
    ],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const made = await over(there, requests);
    assert.deepEqual(made, { failure: "", sent: 1 });
  }
  // A table made on a tab that has a filter is on that tab.
  const old = await over(there, [
    { addTable: { table: { range: { sheetId: 0 }, tableId: "t5" } } },
    ...on("t5"),
  ]);
  assert.match(
    old.failure,
    /setBasicFilter\.sortSpecs \(the filter of tab 0\)/u
  );
  const copied = await over(there, [
    { duplicateSheet: { newSheetId: 556, sourceSheetId: 0 } },
    onTab(556),
  ]);
  assert.match(copied.failure, /in a call of its own, after this one/u);
  // Only what stands before it counts.
  const late = await over(there, [
    onTab(555),
    { addSheet: { properties: { sheetId: 555 } } },
  ]);
  assert.match(late.failure, /needs its sheetId or tableId in addSheet/u);
  assert.equal(old.sent + copied.sent + late.sent, 0);
});

test("charts too many for one answer stop the batch, and it says that nothing was changed", async () => {
  const { failure, sent } = await over({ isLookTooLarge: true }, [
    { updateChartSpec: { chartId: 3, spec: {} } },
  ]);
  assert.match(failure, /more than one answer holds.*nothing was changed/u);
  assert.equal(sent, 0);
});
