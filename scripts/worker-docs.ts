// The rules for what a worker says about itself: its skill and its README, the registry page.
import { parse } from "yaml";

import { isOwnId } from "./stock-workers.ts";
import { TEMPLATES } from "./templates.ts";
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

// A function id in backticks, as the docs write them.
const FUNCTION_ID = /`(?<id>[a-z0-9-]+::[a-z0-9:_-]+)`/gu;

/** Ids in backticks under one of the worker's prefixes that it does not register. */
export const unknownIds = (
  file: string,
  markdown: string,
  prefixes: readonly string[],
  registered: readonly Registered[]
): string[] => {
  const ids = new Set(registered.map((fn) => fn.id));
  const problems: string[] = [];
  for (const match of markdown.matchAll(FUNCTION_ID)) {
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
// contents first. Install may use the registry name or pack and start a local source bundle.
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
      `README.md's first sections are ${headings.slice(0, 3).join(", ")}; a registry page starts with Install, a quickstart, Configuration (iii's worker-readme.md). Fix: after the title and one paragraph, put these three sections first, in this order, as workers/greeter/README.md does: ## Install (a sh block that packs and starts the local bundle with its dependencies, or iii call compose::add worker=${name} for a published worker), ## Quickstart or a more specific name (one to three iii call examples with their results), ## Configuration (its settings, or "No settings." and how accounts connect). Keep every other section after them`
    );
  }
  const installs = (sections(readme).get("Install") ?? "")
    .split("\n")
    .map((line) => line.trim());
  const hasRegistryInstall =
    !TEMPLATES.includes(name) &&
    installs.some(
      (line) =>
        line.startsWith("iii call compose::add ") &&
        line.split(/\s+/u).includes(`worker=${name}`)
    );
  const hasPackedSourceInstall =
    installs.some((line) => line.includes(`$(pnpm pack-worker ${name})`)) &&
    installs.some(
      (line) =>
        line.startsWith("tar -xzf ") && line.endsWith(`-C "$dir/${name}"`)
    ) &&
    installs.some(
      (line) =>
        line.startsWith("pnpm engine --with ") &&
        line.includes(`"$dir/${name}"`)
    );
  if (!hasRegistryInstall && !hasPackedSourceInstall) {
    problems.push(
      `README.md Install does not add ${name}. Fix: use iii call compose::add worker=${name} for a published package, or pack it and start the bundle with pnpm engine --with`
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

const EVENTS = "Events";
/** An event's id, as iii names them: the last part starts with `on-`. */
export const isEventId = (id: string) =>
  (id.split("::").at(-1) ?? "").startsWith("on-");

/**
 * A worker's own events, called with `call` anywhere in its source: an event is raised with
 * `raise` from iii-effect, which always goes through the engine. A plain `call` of a function the
 * worker hosts runs it in-process, and its observers are fed from a buffer lost if the worker
 * stops right after the answer.
 */
export const raiseProblems = (
  events: readonly { readonly exported: string; readonly id: string }[],
  files: readonly { readonly file: string; readonly text: string }[]
) => [
  ...events.flatMap(({ exported, id }) => {
    // By its binding (`call(onChanged, …)`, `call(contracts.onChanged, …)`) or by its id as a
    // string (`call("<worker>::on-changed", …)`). Text matching: an alias of the binding
    // (`const e = onChanged; call(e, …)`) passes it.
    const ownId = id.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
    const called = new RegExp(
      String.raw`\bcall\(\s*(?:(?:[\w$]+\.)?${exported}\s*[,)]|["'\x60]${ownId}["'\x60])`,
      "u"
    );
    return files.flatMap((source) =>
      called.test(source.text)
        ? [
            `${source.file} raises ${id} with call(), which runs it in this process. Fix: raise(${exported}, …) from iii-effect, through the engine (node scripts/raise-events.ts does it)`,
          ]
        : []
    );
  }),
  // A helper of its own that raises whichever event it is given (`FunctionSpec<A, A, never>`,
  // an event's shape) with call().
  ...files.flatMap((source) =>
    [
      ...source.text.matchAll(
        /\(\s*(?<param>[\w$]+)\s*:\s*FunctionSpec<\s*(?<shape>[\w$]+)\s*,\s*\k<shape>\s*,\s*never\s*>/gu
      ),
    ].flatMap((match) => {
      const param = match.groups?.param ?? "";
      const calls = new RegExp(String.raw`\bcall\(\s*${param}\s*[,)]`, "u");
      return calls.test(source.text)
        ? [
            `${source.file} raises the event it is given (${param}) with call(), which runs it in this process. Fix: raise(${param}, …) from iii-effect, through the engine`,
          ]
        : [];
    })
  ),
];

/** Whether both of a function's schemas are objects naming at least one field. */
const hasFields = (fn: Registered) =>
  [fn.requestFormat, fn.responseFormat].every(
    (format) =>
      isRecord(format) &&
      isRecord(format.properties) &&
      Object.keys(format.properties).length > 0
  );
/**
 * README.md `## Events`: every event it names (`…::on-<what>`) is one the worker registers, private (only the
 * worker calls it, others observe it) and typed with fields, the way iii's stock events are. A
 * worker that offers events with `changes()` from iii-effect-adapters lists them there.
 */
export const eventProblems = (
  readme: string,
  name: string,
  registered: readonly Registered[],
  usesChanges: boolean
): string[] => {
  const listed = sections(readme).get(EVENTS);
  if (listed === undefined) {
    return usesChanges
      ? [
          `README.md has no ## Events, and the worker offers events with changes(). Fix: a ## Events section after ## Functions naming each event id in backticks, what it reports and what a subscriber may rely on, as workers/sample-service/README.md does`,
        ]
      : [];
  }
  const problems: string[] = [];
  for (const match of listed.matchAll(FUNCTION_ID)) {
    const id = match.groups?.id ?? "";
    // Events are named `<worker>::…::on-<what>`; the functions a subscriber calls to read the
    // item, and `<event>::poll` behind a polled event, may be named beside them.
    const fn = registered.find((candidate) => candidate.id === id);
    if (!isOwnId(name, id) || !isEventId(id) || fn === undefined) {
      // One the worker does not register is unknownIds' to report.
      continue;
    }
    if (!fn.private) {
      problems.push(
        `README.md Events names ${id}, which is not private: anyone could call it and fake the event. Fix: private: true on its contract, as iii's stock events are`
      );
    } else if (!hasFields(fn)) {
      problems.push(
        `README.md Events names ${id}, whose payload has no typed fields. Fix: a Schema.Struct of the ids and what changed, as both its input and output`
      );
    }
  }
  return [...new Set(problems)];
};
