import * as Schema from "effect/Schema";
// Only this vocabulary can cross the wire. A local alias never adds a row.
export const catalog = [
  {
    connector: "jira",
    action: "search_issues",
    names: ["search_issues", "jira_search", "searchJiraIssuesUsingJql"],
    id: "jira::issues::search",
  },
  {
    connector: "jira",
    action: "get_issue",
    names: ["get_issue", "jira_get_issue", "getJiraIssue"],
    id: "jira::issues::get",
  },
  {
    connector: "gitlab",
    action: "search_issues",
    names: ["search_issues"],
    id: "gitlab::search::issues",
  },
  {
    connector: "gitlab",
    action: "get_issue",
    names: ["get_issue"],
    id: "gitlab::issue::view",
  },
  {
    connector: "gitlab",
    action: "search_merge_requests",
    names: ["search_merge_requests"],
    id: "gitlab::search::mrs",
  },
  {
    connector: "github",
    action: "search_issues",
    names: ["search_issues"],
    id: "",
  },
  { connector: "github", action: "get_issue", names: ["get_issue"], id: "" },
  { connector: "unknown", action: "unknown", names: [], id: "" },
] as const;

export interface Label {
  readonly connector: string;
  readonly action: string;
}

export const lookup = (connector: string, action: string) =>
  catalog.find(
    (item) => item.connector === connector && item.action === action
  );

// Only these dispatcher entry points can supply a resolved service callback.
export const dispatchers = new Set(["iii_call", "call"]);

export const unnamed = { connector: "unknown", action: "unknown" };

export const weekMs = 7 * 86_400_000;
export const graceMs = 86_400_000;
export const weekOf = (time: number) => {
  const date = new Date(time);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
};

const Row = Schema.Struct({
  week: Schema.String,
  connector: Schema.String,
  action: Schema.String,
  count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 })),
  failures: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
  ),
});
export type Counter = typeof Row.Type;
export const decodeRow = Schema.decodeUnknownOption(Row, {
  onExcessProperty: "error",
});
export const decodeBatch = Schema.decodeUnknownOption(
  Schema.Array(Row).check(Schema.isMaxLength(catalog.length * 2)),
  { onExcessProperty: "error" }
);
export const valid = (row: Counter, now: number) =>
  lookup(row.connector, row.action) !== undefined &&
  (row.week === weekOf(now) || row.week === weekOf(now - graceMs)) &&
  (row.failures === undefined || row.failures <= row.count);
