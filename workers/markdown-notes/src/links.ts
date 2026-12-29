// Links between notes, as Obsidian reads them: [[Name]], [[Folder/Name|label]], [[Name#heading]],
// embeds ![[Name]], and Markdown links [label](Folder/Name.md). Pure: text and paths in, paths out.
import nodePath from "node:path";

export interface Link {
  /** The target as written, without heading, block or label. */
  readonly target: string;
  /** Line number, from 1. */
  readonly line: number;
  /** A Markdown link (relative to the note's folder) rather than a [[link]]. */
  readonly markdown: boolean;
}

const WIKI =
  /\[\[(?<target>[^\]|#^\n]*)(?:[#^][^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/gu;
const MARKDOWN = /\[[^\]\n]*\]\(<?(?<href>[^)>\s]+)>?(?:\s+"[^"]*")?\)/gu;
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;
const FENCE = /^\s*(?:```|~~~)/u;
const INLINE_CODE = /`[^`\n]*`/gu;

const decode = (target: string): string => {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
};

const ATTACHMENT = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".bmp",
  ".svg",
  ".webp",
  ".avif",
  ".heic",
  ".pdf",
  ".mp3",
  ".wav",
  ".m4a",
  ".ogg",
  ".flac",
  ".webm",
  ".mp4",
  ".mov",
  ".mkv",
  ".canvas",
  ".base",
  ".excalidraw",
  ".csv",
  ".json",
  ".txt",
  ".zip",
]);

const withExtension = (target: string): string | undefined => {
  const extension = nodePath.posix.extname(target).toLowerCase();
  if (extension === ".md") {
    return target;
  }
  // A link to an attachment (image, PDF) is not a link to a note. Other dots ("v1.2 plan") are
  // part of a note's name.
  return ATTACHMENT.has(extension) ? undefined : `${target}.md`;
};

/** Every link to a note in a note's text, skipping code blocks, inline code and attachments. */
export const linksIn = (text: string): Link[] => {
  const links: Link[] = [];
  let fenced = false;
  for (const [index, raw] of text.split("\n").entries()) {
    if (FENCE.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      continue;
    }
    const line = raw.replaceAll(INLINE_CODE, "");
    for (const match of line.matchAll(WIKI)) {
      const target = (match.groups?.target ?? "").trim();
      if (target !== "" && withExtension(target) !== undefined) {
        links.push({ line: index + 1, markdown: false, target });
      }
    }
    for (const match of line.matchAll(MARKDOWN)) {
      const href = (match.groups?.href ?? "").split("#")[0] ?? "";
      if (
        href !== "" &&
        !SCHEME.test(href) &&
        withExtension(href) !== undefined
      ) {
        links.push({ line: index + 1, markdown: true, target: decode(href) });
      }
    }
  }
  return links;
};

/**
 * A path as compared: Unicode NFC (macOS may store NFD) and lowercase (most disks ignore case),
 * composed again after lowercasing (`J̌` lowercases to a pair that composes to `ǰ`), so comparing a
 * compared path again changes nothing. The device plugin compares paths the same way.
 */
export const same = (path: string) =>
  path.normalize("NFC").toLowerCase().normalize("NFC");

/** `[[Plan#Goals|the plan]]` and `Plan#Goals` as the name they link to, `Plan`. */
export const linkName = (given: string) =>
  given
    .trim()
    .replace(/^!?\[\[/u, "")
    .replace(/\]\]$/u, "")
    .split("|")[0]
    ?.split(/[#^]/u)[0] ?? "";

/** The note paths of a folder, indexed the way links are resolved. */
export interface NoteIndex {
  /** The note at exactly this path, compared as the disk would, as it is spelled on disk. */
  readonly exact: (path: string) => string | undefined;
  readonly resolve: (
    link: Pick<Link, "markdown" | "target">,
    from: string
  ) => string | undefined;
}

export const indexNotes = (paths: readonly string[]): NoteIndex => {
  const byPath = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const path of paths) {
    byPath.set(same(path), path);
    const name = same(nodePath.posix.basename(path));
    byName.set(name, [...(byName.get(name) ?? []), path]);
  }
  const exact = (path: string) =>
    byPath.get(same(nodePath.posix.normalize(path)));
  return {
    exact,
    resolve: ({ markdown, target }, from) => {
      const file = withExtension(target.replace(/^\/+/u, ""));
      if (file === undefined) {
        return file;
      }
      const relative = markdown
        ? exact(nodePath.posix.join(nodePath.posix.dirname(from), file))
        : undefined;
      const found = relative ?? exact(file);
      if (found !== undefined) {
        return found;
      }
      // Obsidian's shortest-path rule: a name, or a partial path, matches every note ending in it;
      // the one in the linking note's folder wins, then the shortest path, then the first by name.
      const wanted = same(file);
      const candidates = (
        byName.get(nodePath.posix.basename(wanted)) ?? []
      ).filter(
        (path) => same(path) === wanted || same(path).endsWith(`/${wanted}`)
      );
      const here = nodePath.posix.dirname(from);
      return candidates.toSorted(
        (a, b) =>
          Number(nodePath.posix.dirname(b) === here) -
            Number(nodePath.posix.dirname(a) === here) ||
          a.split("/").length - b.split("/").length ||
          a.localeCompare(b)
      )[0];
    },
  };
};
