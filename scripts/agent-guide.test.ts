import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const GUIDE = "AGENTS.md";
const HERE = "https://github.com/JustYannicc/iii-workers/blob/main/";

// Every agent loads the guide on every start, and a client may cut a long one off without a word.
const MOST_BYTES = 16_000;

/** A Markdown file without its code blocks, whose `#` lines and links are not the page's own. */
const read = (file: string) =>
  readFileSync(path.join(root, file), "utf-8").replaceAll(
    /^```.*?^```$/gmsu,
    ""
  );

/** A heading's anchor as GitHub makes it, the second of a name ending in `-1`. */
const anchorsIn = (file: string) => {
  const seen = new Map<string, number>();
  return [...read(file).matchAll(/^#+ (?<title>.+)$/gmu)].map((heading) => {
    const anchor = (heading.groups?.title ?? "")
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replaceAll(/\s/gu, "-");
    const before = seen.get(anchor) ?? 0;
    seen.set(anchor, before + 1);
    return before === 0 ? anchor : `${anchor}-${before}`;
  });
};

/** A page's links into this repository, each with the file it names from the root. */
const linksOf = (file: string) =>
  [
    ...read(file).matchAll(/\]\(<?(?<target>[^)\s>]+)>?(?:\s+"[^"]*")?\)/gu),
  ].flatMap((link) => {
    const target = link.groups?.target ?? "";
    const [to = "", anchor] = target.replace(HERE, "").split("#");
    if (/^[a-z][a-z+.-]*:/u.test(to)) {
      return [];
    }
    const from = target.startsWith(HERE) ? "" : path.dirname(file);
    return [{ anchor, target, to: to === "" ? file : path.join(from, to) }];
  });

const leadsNowhere = (link: {
  readonly anchor: string | undefined;
  readonly to: string;
}) =>
  !existsSync(path.join(root, link.to)) ||
  (link.anchor !== undefined &&
    link.to.endsWith(".md") &&
    !anchorsIn(link.to).includes(link.anchor));

/** The pages under docs/ the guide sends an agent to. */
const pages = [
  ...new Set(
    linksOf(GUIDE).flatMap(({ to }) =>
      to.startsWith("docs/") && to.endsWith(".md") ? [to] : []
    )
  ),
].toSorted();

const documents = globSync(
  ["*.md", "docs/**/*.md", "{packages,workers}/*/*.md"],
  { cwd: root }
).toSorted();

test("the guide every agent loads stays short", () => {
  const bytes = readFileSync(path.join(root, GUIDE)).byteLength;
  assert.ok(
    bytes <= MOST_BYTES,
    `AGENTS.md has ${bytes} bytes, more than ${MOST_BYTES}. Fix: move what only some changes need to the page of its subject, and name that page under "Read first".`
  );
});

test("the guide sends an agent to the pages its rules moved to", () => {
  for (const page of [
    "docs/acting-for-a-person.md",
    "docs/check-worker.md",
    "docs/checks.md",
    "docs/console-pages.md",
    "docs/landing.md",
    "docs/worker-conventions.md",
  ]) {
    assert.ok(pages.includes(page), `AGENTS.md names no ${page}`);
  }
});

test("every link of the guide leads somewhere, and every link to it or its pages", () => {
  const held = new Set([GUIDE, ...pages]);
  const broken = documents.flatMap((file) =>
    linksOf(file).flatMap((link) =>
      (file === GUIDE || held.has(link.to)) && leadsNowhere(link)
        ? [`${file}: ${link.target}`]
        : []
    )
  );
  assert.deepEqual(broken, []);
});

test.each(pages)("every link in %s leads somewhere", (page) => {
  assert.deepEqual(
    linksOf(page).flatMap((link) => (leadsNowhere(link) ? [link.target] : [])),
    []
  );
});
