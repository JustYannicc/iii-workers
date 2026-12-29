// What a page does with an action it was offered: its fixed input, what its choice brings, and what somebody
// fills in.
import assert from "node:assert/strict";

import { Predicate, Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import type { Action, Need } from "item-pages/format";

import * as contracts from "../src/contracts.ts";
import { textToAdf } from "../src/rich-text.ts";
import { theIssue } from "./items-issue.ts";
import type { IssueOptions } from "./items-issue.ts";

interface Input {
  readonly [field: string]: Schema.Json;
}
const DEEP = Schema.Record(Schema.String, Schema.Json);

const isRecord = (value: Schema.Json | undefined): value is Input =>
  Predicate.isObject(value);

/** `value` at a need's field, which with dots is one within another. */
const put = (into: Input, field: string, value: Schema.Json): Input => {
  const [first = "", ...rest] = field.split(".");
  const inner = into[first];
  const next =
    rest.length === 0
      ? value
      : put(isRecord(inner) ? inner : {}, rest.join("."), value);
  return Object.fromEntries([...Object.entries(into), [first, next]]);
};

/** What somebody would fill in. */
const filled = ({ of, removes, value, values }: Need): Schema.Json => {
  if (values !== undefined) {
    const [first = ""] = values;
    return Predicate.isObject(first) ? first.id : first;
  }
  if (of === "labels") {
    return [removes === true ? "dry" : "wet"];
  }
  if (of === "number") {
    return 3;
  }
  if (of === "date") {
    return "2027-01-15";
  }
  return of === "person" ? "u-2" : `${String(value ?? "")} And more.`.trim();
};

type Choice = NonNullable<Action["choices"]>[number];
export const inputOf = (action: Action, choice?: Choice): Input => {
  const needs = [...(action.needs ?? []), ...(choice?.needs ?? [])];
  let all: Input = { ...action.input, ...choice?.input };
  for (const one of needs) {
    all = put(all, one.field, filled(one));
  }
  // Whom a page gives it to is known by name only once somebody chose.
  return needs.some(({ of }) => of === "person")
    ? put(all, "names.people", ["Bentley Cook"])
    : all;
};

/** A function by its id, with whatever input: its own contract decodes it. */
export const byId = (id: string) => {
  const spec = Object.values(contracts).find(
    (one) => Predicate.hasProperty(one, "id") && one.id === id
  );
  assert.ok(spec !== undefined, `${id} is no function`);
  return defineFunction({
    description: "The same function as the page calls it.",
    error: Schema.Json,
    id,
    input: DEEP,
    onBehalf: "nobody_else",
    output: Schema.Json,
  });
};

export const press = async (
  options: IssueOptions,
  pick: (action: Action) => boolean,
  inTalk = false
) => {
  const there = theIssue(options);
  there.issue.comments.push({
    body: textToAdf("As agreed"),
    created: "2026-12-08T10:00:00.000+0100",
    id: "100",
    updated: "2026-12-08T10:00:00.000+0100",
  });
  const { can, talk } = await there.read();
  const found = (inTalk ? (talk[0]?.can ?? []) : can).filter(pick);
  return { ...there, found };
};

export const named = ({ action, needs = [] }: Action) =>
  [action, ...needs.map(({ field }) => field)].join(" ");
