// Moves the values a worker writes into a request path's template literal into connect's
// `params`: `path: \`/v1/items/${encodeURIComponent(input.id)}\`` becomes
// `params: { id: input.id }, path: "/v1/items/{id}"`-shaped, the placeholder named for the value's
// last name. A value put in as it is (`${id}`, a number) moves too: encodeURIComponent leaves an id
// of letters, digits, `-`, `.`, `_` and `~` as it was. UPPER_SNAKE constants stay, and anything it
// cannot name (a call, a choice) is left for a person to move. A one-parameter helper that builds
// a path from its parameter hands back the template and the value in params instead, and its uses
// in the worker spread it, or take its path and merge its params. Rerunnable: a template it has
// converted holds no value left to move.
//   node scripts/path-params-codemod.ts <worker>…
// then `pnpm exec ultracite fix workers/<worker>/src`, the worker's typecheck and tests, and
// `node scripts/check-worker.ts <worker>` for what is left.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { tsFiles } from "./contract-imports.ts";

const PATH_TEMPLATE =
  /(?:params: \{(?<own>[^{}]*)\},(?<gap>\s*))?path: `(?<body>[^`]*)`/gu;
const VALUE = /\$\{(?<expr>[^{}`]+)\}/gu;
const CONSTANT = /^[A-Z][A-Z\d_]*$/u;
const ENCODERS = ["encodeURIComponent", "String"];
/** A worker's own name for encodeURIComponent: `const at = encodeURIComponent;` or a one-line wrapper. */
const ALIAS =
  /(?:export )?const (?<name>\w+) = (?:encodeURIComponent;|\((?<param>\w+): string\) =>\s*encodeURIComponent\(\k<param>\);)/gu;

/** The names a worker's files give encodeURIComponent, beside its own. */
export const encodersOf = (texts: readonly string[]): string[] => [
  ...ENCODERS,
  ...texts.flatMap((text) =>
    [...text.matchAll(ALIAS)].flatMap((match) =>
      match.groups?.name === undefined ? [] : [match.groups.name]
    )
  ),
];

const encodedBy = (encoders: readonly string[]) =>
  new RegExp(`^(?:${encoders.join("|")})\\((?<inner>.+)\\)$`, "u");
const NAMEABLE = /^[\w.]+$/u;
const LAST_NAME = /(?<name>[A-Za-z_]\w*)$/u;

/** One template's body with its values as placeholders, and the params they take; none to move. */
export const moved = (
  body: string,
  encoders: readonly string[] = ENCODERS
): { body: string; params: string[] } | undefined => {
  const encoded = encodedBy(encoders);
  const params: string[] = [];
  // Each placeholder's value; a second value with the same last name is numbered (id, id_2).
  const named = new Map<string, string>();
  const next = body.replaceAll(VALUE, (whole, expr: string) => {
    const trimmed = expr.trim();
    if (CONSTANT.test(trimmed)) {
      return whole;
    }
    const value = encoded.exec(trimmed)?.groups?.inner?.trim() ?? trimmed;
    const last = LAST_NAME.exec(value)?.groups?.name;
    if (!NAMEABLE.test(value) || last === undefined) {
      return whole;
    }
    let name = last;
    for (
      let count = 2;
      named.has(name) && named.get(name) !== value;
      count += 1
    ) {
      name = `${last}_${count}`;
    }
    if (!named.has(name)) {
      named.set(name, value);
      params.push(name === value ? name : `${name}: ${value}`);
    }
    return `{${name}}`;
  });
  return params.length === 0 ? undefined : { body: next, params };
};

/** A file's text with every request path's values moved into params. */
export const converted = (
  text: string,
  encoders: readonly string[] = ENCODERS
): string =>
  text.replaceAll(
    PATH_TEMPLATE,
    (whole, own: string | undefined, gap: string | undefined, body: string) => {
      const result = moved(body, encoders);
      if (result === undefined) {
        return whole;
      }
      // Params the request already has stay beside the ones moved.
      const kept = (own ?? "")
        .split(",")
        .map((each) => each.trim())
        .filter((each) => each !== "");
      return `params: { ${[...kept, ...result.params].join(", ")} },${gap ?? " "}path: \`${result.body}\``;
    }
  );

