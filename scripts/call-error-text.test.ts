import assert from "node:assert/strict";

import { test } from "vitest";

import { callErrorText } from "./call-error-text.ts";

test("prints a redacted failure code and safe fields without its reference", () => {
  assert.equal(
    callErrorText(
      new Error(
        '{"iii-effect":1,"origin":"books::lookup","redacted":true,"code":"NotFound","failure":{"_tag":"NotFound","next":"search"},"reference":"0123456789abcdef0123456789abcdef"}'
      )
    ),
    'books::lookup failed (NotFound) with NotFound {"next":"search"}'
  );
});

test("keeps the legacy failure display", () => {
  assert.equal(
    callErrorText(
      new Error(
        '{"iii-effect":1,"origin":"books::lookup","failure":{"_tag":"NotFound","next":"search"}}'
      )
    ),
    'books::lookup failed with NotFound {"next":"search"}'
  );
});
