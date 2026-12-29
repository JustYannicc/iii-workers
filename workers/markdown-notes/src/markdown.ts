// What Obsidian reads out of a note besides links: its properties (the YAML front matter) and its
// tags, from the `tags` property and from #tags in the text. Pure.

const FRONT = /^---\r?\n(?<yaml>[\s\S]*?)\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/u;
const FENCE = /^\s*(?:```|~~~)/u;
const INLINE_CODE = /`[^`\n]*`/gu;
// A tag starts after a space or the line's start, has a letter or _ somewhere, and may nest (a/b).
const TAG = /(?:^|\s)#(?<tag>[\p{L}\p{N}_/-]*[\p{L}_][\p{L}\p{N}_/-]*)/gu;

/** The front matter's YAML, empty when the note has none. */
export const propertiesOf = (text: string) =>
  FRONT.exec(text)?.groups?.yaml ?? "";

const clean = (tag: string) =>
  tag
    .trim()
    .replace(/^#/u, "")
    .replaceAll(/^["']|["']$/gu, "");

/** Tags in the `tags` (or `tag`) property: a YAML list, block or inline, or a single value. */
const propertyTags = (yaml: string): string[] => {
  const lines = yaml.split(/\r?\n/u);
  const found: string[] = [];
  for (const [index, line] of lines.entries()) {
    const key = /^tags?:\s*(?<rest>.*)$/u.exec(line);
    if (key === null) {
      continue;
    }
    const rest = key.groups?.rest?.trim() ?? "";
    if (rest.startsWith("[")) {
      found.push(...rest.replaceAll(/^\[|\]$/gu, "").split(","));
    } else if (rest === "") {
      for (const item of lines.slice(index + 1)) {
        const entry = /^\s*-\s*(?<tag>.+)$/u.exec(item);
        if (entry === null) {
          break;
        }
        found.push(entry.groups?.tag ?? "");
      }
    } else {
      found.push(...rest.split(/[,\s]+/u));
    }
  }
  return found.map(clean).filter((tag) => tag !== "");
};

/** Every tag of a note, each once, without #, in the order first seen. */
export const tagsOf = (text: string): string[] => {
  const yaml = propertiesOf(text);
  const body =
    yaml === "" ? text : text.slice((FRONT.exec(text)?.[0] ?? "").length);
  const found = propertyTags(yaml);
  let fenced = false;
  for (const raw of body.split("\n")) {
    if (FENCE.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) {
      for (const match of raw.replaceAll(INLINE_CODE, "").matchAll(TAG)) {
        found.push(match.groups?.tag ?? "");
      }
    }
  }
  return [...new Set(found.filter((tag) => tag !== ""))];
};

/** Whether a note with these tags has `wanted` or a tag nested under it (project matches project/a). */
export const hasTag = (tags: readonly string[], wanted: string) => {
  const target = wanted.toLowerCase();
  return tags.some((tag) => {
    const lower = tag.toLowerCase();
    return lower === target || lower.startsWith(`${target}/`);
  });
};
