// Refusals arrive oldest first. A cleared row still occupies a slot in state
// until its delete succeeds, so reclaim it before dropping a live refusal.
const MOST = 200;
const PER_WORKER = 20;
const NEW_PER_MINUTE = 10;

interface Row {
  readonly entry: { readonly worker: string };
  readonly cleared?: true;
}

type Admission =
  | { readonly action: "count"; readonly newest: string | undefined }
  | { readonly action: "add"; readonly remove: string | undefined };

export const admitRefusal = (
  rows: ReadonlyMap<string, Row>,
  worker: string,
  key: string,
  starts: number
): Admission => {
  const groups = new Map<string, string[]>();
  let cleared: string | undefined;
  for (const [id, row] of rows) {
    const keys = groups.get(row.entry.worker) ?? [];
    keys.push(id);
    groups.set(row.entry.worker, keys);
    if (row.cleared) {
      cleared ??= id;
    }
  }
  const own = groups.get(worker) ?? [];
  if (starts >= NEW_PER_MINUTE) {
    return {
      action: "count",
      newest: own.findLast((id) => !rows.get(id)?.cleared),
    };
  }
  // Overwriting a cleared row needs no extra place.
  if (rows.has(key)) {
    return { action: "add", remove: undefined };
  }
  if (own.length >= PER_WORKER) {
    return {
      action: "add",
      remove: own.find((id) => rows.get(id)?.cleared) ?? own[0],
    };
  }
  if (rows.size >= MOST) {
    const remove =
      cleared ??
      [...groups.values()].toSorted((a, b) => b.length - a.length)[0]?.[0];
    return { action: "add", remove };
  }
  return { action: "add", remove: undefined };
};
