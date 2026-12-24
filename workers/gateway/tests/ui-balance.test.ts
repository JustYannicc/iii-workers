// The words of "Where new conversations go", from made-up results of gateway::balance::explain.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  proxyWeightText,
  reasonText,
  workedOutText,
} from "../ui/src/balance.ts";
import { whenText } from "../ui/src/format.ts";
import type { BalanceAccount, BalanceVendor } from "../ui/src/types.ts";

const NOW = Date.parse("2026-03-13T08:00:00Z");
const when = (at: string) => whenText(at, { locale: "en-GB", timeZone: "UTC" });
const in_ = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

const account = (fields: Partial<BalanceAccount>): BalanceAccount => ({
  index: "a",
  label: "claude-a",
  reason: "reading",
  share: 0.86,
  usable: true,
  weight: 86,
  why: "",
  ...fields,
});

test("each account's reason reads in plain words", () => {
  assert.equal(
    reasonText(account({ left: 0.2, resetsAt: in_(1) }), false, NOW, when),
    "20% left, resets in 1h: most of the new conversations"
  );
  assert.equal(
    reasonText(account({ left: 0.2, resetsAt: in_(0.01) }), false, NOW, when),
    "20% left, resets in <1m: most of the new conversations"
  );
  assert.equal(
    reasonText(
      account({ reason: "used-up", share: 0, until: in_(15) }),
      false,
      NOW,
      when
    ),
    "used up until Fri 23:00: none"
  );
  assert.equal(
    reasonText(account({ reason: "no-reading", share: 0.5 }), true, NOW, when),
    "no reading yet: an even share"
  );
  assert.equal(
    reasonText(
      account({ reason: "no-reading", share: 0.5 }),
      true,
      NOW,
      when,
      false
    ),
    "limits not tracked: an even share"
  );
  assert.equal(
    reasonText(
      account({ reason: "off", share: 0, usable: false }),
      false,
      NOW,
      when
    ),
    "turned off: none"
  );
  assert.equal(
    reasonText(account({ reason: "even", share: 0.5 }), true, NOW, when),
    "another account has no reading yet: an even share"
  );
  assert.equal(
    reasonText(
      account({ left: 0.4, reason: "even", share: 0.5 }),
      true,
      NOW,
      when
    ),
    "40% left, but another account has no reading yet: an even share"
  );
});

test("the account list's current weight takes precedence over the last balance run", () => {
  const last = account({ proxyWeight: 86 });
  assert.equal(proxyWeightText(last, { weight: 12 }), "weight 12");
  assert.equal(proxyWeightText(last, {}), "weight 1");
  assert.equal(proxyWeightText(last), "weight 86");
  assert.equal(proxyWeightText(account({})), "weight 1");
});

const vendor = (fields: Partial<BalanceVendor>): BalanceVendor => ({
  accounts: [],
  even: false,
  kind: "claude",
  mode: "watch",
  trigger: ["turn"],
  workedOutAt: new Date(NOW - 5 * 60_000).toISOString(),
  ...fields,
});

test("when and why it was worked out", () => {
  assert.equal(
    workedOutText(vendor({}), NOW, when),
    "Worked out 5 min ago, after a turn"
  );
  assert.equal(
    workedOutText(
      vendor({ trigger: ["reset"], workedOutAt: in_(0) }),
      NOW,
      when
    ),
    "Worked out at Fri 08:00, when an account reset"
  );
});
