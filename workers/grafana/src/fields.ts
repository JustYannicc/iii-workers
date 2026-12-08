// Reading the loosely shaped fields Grafana stores: empty strings that mean nothing, a query's text
// wherever its data source keeps it, and a folder that is "General" when it is none.

/** A string that says something; undefined for anything else, the empty string included. */
export const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

// Where data sources keep a query's text, most common first.
const TEXT_FIELDS = ["expr", "query", "rawSql", "expression", "rawQuery"];

/** A query's text, from whichever field its data source keeps it in. */
export const exprOf = (
  model: Readonly<Record<string, unknown>>
): string | undefined =>
  TEXT_FIELDS.map((field) => text(model[field])).find(
    (found) => found !== undefined
  );

/**
 * A dashboard's folder, or none for one at the top: Grafana puts those in "General", whose uid is
 * empty, and search leaves its uid out.
 */
export const folderOf = (
  title: string | undefined,
  uid: string | undefined
): { readonly folder?: { readonly title: string; readonly uid: string } } => {
  const named = text(title);
  const id = text(uid);
  return named === undefined || id === undefined
    ? {}
    : { folder: { title: named, uid: id } };
};
