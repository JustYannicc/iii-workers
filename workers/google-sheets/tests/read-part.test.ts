import "iii-effect/private";
import assert from "node:assert/strict";

import { toolReply, withConnect } from "connect/testing";
import { Result } from "effect";
import { bytesOf, MOST_BYTES } from "google-suite/answer-size";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  batchGetValues,
  getCells,
  getSpreadsheetByDataFilter,
  getValues,
  readSpreadsheet,
} from "../src/contracts.ts";
import { functions } from "./harness.ts";
import {
  BOOK,
  byTools,
  content,
  FILTER,
  OTHER,
  RANGE,
  READ,
} from "./tool-harness.ts";

const text = "中".repeat(14_000);
const large = { range: RANGE, values: [[text], [text], ["end"]] };

test("both ways keep the same whole rows, counting bytes of JSON", async () => {
  const stand = byTools(() => toolReply.answers(large));
  const old = withConnect(functions(), { body: large, status: 200 });
  const read = call(getValues, READ);
  const result = await stand.run(read);
  const throughApi = await old.run(read);
  assert.ok(Result.isSuccess(result) && Result.isSuccess(throughApi));
  assert.deepEqual(result.success, throughApi.success);
  assert.ok(bytesOf(JSON.stringify(result.success)) <= MOST_BYTES);
  assert.deepEqual(result.success.rows, [[text]]);
  assert.equal(result.success.rest_range, "Plan!B3:C5");
  assert.equal(result.success.truncated, true);
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("a batch shares its byte limit and names the whole range left out", async () => {
  const stand = byTools(({ arguments: args }) =>
    toolReply.answers({ range: String(args.range), values: [[text]] })
  );
  const result = await stand.run(
    call(batchGetValues, { ...BOOK, ranges: [RANGE, OTHER] })
  );
  assert.ok(Result.isSuccess(result));
  assert.ok(bytesOf(JSON.stringify(result.success)) <= MOST_BYTES);
  assert.deepEqual(
    result.success.ranges.map(({ rest_range, rows, truncated }) => [
      rest_range,
      rows.length,
      truncated,
    ]),
    [
      [null, 1, false],
      [OTHER, 0, true],
    ]
  );
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("a read counts its tabs and title against the same bytes", async () => {
  const stand = byTools(({ tool }) =>
    toolReply.answers(
      tool === "get_values"
        ? { range: RANGE, values: [[text], ["z".repeat(37_700)]] }
        : { content: { ...content, properties: { title: "a".repeat(450) } } }
    )
  );
  const result = await stand.run(call(readSpreadsheet, READ));
  assert.ok(Result.isSuccess(result));
  assert.ok(bytesOf(JSON.stringify(result.success)) <= MOST_BYTES);
  assert.equal(result.success.spreadsheet?.values?.rest_range, "Plan!B3:C5");
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("grid and cell reads both stop at a whole row", async () => {
  const stand = byTools(() =>
    toolReply.answers({
      content: {
        ...content,
        sheets: [
          {
            properties: { title: "Plan", sheetId: 2 },
            data: [
              {
                startColumn: 1,
                startRow: 1,
                rowData: large.values.map(([formattedValue = ""]) => ({
                  values: [{ formattedValue }],
                })),
              },
            ],
          },
        ],
      },
    })
  );
  const cells = await stand.run(call(getCells, READ));
  const grid = await stand.run(call(getSpreadsheetByDataFilter, FILTER));
  assert.ok(Result.isSuccess(cells) && Result.isSuccess(grid));
  assert.equal(cells.success.rest_range, "Plan!B3:C5");
  assert.equal(cells.success.rows.length, 1);
  assert.equal(grid.success.grids[0]?.truncated, true);
  assert.deepEqual(grid.success.grids[0]?.rows, [[text]]);
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("a row too large to make progress fails", async () => {
  const stand = byTools(() =>
    toolReply.answers({ range: RANGE, values: [[text, text]] })
  );
  const result = await stand.run(call(getValues, READ));
  assert.ok(
    Result.isFailure(result) && result.failure._tag === "AnswerTooLarge"
  );
  assert.equal(result.failure.most, MOST_BYTES);
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});
