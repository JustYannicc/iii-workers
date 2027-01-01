// Translate whole clauses. Replacing words in the query would also rewrite a title like
// "name in parents". The tool documents escaping a quote, but not a literal backslash.
// https://developers.google.com/workspace/drive/api/reference/mcp
import { ID } from "./links.ts";

const TOKENS = /'(?:[^'\\]|\\')*'|[a-zA-Z]+|!=|<=|>=|\S/gu;
const QUOTED = /^'(?:[^'\\]|\\')*'$/u;
const ADDRESS = /^'(?:me|[^'\s@]+@[^'\s@]+)'$/u;
const TIME =
  /^'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?'$/u;
// Google explicitly excludes document type words in title and fullText. Turning a word
// into a MIME filter would change which files match it.
const KIND =
  /\b(?:presentation|slides|deck|document|doc|spreadsheet|sheet|pdf|folder|project)\b/iu;

const member = (value: string, group: string) => {
  if (group === "parents" && ID.test(value.slice(1, -1))) {
    return `parentId = ${value}`;
  }
  if (!ADDRESS.test(value)) {
    return;
  }
  if (group === "owners") {
    return `owner = ${value}`;
  }
  return group === "readers" || group === "writers"
    ? `${value} in ${group}`
    : undefined;
};

const comparison = (field: string, op: string, value: string) => {
  if (!["=", "!=", "<", ">", "<=", ">="].includes(op) || !TIME.test(value)) {
    return;
  }
  // Drive's API assumes UTC for a timestamp without an offset.
  const utc =
    value.endsWith("Z'") || value.at(-7) === "+" || value.at(-7) === "-"
      ? value
      : `${value.slice(0, -1)}Z'`;
  return Number.isFinite(Date.parse(utc.slice(1, -1)))
    ? `${field} ${op} ${utc}`
    : undefined;
};

const clause = (field: string, op: string, value: string) => {
  if (op === "in" && QUOTED.test(field)) {
    return member(field, value);
  }
  const equality = op === "=" || op === "!=";
  if (["starred", "trashed", "sharedWithMe"].includes(field)) {
    return equality && (value === "true" || value === "false")
      ? `${field} ${op} ${value}`
      : undefined;
  }
  if (!QUOTED.test(value)) {
    return;
  }
  if (["modifiedTime", "createdTime", "viewedByMeTime"].includes(field)) {
    return comparison(field, op, value);
  }
  if ((field === "name" || field === "fullText") && KIND.test(value)) {
    return;
  }
  if (field === "fullText" && op === "contains") {
    return `fullText contains ${value}`;
  }
  return (field === "name" || field === "mimeType") &&
    (op === "contains" || equality)
    ? `${field === "name" ? "title" : field} ${op} ${value}`
    : undefined;
};

/** Drive's API includes the bin in a list by default. Google's tool excludes it. */
const INCLUDING_TRASH = "(trashed = true or trashed = false)";

const termAt = (tokens: readonly string[], word: string, i: number) => {
  const op = tokens[i + 1] ?? "";
  return word === "sharedWithMe" && !["=", "!="].includes(op)
    ? { term: "sharedWithMe = true", extra: 0 }
    : { term: clause(word, op, tokens[i + 2] ?? ""), extra: 2 };
};

const driveTerm = (tokens: readonly string[], word: string, i: number) => {
  const op = tokens[i + 1] ?? "";
  const name = tokens[i + 2] ?? "";
  const supported =
    word === "name" &&
    ["=", "!=", "contains"].includes(op) &&
    QUOTED.test(name);
  return { term: supported ? `name ${op} ${name}` : undefined, extra: 2 };
};

const translate = (tokens: readonly string[], readTerm: typeof termAt) => {
  const parts: string[] = [];
  let depth = 0;
  let hasTrash = false;
  let wantsClause = true;
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i] ?? "";
    if (!wantsClause) {
      if (word === ")" && depth > 0) {
        parts.push(")");
        depth -= 1;
      } else if (word === "and" || word === "or") {
        parts.push(` ${word} `);
        wantsClause = true;
      } else {
        return;
      }
    } else if (word === "(") {
      parts.push("(");
      depth += 1;
    } else if (word === "not") {
      parts.push("not ");
    } else {
      const { term, extra } = readTerm(tokens, word, i);
      if (term === undefined) {
        return;
      }
      parts.push(term);
      hasTrash ||= word === "trashed";
      wantsClause = false;
      i += extra;
    }
  }
  if (depth !== 0 || wantsClause) {
    return;
  }
  return { translated: parts.join(""), hasTrash };
};

export const driveQuery = (query: string) =>
  translate(query.match(TOKENS) ?? [], driveTerm)?.translated;

export const toolQuery = (query: string | undefined) => {
  const tokens = query?.match(TOKENS) ?? [];
  if (tokens.length === 0) {
    return INCLUDING_TRASH;
  }
  const result = translate(tokens, termAt);
  if (result === undefined) {
    return;
  }
  const { translated, hasTrash } = result;
  return hasTrash ? translated : `(${translated}) and ${INCLUDING_TRASH}`;
};
