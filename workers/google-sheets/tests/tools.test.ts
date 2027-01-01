import "iii-effect/private";
import assert from "node:assert/strict";

import { askedAtEveryStep, toolReply, withConnect } from "connect/testing";
import { Effect, Result, Schema } from "effect";
import { googleBlocked, googleDeclined } from "google-suite/testing/tools";
import { toolContent } from "google-suite/tool-content";
import type { IIIWorker } from "iii-effect";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  batchGetValues,
  batchGetValuesByDataFilter,
  getCells,
  getSpreadsheet,
  getSpreadsheetByDataFilter,
  getStructure,
  getValues,
  readSpreadsheet,
} from "../src/contracts.ts";
import { Spreadsheet } from "../src/google-spreadsheet.ts";
import { functions, ID } from "./harness.ts";
import {
  about,
  cells,
  grid,
  structure,
  rangeCall,
  answer,
  api,
  BATCH,
  BOOK,
  byTools,
  content,
  FILTER,
  OTHER,
  RANGE,
  READ,
  steps,
  values,
} from "./tool-harness.ts";

test.each([
  ["spreadsheet", call(getSpreadsheet, BOOK), [about]],
  ["read", call(readSpreadsheet, READ), [about, rangeCall(RANGE)]],
  ["tabs alone", call(readSpreadsheet, BOOK), [about]],
  ["structure", call(getStructure, BOOK), [structure]],
  ["cells", call(getCells, READ), [cells]],
  [
    "values",
    call(getValues, {
      ...READ,
      major_dimension: "ROWS",
      value_render_option: "FORMATTED_VALUE",
    }),
    [rangeCall(RANGE)],
  ],
  ["batch", call(batchGetValues, BATCH), BATCH.ranges.map(rangeCall)],
  ["grid by A1 filter", call(getSpreadsheetByDataFilter, FILTER), [grid]],
  [
    "values by A1 filter",
    call(batchGetValuesByDataFilter, FILTER),
    [rangeCall(RANGE)],
  ],
] as const)(
  "%s gives the same answer on both ways",
  async (_, read, expected) => {
    const stand = byTools(answer, ["work"], 3);
    const old = withConnect(functions(3), api);
    const result = await stand.run<unknown, unknown>(read);
    const throughApi = await old.run<unknown, unknown>(read);
    assert.ok(
      Result.isSuccess(result) && Result.isSuccess(throughApi),
      String(result)
    );
    assert.deepEqual(result.success, throughApi.success);
    assert.deepEqual(stand.sent, expected);
    assert.deepEqual(stand.looked, ["work"]);
    assert.deepEqual([...stand.faults, ...stand.toApi], []);
  }
);

test.each([
  ["work", "home"],
  ["home", "work"],
])("only the first account (%s) reads the values", async (first, second) => {
  const stand = byTools(answer, [first, second]);
  const result = await stand.run(
    call(readSpreadsheet, { range: RANGE, spreadsheet_id: ID })
  );
  assert.ok(Result.isSuccess(result));
  assert.equal(result.success.spreadsheet?.account, first);
  assert.deepEqual(result.success.spreadsheet?.accounts, [first, second]);
  assert.deepEqual(
    result.success.spreadsheet?.values?.rows,
    values(RANGE).values
  );
  assert.deepEqual(stand.looked.toSorted(), ["home", "work"]);
  assert.deepEqual(
    stand.sent,
    first === "work" ? [about, rangeCall(RANGE)] : [about]
  );
  assert.deepEqual(
    stand.toApi.map((one) => one.account),
    first === "work" ? ["home"] : ["home", "home"]
  );
  assert.deepEqual(stand.faults, []);
});

test("a blocked account is missed and the one that can open the spreadsheet reads it", async () => {
  const stand = byTools(() => googleBlocked, ["work", "home"]);
  const result = await stand.run(
    call(readSpreadsheet, { range: RANGE, spreadsheet_id: ID })
  );
  assert.ok(Result.isSuccess(result));
  assert.equal(result.success.spreadsheet?.account, "home");
  assert.deepEqual(
    result.success.missed.map((each) => each.account),
    ["work"]
  );
  assert.match(result.success.missed[0]?.reason ?? "", /administrator/u);
  assert.deepEqual(
    stand.toApi.map((sent) => sent.account),
    ["home", "home"]
  );
  assert.deepEqual(stand.sent, [about]);
  assert.deepEqual(stand.faults, []);
});

test("a tool may ask the person at every step", async () => {
  assert.equal(await askedAtEveryStep(getSpreadsheet, BOOK, steps), 1);
  assert.equal(await askedAtEveryStep(readSpreadsheet, READ, steps), 2);
  assert.equal(await askedAtEveryStep(getStructure, BOOK, steps), 1);
  assert.equal(await askedAtEveryStep(getCells, READ, steps), 1);
  assert.equal(await askedAtEveryStep(getValues, READ, steps), 1);
  assert.equal(await askedAtEveryStep(batchGetValues, BATCH, steps), 3);
  assert.equal(
    await askedAtEveryStep(getSpreadsheetByDataFilter, FILTER, steps),
    1
  );
  assert.equal(
    await askedAtEveryStep(batchGetValuesByDataFilter, FILTER, steps),
    1
  );
});

