// The line of a call and what comes of it once the person approved, for tests about single words.
import assert from "node:assert/strict";

import type { Given } from "atlassian";

import { functions } from "../src/api.ts";
import { make, THERE } from "./desk-answers.ts";
import type { There } from "./desk-answers.ts";

const WORKER = "jira-service-management";
export const lineOf = (key: string, given: Given) =>
  functions.lineOf(`${WORKER}::${key}`, given) ?? assert.fail(key);
export const isRefused = (line: string, why: RegExp) => {
  assert.match(line, /^This will be refused: /u);
  assert.match(line, why);
};
export const approved = async (
  key: string,
  input: Given,
  there: There = {}
) => {
  const contract =
    functions.contracts.find(({ id }) => id === `${WORKER}::${key}`) ??
    assert.fail(key);
  const [made] = await make([
    { allowed: true, contract, input, there: { ...THERE, ...there } },
  ]);
  return made ?? assert.fail(key);
};
