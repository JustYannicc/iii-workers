// Every generated function named in a worker's skill, grouped by the area Atlassian files it
// under, in a fixed number of lines: an agent reading the skill sees what exists and where, and
// finds a function's arguments in its contract. scripts/catalog.ts writes the block into
// skills/SKILL.md between the markers; each worker's test checks it is current. One that Atlassian
// takes away is marked there: an agent chooses by this list, before it reads a description.
import type { OperationTable } from "./api.ts";
import { deprecationOf } from "./deprecated.ts";

export const CATALOG_START =
  "<!-- generated: every Atlassian operation, by area -->";
export const CATALOG_END = "<!-- end generated -->";

/** The catalog lines for `tables`, at most `lines` of them. */
export const catalogLines = (
  tables: readonly OperationTable[],
  lines: number
): string[] => {
  const areas: { title: string; ids: string[] }[] = [];
  for (const table of tables) {
    const byTag = new Map<string, string[]>();
    for (const operation of table.operations) {
      const ids = byTag.get(operation.tag) ?? [];
      const goes = deprecationOf(table, operation) !== undefined;
      ids.push(
        `\`${table.worker}::${table.segment}::${operation.name}\`${goes ? " (deprecated)" : ""}`
      );
      byTag.set(operation.tag, ids);
    }
    for (const [tag, ids] of [...byTag].toSorted(([a], [b]) =>
      a.localeCompare(b)
    )) {
      areas.push({ ids: ids.toSorted(), title: `${table.segment} ${tag}` });
    }
  }
  const total = areas.reduce((sum, area) => sum + area.ids.length, 0);
  const perLine = Math.max(1, Math.ceil(total / Math.max(1, lines)));
  const out: { titles: string[]; ids: string[] }[] = [];
  for (const area of areas) {
    const last = out.at(-1);
    if (last === undefined || last.ids.length + area.ids.length > perLine) {
      out.push({ ids: [...area.ids], titles: [area.title] });
    } else {
      last.ids.push(...area.ids);
      last.titles.push(area.title);
    }
  }
  return out.map(
    (line) => `- ${line.titles.join("; ")}: ${line.ids.join(", ")}`
  );
};

/** The block as it stands between the markers in a skill. */
export const catalogBlock = (
  tables: readonly OperationTable[],
  lines: number
) => [CATALOG_START, ...catalogLines(tables, lines), CATALOG_END].join("\n");

/** `skill` with its block replaced by the current one; unchanged when it has no markers. */
export const withCatalog = (
  skill: string,
  tables: readonly OperationTable[],
  lines: number
) => {
  const start = skill.indexOf(CATALOG_START);
  const end = skill.indexOf(CATALOG_END);
  if (start === -1 || end === -1) {
    return skill;
  }
  return `${skill.slice(0, start)}${catalogBlock(tables, lines)}${skill.slice(end + CATALOG_END.length)}`;
};
