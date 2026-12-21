// The ordinary Gateway bundle cannot import the collector. Keep this list in
// wire order so a repeated, reordered or unfamiliar action fails the read.
import * as Schema from "effect/Schema";

export const toolActionPairs = Object.freeze([
  "github/get_issue",
  "github/search_issues",
  "gitlab/get_issue",
  "gitlab/search_issues",
  "gitlab/search_merge_requests",
  "jira/get_issue",
  "jira/search_issues",
  "unknown/unknown",
]);
const count = Schema.NullOr(Schema.Int);
const week = Schema.Struct({
  week: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  count,
  failures: count,
  recognized: count,
  actions: Schema.Array(
    Schema.Struct({
      connector: Schema.String,
      action: Schema.String,
      count: Schema.Int,
      failures: count,
    })
  ).check(Schema.isMaxLength(toolActionPairs.length)),
});

// Check consistency only. Ledger owns the clock and the collector alone
// can verify distinct callers. Never fill gaps or publish computed totals.
const consistent = (row: typeof week.Type) => {
  if (row.actions.length === 0) {
    return (
      row.count === null && row.recognized === null && row.failures === null
    );
  }
  let previous = -1;
  let calls = 0;
  let recognized = 0;
  let failures = 0;
  for (const item of row.actions) {
    const index = toolActionPairs.indexOf(`${item.connector}/${item.action}`);
    if (
      index <= previous ||
      item.count < 3 ||
      (item.failures !== null &&
        (item.failures < 3 || item.count - item.failures < 3))
    ) {
      return false;
    }
    previous = index;
    calls += item.count;
    recognized += item.connector === "unknown" ? 0 : item.count;
    failures += item.failures ?? 0;
  }
  return (
    Number.isSafeInteger(calls) &&
    row.count === calls &&
    row.recognized === recognized &&
    row.failures === (failures || null)
  );
};

export const ToolsView = Schema.Struct({
  clients: Schema.Tuple([
    Schema.Literal("Codex (successes only)"),
    Schema.Literal("Claude Code (successes and reported failures)"),
  ]),
  weeks: Schema.Array(week).check(
    Schema.makeFilter(
      (weeks) =>
        weeks.length === 4 &&
        weeks.every((row, index) => {
          const date = new Date(`${row.week}T00:00:00Z`);
          const prior = weeks[index - 1];
          return (
            date.getUTCDay() === 1 &&
            date.toISOString().slice(0, 10) === row.week &&
            (!prior ||
              date.getTime() - Date.parse(prior.week) === 604_800_000) &&
            consistent(row)
          );
        })
    )
  ),
});
