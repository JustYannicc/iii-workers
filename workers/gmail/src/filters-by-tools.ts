// The list tool pages through filters. It cannot say where a filter forwards mail or whether it
// excludes chats, so a write never decides what to do from this list.
import { Effect, Schema } from "effect";

import type { GmailFilter } from "./filters.ts";
import { listAnswer, gmailTools, unreadable } from "./tools.ts";

const Words = Schema.optionalKey(Schema.Array(Schema.String));
const Filter = Schema.Struct({
  action: Schema.optionalKey(
    Schema.Struct({ addLabelIds: Words, removeLabelIds: Words })
  ),
  criteria: Schema.optionalKey(
    Schema.Struct({
      containWords: Words,
      doesNotContainWords: Words,
      from: Schema.optionalKey(Schema.String),
      hasAttachment: Schema.optionalKey(Schema.Boolean),
      query: Schema.optionalKey(Schema.String),
      size: Schema.optionalKey(Schema.Int),
      sizeComparison: Schema.optionalKey(
        Schema.Literals(["SIZE_COMPARISON_UNSPECIFIED", "LARGER", "SMALLER"])
      ),
      subject: Schema.optionalKey(Schema.String),
      to: Schema.optionalKey(Schema.String),
    })
  ),
  id: Schema.NonEmptyString,
});
const Filters = listAnswer({
  filters: Schema.optionalKey(Schema.Array(Filter)),
  nextPageToken: Schema.optionalKey(Schema.String),
});

// Google describes these as plain keywords matched with OR. Quoting keeps operators literal.
const anyOf = (words: readonly string[]) =>
  words.map((word) => `"${word}"`).join(" OR ");

const asFilter = (filter: typeof Filter.Type) => {
  const {
    containWords = [],
    doesNotContainWords = [],
    query,
    sizeComparison,
    ...rest
  } = filter.criteria ?? {};
  const words = [...containWords, ...doesNotContainWords];
  if (
    (query !== undefined && words.length > 0) ||
    words.some((word) => word === "" || /["\\\r\n]/u.test(word))
  ) {
    return Effect.fail(
      unreadable(
        "Gmail gave filter words that cannot be written as a search. Check the filter in Gmail."
      )
    );
  }
  const comparison =
    sizeComparison === "SIZE_COMPARISON_UNSPECIFIED"
      ? undefined
      : sizeComparison?.toLowerCase();
  return Effect.succeed<GmailFilter>({
    ...filter,
    criteria: {
      ...rest,
      ...(query !== undefined && { query }),
      ...(comparison !== undefined && { sizeComparison: comparison }),
      ...(containWords.length > 0 && { query: anyOf(containWords) }),
      ...(doesNotContainWords.length > 0 && {
        negatedQuery: anyOf(doesNotContainWords),
      }),
    },
  });
};

export const filtersByTools = (account: string | undefined) =>
  Effect.gen(function* list() {
    const filters: GmailFilter[] = [];
    let pageToken = "";
    const seen = new Set<string>();
    // There is no continuation in the worker's answer. Never return just the first pages.
    do {
      if (seen.has(pageToken) || seen.size >= 100) {
        return yield* unreadable("Gmail did not finish listing filters.");
      }
      seen.add(pageToken);
      const page = yield* gmailTools.callTool(
        "list_filters",
        {
          account,
          arguments: { pageSize: 50, ...(pageToken !== "" && { pageToken }) },
        },
        Filters
      );
      filters.push(...(yield* Effect.all((page.filters ?? []).map(asFilter))));
      pageToken = page.nextPageToken ?? "";
    } while (pageToken !== "");
    return filters;
  });
