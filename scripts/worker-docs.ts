// The rules for what a worker says about itself: its skill and its README, the registry page.
import { parse } from "yaml";

import { isRecord, text } from "./worker-shape.ts";
import type { Registered } from "./worker-shape.ts";

/** The H2 headings of a markdown text, outside code blocks, with the lines under each. */
export const sections = (markdown: string): Map<string, string> => {
  const found = new Map<string, string>();
  let current: string | undefined;
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("```")) {
      fenced = !fenced;
    }
    if (!fenced && line.startsWith("## ")) {
      current = line.slice(3).trim();
      found.set(current, "");
    } else if (current !== undefined) {
      found.set(current, `${found.get(current)}${line}\n`);
    }
  }
  return found;
};

const SKILL_SECTIONS = ["When to Use", "Boundaries", "Functions"];
const OBSERVING = "Observing events";
const MOST_SKILL_LINES = 120;

/** `skills/SKILL.md`, as iii's DOCUMENTATION_GUIDELINES.md lays it out. */
export const skillProblems = (
  skill: string,
  name: string,
  registered: readonly Registered[]
): string[] => {
  const problems: string[] = [];
  const front = /^---\n(?<yaml>[\s\S]*?)\n---\n/u.exec(skill);
  const yaml = front?.groups?.yaml;
  const meta: unknown = yaml === undefined ? undefined : parse(yaml);
  if (!isRecord(meta)) {
    return [
      "skills/SKILL.md has no front matter. Fix: start it with --- / name: <worker> / description: <when to use it> / ---",
    ];
  }
  if (meta.name !== name) {
    problems.push(
      `skills/SKILL.md name is not ${name}. Fix: \`name: ${name}\` in its front matter`
    );
  }
  if (text(meta.description) === "") {
    problems.push(
      "skills/SKILL.md has no description. Fix: a `description:` saying what the worker solves and when to reach for it"
    );
  }
  const body = skill.slice(front?.[0].length ?? 0);
  if (!body.trimStart().startsWith(`# ${name}\n`)) {
    problems.push(
      `skills/SKILL.md does not start with # ${name}. Fix: make that its first heading`
    );
  }
  const found = sections(body);
  const events = registered.some((fn) => fn.private);
  const wanted = events ? [...SKILL_SECTIONS, OBSERVING] : SKILL_SECTIONS;
  const headings = [...found.keys()];
  if (headings.join("|") !== wanted.join("|")) {
    problems.push(
      `skills/SKILL.md sections are ${headings.join(", ")}. Fix: exactly ${wanted.map((heading) => `## ${heading}`).join(", ")}, in that order (iii's recommended layout; Observing events only when the worker hosts an event)`
    );
  }
  const listed = found.get("Functions") ?? "";
  for (const fn of registered) {
    if (!fn.hidden && !listed.includes(`\`${fn.id}\``)) {
      problems.push(
        `skills/SKILL.md Functions does not list ${fn.id}. Fix: add a line "- ${fn.id} — what it is for" (the id in backticks) under ## Functions`
      );
    }
  }
  if (skill.split("\n").length > MOST_SKILL_LINES) {
    problems.push(
      `skills/SKILL.md is over ${MOST_SKILL_LINES} lines. Fix: cut it to when and why; argument details belong in the contracts' descriptions`
    );
  }
  if (/^```json/mu.test(skill)) {
    problems.push(
      "skills/SKILL.md has a JSON block. Fix: remove it; schemas belong to the contracts"
    );
  }
  return problems;
};

/** Ids in backticks under one of the worker's prefixes that it does not register. */
export const unknownIds = (
  file: string,
  markdown: string,
  prefixes: readonly string[],
  registered: readonly Registered[]
): string[] => {
  const ids = new Set(registered.map((fn) => fn.id));
  const problems: string[] = [];
  for (const match of markdown.matchAll(
    /`(?<id>[a-z0-9-]+::[a-z0-9:_-]+)`/gu
  )) {
    const id = match.groups?.id ?? "";
    if (
      prefixes.some((prefix) => id.startsWith(`${prefix}::`)) &&
      !ids.has(id)
    ) {
      problems.push(
        `${file} names ${id}, which the worker does not register. Fix: correct the id or remove the mention`
      );
    }
  }
  return [...new Set(problems)];
};

// iii's README contract (iii-hq/workers worker-readme.md): Install, then a quickstart (named
// Quickstart or something more specific), then Configuration; a long page may put a table of
// contents first.
const CONTENTS = "Table of contents";
// A link out of the worker's folder 404s on the registry page; one inside it is iii's own usage.
const ESCAPING_LINK = /\]\((?<target>(?:\.\.\/|\/)[^)]*)\)/gu;

/** The text outside fenced blocks and inline code, where a `](` is a link. */
const prose = (markdown: string) =>
  markdown.replaceAll(/^```[\s\S]*?^```/gmu, "").replaceAll(/`[^`\n]*`/gu, "");

const pageProblems = (readme: string, name: string): string[] => {
  const problems: string[] = [];
  const headings = [...sections(readme).keys()].filter(
    (heading) => heading !== CONTENTS
  );
  const [install, quickstart, configuration] = headings;
  if (
    install !== "Install" ||
    quickstart === undefined ||
    quickstart === "Configuration" ||
    configuration !== "Configuration"
  ) {
    problems.push(
      `README.md's first sections are ${headings.slice(0, 3).join(", ")}; a registry page starts with Install, a quickstart, Configuration (iii's worker-readme.md). Fix: after the title and one paragraph, put these three sections first, in this order, as workers/greeter/README.md does: ## Install (a sh block: iii call compose::add worker=${name}, plus the workers of this repository it needs), ## Quickstart or a more specific name (one to three iii call examples with their results), ## Configuration (its settings, or "No settings." and how accounts connect). Keep every other section after them`
    );
  }
  const installs = (sections(readme).get("Install") ?? "")
    .split("\n")
    .filter((line) => line.trim().startsWith("iii call compose::add "));
  if (
    !installs.some((line) =>
      line.trim().split(/\s+/u).includes(`worker=${name}`)
    )
  ) {
    problems.push(
      `README.md Install does not say iii call compose::add worker=${name}. Fix: that command in a sh block under ## Install, with the workers it needs as more worker= arguments`
    );
  }
  for (const match of prose(readme).matchAll(ESCAPING_LINK)) {
    problems.push(
      `README.md links to ${match.groups?.target ?? ""}, outside the worker's folder, which 404s on the registry. Fix: link to https://github.com/JustYannicc/iii-workers/tree/main/… instead`
    );
  }
  return problems;
};

/** README.md, the worker's page on the registry. */
export const readmeProblems = (readme: string, name: string): string[] => {
  const title = readme.startsWith(`# ${name}\n`)
    ? []
    : [
        `README.md does not start with # ${name}. Fix: make that its first line`,
      ];
  return [...title, ...pageProblems(readme, name)];
};
