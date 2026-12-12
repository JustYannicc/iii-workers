import assert from "node:assert/strict";

import { SAMPLE_NOW, sampleList } from "../ui/fixtures/sample.ts";
import { enoughRows } from "../ui/src/enough.ts";
import { whenText } from "../ui/src/format.ts";
import type { Account } from "../ui/src/types.ts";

export const when = (at: string) =>
  whenText(at, { locale: "en-GB", timeZone: "UTC" });
export const rows = enoughRows(sampleList.accounts, SAMPLE_NOW, when);
export const row = (lab: string) => {
  const found = rows.find((each) => each.lab === lab);
  assert.ok(found, `no row for ${lab}`);
  return found;
};
export const account = (label: string): Account => {
  const found = sampleList.accounts.find((each) => each.label === label);
  assert.ok(found, `no account ${label}`);
  return found;
};
