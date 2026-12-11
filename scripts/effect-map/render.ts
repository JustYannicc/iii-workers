// The matrix as docs/effect-on-iii.md shows it: one table per area and a counts block, each
// between its own markers. Everything outside the markers is the document's own prose.
import { STATUSES } from "./types.ts";
import type { Area, Evidence, Packages, Placement, Status } from "./types.ts";

/** Everything the matrix is made of. */
export interface MapData {
  readonly areas: readonly Area[];
  readonly placements: readonly Placement[];
  readonly packages: Packages;
}

export const STATUS_TEXT: Readonly<Record<Status, string>> = {
  adapter: "adapter built",
  designed: "designed",
  "does-not-fit": "does not fit",
  works: "works as is",
};

export const COUNTS = "counts";
export const marker = (name: string) => `<!-- pnpm effect-map: ${name} -->`;
export const END = marker("end");

const HEADER = [
  "| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |",
  "| --- | --- | --- | --- | --- | --- |",
].join("\n");

/** A repository path as the document's legend writes it: package folders dropped. */
export const shortPath = (file: string): string => {
  if (file.startsWith("packages/iii-effect-adapters/")) {
    return file.slice("packages/iii-effect-adapters/".length);
  }
  return file.startsWith("packages/") ? file.slice("packages/".length) : file;
};

const cell = (markdown: string) =>
  markdown.replaceAll("\n", " ").replaceAll(/(?<!\\)\|/gu, String.raw`\|`);

const paths = (files: readonly string[]) =>
  files.map((file) => `\`${shortPath(file)}\``).join(", ");

const sentence = (text: string) => text.trim().replace(/\.$/u, "");

/** True when a row says how we know, other than the old cell it was converted from. */
export const hasStructured = (evidence: Evidence) =>
  (evidence.engine?.length ?? 0) > 0 ||
  (evidence.test?.length ?? 0) > 0 ||
  (evidence.source?.length ?? 0) > 0 ||
  (evidence.unverified?.trim() ?? "") !== "";

/** True when nothing ran it: no engine script and no test. */
export const isUnverified = (evidence: Evidence) =>
  (evidence.engine?.length ?? 0) === 0 && (evidence.test?.length ?? 0) === 0;

const listed = (label: string, files: readonly string[] = []) =>
  files.length > 0 ? [`${label}: ${paths(files)}`] : [];

const said = (text = "", label = "") =>
  text.trim() === "" ? [] : [`${label}${sentence(text)}`];

/** "engine: `x`, `y`. test: `z`. source: …. unverified: …", then the note. */
export const renderEvidence = (evidence: Evidence): string => {
  const parts = [
    ...listed("engine", evidence.engine),
    ...listed("test", evidence.test),
    ...listed("source", evidence.source),
    ...said(evidence.unverified, "unverified: "),
    ...said(evidence.note),
  ];
  return parts.join(". ");
};

export const renderArea = (area: Area): string =>
  [
    HEADER,
    ...area.rows.map((row) => {
      const cells = [
        row.capability,
        row.onIii,
        row.backedBy,
        row.adapter,
        `**${STATUS_TEXT[row.status]}**`,
        renderEvidence(row.evidence),
      ].map(cell);
      return `| ${cells.join(" | ")} |`;
    }),
  ].join("\n");

/** How many modules land on rows of each status or in one process, and how the rows stand. */
export const renderCounts = (data: MapData): string => {
  const rows = data.areas.flatMap((area) => area.rows);
  const statusOf = new Map(rows.map((row) => [row.id, row.status]));
  const known = new Set(
    Object.values(data.packages).flatMap((entry) => entry.modules)
  );
  // A module counts once, where its first placement puts it; the check refuses the rest.
  const landed = new Map<string, Status | "in-process">();
  for (const placement of data.placements) {
    const where =
      "row" in placement ? statusOf.get(placement.row) : "in-process";
    for (const name of placement.modules) {
      if (where !== undefined && known.has(name) && !landed.has(name)) {
        landed.set(name, where);
      }
    }
  }
  const modulesAt = (where: Status | "in-process") =>
    [...landed.values()].filter((each) => each === where).length;
  const lines = [
    "| | Modules | Rows |",
    "| --- | --- | --- |",
    ...STATUSES.map(
      (status) =>
        `| **${STATUS_TEXT[status]}** | ${modulesAt(status)} | ${rows.filter((row) => row.status === status).length} |`
    ),
    `| in one process, on no row | ${modulesAt("in-process")} | |`,
    `| not placed | ${known.size - landed.size} | |`,
    `| unverified: no \`engine\` or \`test\` evidence | | ${rows.filter((row) => isUnverified(row.evidence)).length} |`,
    `| total | ${known.size} | ${rows.length} |`,
  ];
  return lines.join("\n");
};

/** Every generated block, by marker name: the counts, then each area by its title. */
export const blocks = (data: MapData): ReadonlyMap<string, string> =>
  new Map([
    [COUNTS, renderCounts(data)],
    ...data.areas.map((area) => [area.title, renderArea(area)] as const),
  ]);

export interface Spliced {
  readonly text: string;
  /** Markers that are missing, unclosed or name no block; each line says its fix. */
  readonly problems: readonly string[];
}

const MARKER = /<!-- pnpm effect-map: (?<name>.+?) -->/gu;

/** The document with each block written between its markers, and what could not be. */
export const splice = (
  document: string,
  generated: ReadonlyMap<string, string>
): Spliced => {
  const problems: string[] = [];
  let text = document;
  for (const [name, content] of generated) {
    const start = text.indexOf(marker(name));
    if (start === -1) {
      problems.push(
        `docs/effect-on-iii.md has no ${marker(name)}. Fix: put it and ${END} where the ${name === COUNTS ? "counts" : `"${name}" table`} goes, then run pnpm effect-map`
      );
      continue;
    }
    const after = start + marker(name).length;
    const end = text.indexOf(END, after);
    const next = text.slice(after).search(MARKER);
    if (end === -1 || (next !== -1 && after + next < end)) {
      problems.push(
        `docs/effect-on-iii.md opens ${marker(name)} and does not close it. Fix: put ${END} after its table`
      );
      continue;
    }
    text = `${text.slice(0, after)}\n\n${content}\n\n${text.slice(end)}`;
  }
  for (const match of document.matchAll(MARKER)) {
    const name = match.groups?.name ?? "";
    if (name !== "end" && !generated.has(name)) {
      problems.push(
        `docs/effect-on-iii.md has ${marker(name)}, and no area has that title. Fix: rename the marker to an area's title or remove its block`
      );
    }
  }
  return { problems, text };
};