const refused = async (
  stand: ReturnType<typeof byTools>,
  reads: readonly Effect.Effect<
    unknown,
    { readonly _tag: string; readonly message: string },
    IIIWorker
  >[],
  reason?: RegExp
) => {
  const results = await Promise.all(
    reads.map(async (read) => await stand.run(read))
  );
  for (const result of results) {
    assert.ok(Result.isFailure(result));
    assert.equal(
      result.failure._tag,
      reason === undefined ? "UnexpectedAnswer" : "ServiceRefused"
    );
    assert.match(result.failure.message, reason ?? /could not be read/u);
  }
  assert.deepEqual([...stand.toApi, ...stand.faults], []);
};

test.each([
  { major_dimension: "COLUMNS" },
  { value_render_option: "FORMULA" },
  { value_render_option: "UNFORMATTED_VALUE" },
  { date_time_render_option: "FORMATTED_STRING" },
  { date_time_render_option: "SERIAL_NUMBER" },
] as const)(
  "unsupported options are refused before a call (%j)",
  async (options) => {
    const stand = byTools();
    await refused(
      stand,
      [
        call(getValues, { ...READ, ...options }),
        call(batchGetValues, { ...BATCH, ...options }),
        call(batchGetValuesByDataFilter, { ...FILTER, ...options }),
      ],
      /Google's Sheets tools/u
    );
    assert.deepEqual(stand.sent, []);
  }
);

test.each(
  [
    [{ grid_range: { sheet_id: 2 } }],
    [{ developer_metadata_lookup: { metadata_key: "item" } }],
    [{ a1_range: RANGE }, { a1_range: OTHER }],
  ].map((data_filters) => ({ data_filters }))
)("unsupported filters never go out (%j)", async (filters) => {
  const stand = byTools();
  await refused(
    stand,
    [
      call(getSpreadsheetByDataFilter, { ...BOOK, ...filters }),
      call(batchGetValuesByDataFilter, { ...BOOK, ...filters }),
    ],
    /one a1_range/u
  );
  assert.deepEqual(stand.sent, []);
});

test.each([
  [googleDeclined, "person"],
  [googleBlocked, "administrator"],
  [toolReply.http(429), "limit"],
  [toolReply.breaks, "ServiceUnavailable"],
] as const)(
  "a failed range fails the entire batch (%s)",
  async (reply, why) => {
    const stand = byTools((sent) =>
      sent.arguments.range === OTHER ? reply : answer(sent)
    );
    const result = await stand.run(call(batchGetValues, BATCH));
    assert.ok(Result.isFailure(result));
    assert.equal(
      result.failure._tag === "ToolRefused"
        ? result.failure.by
        : result.failure._tag,
      why
    );
    assert.ok(stand.sent.some((sent) => sent.arguments.range === OTHER));
    assert.deepEqual([...stand.toApi, ...stand.faults], []);
  }
);

test("a refusal after opening a spreadsheet is the range's failure", async () => {
  const stand = byTools((sent) =>
    sent.tool === "get_values" ? googleBlocked : answer(sent)
  );
  const result = await stand.run(call(readSpreadsheet, READ));
  assert.ok(Result.isFailure(result) && result.failure._tag === "ToolRefused");
  assert.equal(result.failure.by, "administrator");
  assert.deepEqual(stand.sent, [about, rangeCall(RANGE)]);
  assert.deepEqual([...stand.toApi, ...stand.faults], []);
});

test("content is a spreadsheet or one JSON encoding of it", () => {
  const decode = Schema.decodeUnknownSync(toolContent(Spreadsheet));
  assert.deepEqual(
    decode({ content: JSON.stringify(content) }),
    decode({ content })
  );
  for (const bad of [
    null,
    4,
    [],
    "plain",
    "null",
    "[]",
    JSON.stringify(JSON.stringify(content)),
  ]) {
    assert.throws(() => decode({ content: bad }));
  }
});

test("missing or unreadable answers never become empty reads", async () => {
  await refused(
    byTools(() => toolReply.answers({})),
    [
      call(getCells, READ),
      call(getValues, READ),
      call(getStructure, BOOK),
      call(getSpreadsheet, BOOK),
    ]
  );
  const empty = byTools(() => toolReply.answers({ range: RANGE }));
  const result = await empty.run(call(getValues, READ));
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(result.success.rows, []);
});

test("an incomplete grid or a different spreadsheet cannot answer a read", async () => {
  const stand = byTools(() =>
    toolReply.answers({
      content: {
        ...content,
        spreadsheetId: "different",
        sheets: [{ properties: { title: "Plan" } }],
      },
    })
  );
  await refused(stand, [
    call(getSpreadsheet, BOOK),
    call(getCells, READ),
    call(getStructure, BOOK),
    call(getSpreadsheetByDataFilter, FILTER),
  ]);
});

test("unreadable cell contents stay out of failures and events", async () => {
  const stand = byTools(() =>
    toolReply.answers({ range: RANGE, values: [[["private cell"]]] })
  );
  const result = await stand.run(call(getValues, READ));
  assert.ok(
    Result.isFailure(result) && result.failure._tag === "UnexpectedAnswer"
  );
  await Effect.runPromise(
    waitFor("the read's event", () =>
      stand.events.some((event) => event.action === getValues.id)
    )
  );
  assert.doesNotMatch(
    JSON.stringify([result.failure, stand.events]),
    /private cell|Plan!/u
  );
  assert.deepEqual([...stand.toApi, ...stand.faults], []);
});
