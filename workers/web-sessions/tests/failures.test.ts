import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { test } from "vitest";

import { MaybeDone } from "../src/failures.ts";
import type { MaybeDoneCause as MaybeDoneCauseValue } from "../src/failures.ts";
import { boundTo } from "../src/saved.ts";
import { FIX } from "../src/session.ts";
import { describeStandIn } from "./stand-in/site.ts";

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
    "NeedsPerson sign_in_interrupted",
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

test("no sentence on what to do names a function, since whoever reads it may be an agent", () => {
  for (const sentence of Object.values(FIX)) {
    assert.doesNotMatch(sentence, /::/u);
  }
  for (const why of ["captcha", "never_signed_in", "signed_out"] as const) {
    assert.match(FIX[why], /the person signs in .*on Connections/u);
  }
});

test("a session for other hosts than the site names is said to the person too", () => {
  const refused = Effect.runSync(
    Effect.flip(
      boundTo(describeStandIn("https://shop.example.com"), "personal", {
        cookies: [{ name: "sid", value: "s-1" }],
        hosts: ["https://elsewhere.example.com"],
        saved_at: "2026-12-31T00:00:00.000Z",
        storage: {},
      })
    )
  );
  assert.match(refused.fix, /the person signs in again on Connections/u);
  assert.doesNotMatch(refused.fix, /::/u);
});