/**
 * A one-parameter helper that builds a path from its parameter
 * (`const crawl = (id: string) => \`/v2/crawl/${encodeURIComponent(id)}\``): its name, and the
 * helper rewritten to hand back the template and the value in params.
 */
const PATH_START = /^(?:\/|\$\{[A-Z][A-Z\d_]*\})/u;

const HELPER =
  /(?<head>(?:export )?const (?<name>\w+) = \((?<param>\w+): string\)(?:: string)? =>\s*)`(?<body>[^`]*)`;/gu;

/** A file's text with its path helpers rewritten, and the helpers' names. */
interface Helpers {
  readonly text: string;
  readonly names: readonly string[];
}

/** The helpers a file defines, rewritten, and their names. */
export const helpersOf = (
  text: string,
  encoders: readonly string[] = ENCODERS
): Helpers => {
  const names: string[] = [];
  const next = text.replaceAll(
    HELPER,
    (whole, head: string, name: string, param: string, body: string) => {
      const result = moved(body, encoders);
      // Only a request path: one that starts with `/` or with a constant, never a link or a sentence.
      if (
        !PATH_START.test(body) ||
        result === undefined ||
        result.params.length !== 1 ||
        result.params[0] !== param
      ) {
        return whole;
      }
      names.push(name);
      // The placeholder is named for the helper (`formPath` → `{form}`), so a use that adds
      // placeholders of its own (`{id}`) cannot meet it.
      const placeholder = name.replace(/(?:Path|At)$/u, "") || param;
      const template = result.body.replaceAll(`{${param}}`, `{${placeholder}}`);
      const params = placeholder === param ? param : `${placeholder}: ${param}`;
      return `${head}({ params: { ${params} }, path: \`${template}\` });`;
    }
  );
  return { names, text: next };
};

/** A file's uses of the rewritten helpers: a spread, or the helper's path and params merged. */
export const helperUses = (text: string, names: readonly string[]): string => {
  let next = text;
  for (const name of names) {
    const call = `${name}\\((?<args>[^()]*)\\)`;
    next = next
      .replaceAll(
        new RegExp(
          `params: \\{(?<own>[^{}]*)\\},(?<gap>\\s*)path: \`\\$\\{${call}\\}(?<rest>[^\`]*)\``,
          "gu"
        ),
        (_whole, own: string, gap: string, args: string, rest: string) =>
          `params: { ...${name}(${args}).params,${own}},${gap}path: \`\${${name}(${args}).path}${rest}\``
      )
      .replaceAll(
        new RegExp(`path: \`\\$\\{${call}\\}(?<rest>[^\`]*)\``, "gu"),
        (_whole, args: string, rest: string) =>
          `params: ${name}(${args}).params, path: \`\${${name}(${args}).path}${rest}\``
      )
      .replaceAll(
        new RegExp(`path: ${call}`, "gu"),
        (_whole, args: string) => `...${name}(${args})`
      );
  }
  return next;
};

const main = () => {
  const root = path.resolve(import.meta.dirname, "..");
  const workers = process.argv.slice(2);
  if (workers.length === 0) {
    console.error("Usage: node scripts/path-params-codemod.ts <worker>…");
    process.exit(2);
  }
  for (const worker of workers) {
    const files = tsFiles(path.join(root, "workers", worker, "src"));
    const texts = new Map(
      files.map((file) => [file, readFileSync(file, "utf-8")])
    );
    const names: string[] = [];
    const encoders = encodersOf([...texts.values()]);
    for (const [file, text] of texts) {
      const found = helpersOf(converted(text, encoders), encoders);
      names.push(...found.names);
      texts.set(file, found.text);
    }
    for (const [file, text] of texts) {
      const next = helperUses(text, names);
      if (next !== readFileSync(file, "utf-8")) {
        writeFileSync(file, next);
        console.log(`moved values into params: ${path.relative(root, file)}`);
      }
    }
  }
};

if (import.meta.main) {
  main();
}
