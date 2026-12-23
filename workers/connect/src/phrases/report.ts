// What report.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const reportPhrases = {
  "report.sign-in-again":
    "{{service}} no longer accepts this key. Give it again.",
  "report.permission-missing":
    "{{service}} accepts this key, but it lacks a permission the worker needs. Give a key with that permission.",
  "report.unavailable":
    "{{service}} could not be reached when its worker checked. Check it again from here later.",
  "report.held":
    "{{service}} is holding this account back. Open {{service}} to see what it wants.",
  "report.does-not-work": "{{service}} says it does not work.",
} as const satisfies Phrases<"report">;
