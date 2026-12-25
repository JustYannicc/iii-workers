// What a call of Google's own requests resets has to be said in it.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { fieldTable, resets, resetsSaid } from "../src/fields.ts";

const TABLE = fieldTable(`
    Color: themeColor
    Request: insertText=InsertTextRequest updateTextStyle=UpdateTextStyleRequest
    InsertTextRequest: text
    TextStyle: bold fontSize=Size foregroundColor=Color italic
    Size: magnitude
    UpdateTextStyleRequest: fields style=TextStyle
`);
const Batch = Schema.Struct({
  requests: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
  resets,
}).check(resetsSaid(TABLE));
const styled = (fields: Schema.Json, style: Schema.Json) => ({
  updateTextStyle: { fields, style },
});
const whyNot = (
  requests: readonly (typeof Schema.Json.Type)[],
  said?: readonly string[]
) => {
  const taken = Schema.decodeUnknownResult(Batch)(
    said === undefined ? { requests } : { requests, resets: said }
  );
  return taken._tag === "Failure" ? String(taken.failure) : undefined;
};

test("a field named with a value, or beside no mask, resets nothing", () => {
  for (const request of [
    { insertText: { text: "x" } },
    { updateTextStyle: { style: { bold: true } } },
    styled("bold, italic", { bold: false, italic: true }),
    styled("font_size.magnitude,foregroundColor", {
      fontSize: { magnitude: 0 },
      foregroundColor: {},
    }),
  ]) {
    assert.equal(whyNot([request]), undefined, JSON.stringify(request));
  }
});

test("a field named without a value is refused unless the call says that it resets it", () => {
  const request = styled("bold,italic,fontSize.magnitude", {
    bold: true,
    fontSize: {},
    italic: null,
  });
  const both = ["updateTextStyle.italic", "updateTextStyle.fontSize.magnitude"];
  assert.match(
    whyNot([request]) ?? "",
    /updateTextStyle\.italic, updateTextStyle\.fontSize\.magnitude would go back/u
  );
  assert.match(
    whyNot([request], both.slice(0, 1)) ?? "",
    /(?<!, )updateTextStyle\.fontSize\.magnitude would/u
  );
  assert.equal(whyNot([request], both), undefined);
});

test("a mask of * is every field, each of which has a value or is said", () => {
  const bold = styled("*", { bold: true, italic: false });
  assert.match(
    whyNot([bold]) ?? "",
    /updateTextStyle\.fontSize, updateTextStyle\.foregroundColor would go back to Google's default: name in fields only what changes/u
  );
  const whole = {
    bold: true,
    fontSize: { magnitude: 9 },
    foregroundColor: { themeColor: "DARK1" },
    italic: true,
  };
  for (const fields of ["*", "bold,fontSize.*"]) {
    assert.equal(whyNot([styled(fields, whole)]), undefined);
  }
  assert.equal(
    whyNot(
      [bold],
      ["updateTextStyle.foregroundColor", "updateTextStyle.fontSize"]
    ),
    undefined
  );
});

test("what no request resets is not said, and a mask names fields Google has", () => {
  const bold = styled("bold", { bold: true });
  assert.match(
    whyNot([bold], ["updateTextStyle.bold"]) ?? "",
    /names a field that no request resets/u
  );
  for (const [fields, why] of [
    [
      "bold,loud",
      /no field loud of Google's TextStyle, which has bold, fontSize, foregroundColor, italic/u,
    ],
    ["style.bold", /fields names no field style of Google's TextStyle/u],
    ["", /fields names no field of that name/u],
    [["bold"], /fields is the names of the fields as text/u],
  ] as const) {
    assert.match(whyNot([styled(fields, { bold: true })]) ?? "", why);
  }
});
