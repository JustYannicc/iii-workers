// Pieces of SBB's answers more than one read has. A field SBB may have nothing for is null there;
// one that is missing, or something else, fails the read.
import { Schema } from "effect";

import { When } from "./contracts/shared.ts";

export const Period = Schema.Struct({
  from: Schema.NullOr(When),
  to: Schema.NullOr(When),
});

export const Named = Schema.Struct({
  firstName: Schema.NullOr(Schema.String),
  lastName: Schema.NullOr(Schema.String),
});

/** What is there of some parts, joined; empty when none is. */
export const joined = (
  parts: readonly (string | null)[],
  between: string
): string =>
  parts
    .flatMap((part) => {
      const text = part?.trim() ?? "";
      return text === "" ? [] : [text];
    })
    .join(between);

export const nameOf = ({ firstName, lastName }: typeof Named.Type) =>
  joined([firstName, lastName], " ");

const CLASSES = new Map<string | null, "first" | "second">([
  ["FIRST", "first"],
  ["FIRST_CLASS", "first"],
  ["SECOND", "second"],
  ["SECOND_CLASS", "second"],
]);

/** The class in either of SBB's spellings; like the site's page, none for anything else. */
export const classOf = (given: string | null) => CLASSES.get(given) ?? null;
