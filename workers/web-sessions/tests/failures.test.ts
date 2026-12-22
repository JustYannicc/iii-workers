import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { MaybeDone } from "../src/failures.ts";
import type { MaybeDoneCause as MaybeDoneCauseValue } from "../src/failures.ts";

test("MaybeDone accepts its producer values and rejects a free-form cause", () => {
  const causes: readonly MaybeDoneCauseValue[] = [
    "BrowserFailed",
    "NeedsPerson",
    "NeedsPerson never_signed_in",
    "NeedsPerson signed_out",
    "NeedsPerson second_factor",
    "NeedsPerson captcha",
    "NeedsPerson confirm_identity",
    "NeedsPerson consent",
    "NeedsPerson unexpected_redirect",
    "NeedsPerson sign_in_failed",
    "NeedsPerson account_not_found",
    "NeedsPerson sign_in_incomplete",
    "NeedsPerson check_refused",
    "NeedsPerson sign_in_unavailable",
    "NeedsPerson not_confirmed",
    "NotAllowed",
    "NotAsAgreed",
    "PageChanged",
    "RouteUnavailable",
    "SiteUnavailable",
    "StoreFailed",
    "TooFast",
  ];
  const decode = Schema.decodeUnknownSync(MaybeDone);
  for (const cause of causes) {
    assert.equal(
      decode({
        _tag: "MaybeDone",
        cause,
        committed: 1,
        site: "example",
        step: 1,
      }).cause,
      cause
    );
  }
  assert.throws(() =>
    decode({
      _tag: "MaybeDone",
      cause: "free-form cause",
      committed: 1,
      site: "example",
      step: 1,
    })
  );
});
