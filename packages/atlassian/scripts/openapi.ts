// Turns Atlassian's published OpenAPI documents into the operation tables the product workers
// serve as typed functions (src/api.ts). Each document is pinned in openapi/sources.json by its
// address and sha256: a document Atlassian changed is refused with its new hash, for a person to
// read the change and pin it. Operations Atlassian keeps for Connect or Forge apps, or for basic
// authentication only, are listed there with the reason and left out.
//   pnpm --filter atlassian openapi            fetch, check and write every table
//   pnpm --filter atlassian openapi <dir>      read the documents from <dir>/<document>.json
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

import { JsonSchema, SchemaRepresentation } from "effect";

import held from "../openapi/deprecated.json" with { type: "json" };
import replaces from "../openapi/replaces.json" with { type: "json" };
import tasks from "../openapi/tasks.json" with { type: "json" };
import { tables } from "../src/tables.ts";
import { deprecationOf, knownIn, toTheEnd } from "./deprecated.ts";
import type { Notice, Said } from "./deprecated.ts";
import { heldByHand, replacesOf } from "./replaces.ts";
import type { Aside, Ours } from "./replaces.ts";

interface Source {
  readonly document: string;
  readonly worker: string;
  readonly segment: string;
  readonly title: string;
  readonly url: string;
  readonly sha256: string;
  readonly base: string;
  /** "site": paths go under the site's prefix (/ex/jira/<cloud id>); "api": from api.atlassian.com. */
  readonly root: "site" | "api";
  /** Operations whose answer is a file's bytes though Atlassian documents it as JSON. */
  readonly files: readonly string[];
  readonly queries: readonly string[];
  /** GETs that change something, such as a heartbeat ping. */
  readonly writes?: readonly string[];
  /** Scope sets where Atlassian's document understates them, by operation id. */
  readonly scopes?: Readonly<Record<string, readonly (readonly string[])[]>>;
  /** What only a notice of Atlassian's says of a deprecated operation, by `GET /path`. */
  readonly notices?: Readonly<Record<string, Notice>>;
  /** What a write replaces, in our words, where Atlassian does not say it, by `PUT /path`. */
  readonly ours?: Readonly<Record<string, Ours>>;
  /** Writes whose words of replacing are about something else, by `PUT /path`, each with what and in which sentences. */
  readonly aside?: Readonly<Record<string, Aside>>;
  /** Fields that may be null by Atlassian's own words though not by their type, as `<schema>.<field>`. */
  readonly nullable?: readonly string[];
  /** Fields of answers its own examples give as numbers though their type says text, as `<schema>.<field>`. */
  readonly numbers?: readonly string[];
  readonly excluded: readonly {
    readonly operationId: string;
    readonly method: string;
    readonly path: string;
    readonly reason: string;
  }[];
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Node = Record<string, Json>;

const here = new URL("../openapi/", import.meta.url);
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- this package's own file, written to this shape
const { documents: sources } = JSON.parse(
  readFileSync(new URL("sources.json", here), "utf-8")
) as { documents: Source[] };
const fromDir = process.argv.at(2);

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const READ_METHODS = new Set(["get"]);
// The keywords the importer understands and the functions keep; the rest (examples, OpenAPI's
// discriminator, xml, readOnly) is dropped.
const KEEP = new Set([
  "type",
  "properties",
  "required",
  "items",
  "additionalProperties",
  "enum",
  "allOf",
  "anyOf",
  "oneOf",
  "$ref",
  "description",
  "format",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "uniqueItems",
]);
const MOST_DESCRIPTION = 300;

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `getIssue` → `get-issue`; `getIssueADFLimit` → `get-issue-adf-limit`. */
export const kebab = (operationId: string) =>
  operationId
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower>-$<upper>")
    .replaceAll(/(?<run>[A-Z]+)(?<next>[A-Z][a-z])/gu, "$<run>-$<next>")
    .replaceAll(/[^A-Za-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "")
    .toLowerCase();

// Descriptions keep a link's words and drop its address: Atlassian's addresses go stale, and
// one cut short at the length limit reads as a host that does not exist.
const unlink = (text: string) =>
  text
    .replaceAll(/\[(?<words>[^\]]*)\]\([^)]*\)/gu, "$<words>")
    .replaceAll(/<a\b[^>]*>(?<words>[\s\S]*?)<\/a>/giu, "$<words>")
    .replaceAll(/https?:\/\/\S+/gu, "")
    .replaceAll(/[ \t]{2,}/gu, " ");

const shorten = (raw: string) => {
  const text = unlink(raw);
  return text.length > MOST_DESCRIPTION
    ? `${text.slice(0, MOST_DESCRIPTION - 1).trimEnd()}…`
    : text;
};

// One kept keyword of a schema, cleaned: refs renamed into $defs, children cleaned, enums kept
// to the primitive members the importer takes, descriptions shortened.
const cleanKey = (
  key: string,
  value: Json,
  refs: Set<string>,
  inner: (child: Json | undefined) => Node
): Json | undefined => {
  if (key === "$ref" && typeof value === "string") {
    const name = value.replace("#/components/schemas/", "");
    refs.add(name);
    return `#/$defs/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`;
  }
  if (key === "properties" && isNode(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, child]) => [name, inner(child)])
    );
  }
  if ((key === "items" || key === "additionalProperties") && isNode(value)) {
    return inner(value);
  }
  if (["allOf", "anyOf", "oneOf"].includes(key) && Array.isArray(value)) {
    return value.map(inner);
  }
  if (key === "enum" && Array.isArray(value)) {
    const members = value.filter(
      (member) => !isNode(member) && !Array.isArray(member)
    );
    return members.length > 0 ? members : undefined;
  }
  if (key === "description" && typeof value === "string") {
    return shorten(value);
  }
  return value;
};

/** An OpenAPI 3.0 schema as JSON Schema 2020-12, with only what the importer needs. */
const clean = (schema: Json | undefined, refs: Set<string>): Node => {
  if (!isNode(schema)) {
    return {};
  }

  const out: Node = {};
  for (const [key, value] of Object.entries(schema)) {
    const kept = KEEP.has(key)
      ? cleanKey(key, value, refs, (child) => clean(child, refs))
      : undefined;
    if (kept !== undefined) {
      out[key] = kept;
    }
  }
  if (schema.nullable === true && typeof out.type === "string") {
    out.type = [out.type, "null"];
  }
  // A $ref beside other keywords: OpenAPI 3.0 ignores the siblings.
  if (typeof out.$ref === "string") {
    return out.description === undefined
      ? { $ref: out.$ref }
      : { $ref: out.$ref, description: out.description };
  }
  return out;
};

const fetchDocument = async (source: Source): Promise<string> => {
  if (fromDir !== undefined) {
    return readFileSync(`${fromDir}/${source.document}.json`, "utf-8");
  }
  const response = await fetch(source.url);
  if (!response.ok) {
    throw new Error(`${source.url} answered ${response.status}`);
  }
  return await response.text();
};

interface Operation {
  name: string;
  operationId: string;
  method: string;
  path: string;
  summary: string;
  effect: "read" | "write";
  body: "json" | "multipart" | "bytes" | "none";
  tag: string;
  params: {
    name: string;
    in: "path" | "query" | "site";
    required: boolean;
    repeat?: boolean;
  }[];
  oauth: boolean;
  /** Flagged as deprecated in the document this table is made from. */
  deprecated?: true;
  scopes: string[][];
  file: boolean;
  experimental: boolean;
  input: Node;
  output: Node;
}

const FILES: Node = {
  description: "The files to send, each as base64 with its name and type.",
  items: {
    properties: {
      base64: { type: "string" },
      content_type: { type: "string" },
      name: { type: "string" },
    },
    required: ["base64", "content_type", "name"],
    type: "object",
  },
  minItems: 1,
  type: "array",
};

const FILE: Node = {
  description: "The bytes to send, as base64 with their type.",
  properties: { base64: { type: "string" }, content_type: { type: "string" } },
  required: ["base64", "content_type"],
  type: "object",
};

/** A document's shared parts, and what an operation's input reaches into them. */
interface Context {
  readonly schemas: Node;
  readonly parameters: Node;
  readonly bodies: Node;
  readonly refs: Set<string>;
}

const deref = (value: Json | undefined, from: Node): Json | undefined =>
  isNode(value) && typeof value.$ref === "string"
    ? from[value.$ref.split("/").at(-1) ?? ""]
    : value;

/** The path and query parameters, into the input's properties and required list. */
const parametersInto = (
  context: Context,
  raws: readonly Json[],
  input: { properties: Node; required: string[] }
) => {
  const params: Operation["params"] = [];
  for (const raw of raws) {
    const param = deref(raw, context.parameters);
    if (
      !isNode(param) ||
      typeof param.name !== "string" ||
      (param.in !== "path" && param.in !== "query")
    ) {
      continue;
    }
    const cleaned = clean(param.schema, context.refs);
    // A query value is text. Atlassian documents a few as objects (a sprint's `state`), which no
    // caller could send; they take text, several values separated by commas.
    const schema: Node =
      param.in === "query" && cleaned.type === "object"
        ? { type: "string" }
        : cleaned;
    if (
      typeof param.description === "string" &&
      schema.description === undefined
    ) {
      schema.description = shorten(param.description);
    }
    input.properties[param.name] = schema;
    const isRequired = param.in === "path" || param.required === true;
    if (isRequired) {
      input.required.push(param.name);
    }
    // A list in the query is sent as the name repeated (OpenAPI's default, form style exploded)
    // unless the document says it is one comma-separated value.
    const repeat =
      param.in === "query" &&
      cleaned.type === "array" &&
      param.explode !== false;
    params.push({
      in: param.in,
      name: param.name,
      required: isRequired,
      ...(repeat ? { repeat: true } : {}),
    });
  }
  return params;
};

/** The request body: JSON under `body`, or files under `files` for a multipart upload. */
// A multipart part that carries a file: one named for files. Atlassian documents some text
// fields as binary too (Confluence's `minorEdit`), so the type alone does not tell.
const FILE_PART = /^files?$/u;

/**
 * A multipart body: its file parts as `files`, its other parts as `form`, each as documented.
 * Some take no file at all, only form fields (Jira's column settings).
 */
const multipartInto = (
  context: Context,
  raw: Json | undefined,
  input: { properties: Node; required: string[] }
): Operation["body"] => {
  const schema = deref(raw, context.schemas);
  const parts =
    isNode(schema) && isNode(schema.properties) ? schema.properties : {};
  const required = isNode(schema) ? strings(schema.required) : [];
  const names = Object.keys(parts);
  const fileParts = names.filter((name) => FILE_PART.test(name));
  const formParts = names.filter((name) => !FILE_PART.test(name));
  if (fileParts.length > 0 || names.length === 0) {
    input.properties.files = FILES;
    input.required.push("files");
  }
  if (formParts.length > 0) {
    input.properties.form = {
      description: "The upload's other parts, each sent as a text part.",
      properties: Object.fromEntries(
        formParts.map((name) => {
          const part = clean(parts[name], context.refs);
          // A text part documented as binary is text all the same.
          delete part.format;
          return [name, part];
        })
      ),
      required: required.filter((name) => formParts.includes(name)),
      type: "object",
    };
    if (required.some((name) => formParts.includes(name))) {
      input.required.push("form");
    }
  }
  return "multipart";
};

const bodyInto = (
  context: Context,
  raw: Json | undefined,
  input: { properties: Node; required: string[] }
): Operation["body"] => {
  const requestBody = deref(raw, context.bodies);
  if (!isNode(requestBody) || !isNode(requestBody.content)) {
    return "none";
  }
  const { content } = requestBody;
  const json = Object.keys(content).find((type) => type.includes("json"));
  const jsonContent = json === undefined ? undefined : content[json];
  if (isNode(jsonContent)) {
    input.properties.body = clean(jsonContent.schema, context.refs);
    if (requestBody.required === true) {
      input.required.push("body");
    }
    return "json";
  }
  const multipartType = Object.keys(content).find((type) =>
    type.startsWith("multipart/")
  );
  const multipartContent =
    multipartType === undefined ? undefined : content[multipartType];
  if (isNode(multipartContent)) {
    return multipartInto(context, multipartContent.schema, input);
  }
  // Anything else is the bytes themselves, such as an avatar's image.
  if (Object.keys(content).length > 0) {
    input.properties.file = FILE;
    input.required.push("file");
    return "bytes";
  }
  return "none";
};

// The strings of a list; anything else is none.
const strings = (list: Json | undefined) =>
  Array.isArray(list)
    ? list.filter((scope): scope is string => typeof scope === "string")
    : [];

/**
 * The scope sets any one of which lets an OAuth token call the operation: Atlassian's
 * `x-atlassian-oauth2-scopes` (classic and granular alternatives), else its OAuth security
 * requirements. Basic-auth-only and unauthenticated entries are not sets.
 */
const scopeSetsOf = (op: Node): string[][] => {
  const listed = op["x-atlassian-oauth2-scopes"];
  const sets = Array.isArray(listed)
    ? listed.flatMap((entry) => (isNode(entry) ? [strings(entry.scopes)] : []))
    : (Array.isArray(op.security) ? op.security : []).flatMap((entry) =>
        isNode(entry)
          ? Object.entries(entry)
              .filter(([scheme]) => scheme !== "basicAuth")
              .map(([, list]) => strings(list))
          : []
      );
  return sets.filter((set) => set.length > 0);
};

/** Whether a successful answer is a file's bytes rather than JSON. */
const answersFile = (op: Node, responses: Node) => {
  const all = isNode(op.responses) ? op.responses : {};
  return Object.entries(all).some(([code, raw]) => {
    const answer = deref(raw, responses);
    return (
      /^2\d\d$/u.test(code) &&
      isNode(answer) &&
      isNode(answer.content) &&
      Object.keys(answer.content).length > 0 &&
      !Object.keys(answer.content).some((type) => type.includes("json"))
    );
  });
};

const summaryOf = (op: Node, operationId: string) =>
  shorten(
    [op.summary, op.description].find(
      (each): each is string => typeof each === "string" && each !== ""
    ) ?? operationId
  );

// A GET reads; so does a POST the source names a query, such as a JQL search. The rest write.
/**
 * A GET reads, unless the source lists it among the writes (Operations' heartbeat ping, which
 * resets a timer); a POST the source names a query, such as a JQL search, reads. The rest write.
 * Scopes do not tell: Confluence asks a write scope to read a page's classification.
 */
const effectOf = (
  method: string,
  operationId: string,
  source: {
    readonly queries: ReadonlySet<string>;
    readonly writes: ReadonlySet<string>;
  }
): Operation["effect"] => {
  if (source.writes.has(operationId)) {
    return "write";
  }
  return READ_METHODS.has(method) || source.queries.has(operationId)
    ? "read"
    : "write";
};

// An answer's schema is read leniently: what Atlassian documents is shown, but nothing it
// documents is required, any value may be null, numbers need not be whole, and enumerations,
// formats and limits are not enforced. Atlassian's answers drift from its documents, and a
// function must not refuse an answer Atlassian gave.
const ANSWER = "Answer.";
const NULL: Node = { type: "null" };
/** A file's bytes, as connect's download gives them. */
const FILE_ANSWER: Node = {
  properties: {
    base64: {
      description: "The file's bytes, base64-encoded.",
      type: "string",
    },
    content_type: {
      description: "The file's type, when Atlassian gave one.",
      type: ["string", "null"],
    },
  },
  required: ["base64", "content_type"],
  type: "object",
};

/** Any JSON: what an operation documents no shape for. */
export const ANY_ANSWER: Node = {
  type: ["object", "array", "string", "number", "boolean", "null"],
};

const relaxType = (type: Json, nullable: boolean): Json => {
  const types = (Array.isArray(type) ? type : [type]).map((each) =>
    each === "integer" ? "number" : each
  );
  return [...new Set(nullable ? [...types, "null"] : types)];
};

// `part`: a member of an allOf, or a definition's own top, which is not made nullable itself (an
// intersection of unions is more than the importer takes); null is allowed where it is used.
const relax = (
  schema: Json | undefined,
  refs: Set<string>,
  part = false
): Node => {
  if (!isNode(schema)) {
    return {};
  }
  if (typeof schema.$ref === "string") {
    const name = schema.$ref.replace("#/components/schemas/", "");
    refs.add(name);
    const target = `#/$defs/${(ANSWER + name).replaceAll("~", "~0").replaceAll("/", "~1")}`;
    return part ? { $ref: target } : { anyOf: [{ $ref: target }, NULL] };
  }
  const out: Node = {};
  if (schema.type !== undefined) {
    out.type = relaxType(schema.type, !part);
  }
  if (typeof schema.description === "string") {
    out.description = shorten(schema.description);
  }
  if (isNode(schema.properties)) {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([name, child]) => [
        name,
        relax(child, refs),
      ])
    );
  }
  if (isNode(schema.items)) {
    out.items = relax(schema.items, refs);
  }
  if (isNode(schema.additionalProperties)) {
    out.additionalProperties = relax(schema.additionalProperties, refs);
  }
  for (const key of ["allOf", "anyOf", "oneOf"]) {
    const list = schema[key];
    if (Array.isArray(list)) {
      // One of several documented shapes is read as any of them.
      out[key === "oneOf" ? "anyOf" : key] = list.map((child) =>
        relax(child, refs, key === "allOf")
      );
    }
  }
  // An allOf is null as a whole where its parts cannot be (`IssueBean.changelog`).
  return !part && Array.isArray(out.allOf) ? { anyOf: [out, NULL] } : out;
};

/** The schema of the operation's answer: its first documented 2xx JSON answer, read leniently. */
const answerOf = (op: Node, responses: Node, refs: Set<string>): Node => {
  const all = isNode(op.responses) ? op.responses : {};
  const success = Object.keys(all)
    .filter((code) => /^2\d\d$/u.test(code))
    .toSorted();
  for (const code of success) {
    if (code === "204") {
      return NULL;
    }
    const answer = deref(all[code], responses);
    if (isNode(answer) && isNode(answer.content)) {
      const { content } = answer;
      const json = Object.keys(content).find((type) => type.includes("json"));
      const jsonContent = json === undefined ? undefined : content[json];
      if (isNode(jsonContent) && isNode(jsonContent.schema)) {
        const answerSchema = relax(jsonContent.schema, refs);
        // A schema documenting nothing (`{}`) is any JSON, said so.
        return Object.keys(answerSchema).length === 0
          ? ANY_ANSWER
          : answerSchema;
      }
      if (Object.keys(content).length > 0) {
        return ANY_ANSWER;
      }
    }
  }
  return success.length > 0 ? NULL : ANY_ANSWER;
};

// A name not yet taken in the document; an operation id repeated gets its method added.
// An id Atlassian uses twice in a document (the Operations API's `delete`) is told apart by the
// area it is filed under, so the name says what it acts on and does not depend on order.
const unique = (
  seen: Set<string>,
  wanted: string,
  tag: string,
  method: string
) => {
  let name = seen.has(wanted) ? `${kebab(tag)}-${wanted}` : wanted;
  while (seen.has(name)) {
    name = `${name}-${method}`;
  }
  seen.add(name);
  return name;
};

/** Into `defs` under `prefix`: the definitions in `refs`, and every one they reach in turn. */
const reachable = (
  defs: Node,
  refs: ReadonlySet<string>,
  prefix: string,
  read: (name: string, more: Set<string>) => Node
) => {
  const pending = [...refs];
  while (pending.length > 0) {
    const name = pending.pop() ?? "";
    if (!(prefix + name in defs)) {
      const more = new Set<string>();
      defs[prefix + name] = read(name, more);
      pending.push(...more);
    }
  }
};

/**
 * The site's cloud id is filled from the site a call chose, never asked for: a `cloudId` path
 * parameter becomes `site`. A variable of the path the document does not declare (an Assets
 * `workspaceId` in its base) is asked for like any path parameter.
 */
const siteParams = (
  base: string,
  params: Operation["params"],
  input: { properties: Node; required: string[] }
) => {
  for (const param of params) {
    if (param.name === "cloudId" && param.in === "path") {
      param.in = "site";
      delete input.properties.cloudId;
      input.required.splice(input.required.indexOf("cloudId"), 1);
    }
  }
  for (const [, name] of base.matchAll(/\{(?<name>[^}]+)\}/gu)) {
    if (name !== undefined && !params.some((param) => param.name === name)) {
      params.push({
        in: name === "cloudId" ? "site" : "path",
        name,
        required: true,
      });
      if (name !== "cloudId") {
        input.properties[name] = { type: "string" };
        input.required.push(name);
      }
    }
  }
};

/** Whether a person's OAuth sign-in may call it at all: not only an app's own credential or basic auth. */
const offersOAuth = (op: Node) =>
  scopeSetsOf(op).length > 0 ||
  (Array.isArray(op.security) ? op.security : []).some(
    (entry) =>
      isNode(entry) &&
      Object.keys(entry).some((scheme) => /oauth/iu.test(scheme))
  );

/** An operation's input: its parameters and its body, with the site's own filled in. */
const inputOf = (
  context: Context,
  op: Node,
  shared: readonly Json[],
  fullPath: string
) => {
  const input = { properties: {} as Node, required: [] as string[] };
  const params = parametersInto(
    context,
    [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])],
    input
  );
  const body = bodyInto(context, op.requestBody, input);
  siteParams(fullPath, params, input);
  return { body, input, params };
};

/** The area Atlassian files the operation under. */
const tagOf = (op: Node) =>
  Array.isArray(op.tags) && typeof op.tags[0] === "string"
    ? op.tags[0]
    : "Other";

/** Each of `fields` in `schemas`; one that is not there stops the build. */
const fieldsAt = (schemas: Node, fields: readonly string[] = []) =>
  fields.map((path) => {
    const [name = "", field = ""] = path.split(".");
    const properties = isNode(schemas[name])
      ? schemas[name].properties
      : undefined;
    const found = isNode(properties) ? properties[field] : undefined;
    if (!isNode(found)) {
      throw new Error(`${path} is not in the document any more`);
    }
    return found;
  });

/** Gives the fields `source` names the types they have by Atlassian's own words and examples. */
const correct = (schemas: Node, source: Source) => {
  for (const field of fieldsAt(schemas, source.nullable)) {
    field.nullable = true;
  }
  for (const field of fieldsAt(schemas, source.numbers)) {
    field.type = ["string", "number"];
  }
};

/** Whether the document flags an operation as deprecated, for the table. */
const flagged = (op: Node): Pick<Operation, "deprecated"> =>
  op.deprecated === true ? { deprecated: true } : {};

const build = (source: Source, document: string) => {
  const parsed: unknown = JSON.parse(document);
  const spec = isNode(parsed) ? parsed : {};
  const components = isNode(spec.components) ? spec.components : {};
  const schemas = isNode(components.schemas) ? components.schemas : {};
  correct(schemas, source);
  const responses = isNode(components.responses) ? components.responses : {};
  const answerRefs = new Set<string>();
  const context: Context = {
    schemas,
    bodies: isNode(components.requestBodies) ? components.requestBodies : {},
    parameters: isNode(components.parameters) ? components.parameters : {},
    refs: new Set<string>(),
  };
  // By its address: an internal one can share the operation id of the public one beside it.
  const excluded = new Set(
    source.excluded.map((each) => `${each.method} ${each.path}`)
  );
  const kinds = {
    queries: new Set(source.queries),
    writes: new Set(source.writes),
  };
  const files = new Set(source.files);
  const operations: Operation[] = [];
  const seen = new Set<string>();
  const paths = isNode(spec.paths) ? spec.paths : {};
  for (const [path, item] of Object.entries(paths)) {
    const shared =
      isNode(item) && Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of METHODS) {
      const op = isNode(item) ? item[method] : undefined;
      if (
        !isNode(op) ||
        typeof op.operationId !== "string" ||
        excluded.has(`${method.toUpperCase()} ${path}`)
      ) {
        continue;
      }
      const name = unique(seen, kebab(op.operationId), tagOf(op), method);
      const scopes = source.scopes?.[op.operationId] ?? scopeSetsOf(op);
      const { body, input, params } = inputOf(
        context,
        op,
        shared,
        `${source.base}${path}`
      );
      const file = answersFile(op, responses) || files.has(op.operationId);
      operations.push({
        body,
        effect: effectOf(method, op.operationId, kinds),
        experimental: op["x-experimental"] === true,
        input: { ...input, type: "object" },
        method: method.toUpperCase(),
        ...flagged(op),
        file,
        oauth: offersOAuth(op),
        output: file ? FILE_ANSWER : answerOf(op, responses, answerRefs),
        name,
        operationId: op.operationId,
        params,
        path: `${source.base}${path}`,
        scopes: scopes.map((set) => [...set]),
        summary: summaryOf(op, op.operationId),
        tag: tagOf(op),
      });
    }
  }
  const defs: Node = {};
  // Every definition an input reaches, and the ones those reach; and every definition an answer
  // reaches, read leniently, under their own names.
  reachable(defs, context.refs, "", (name, more) => clean(schemas[name], more));
  reachable(defs, answerRefs, ANSWER, (name, more) =>
    relax(schemas[name], more, true)
  );
  return { defs, operations };
};

const imports = (schema: Node, defs: Node) => {
  try {
    SchemaRepresentation.fromJsonSchemaDocument(
      JsonSchema.fromSchemaDraft2020_12({ ...schema, $defs: defs }),
      { patterns: "ignore" }
    );
    return true;
  } catch {
    return false;
  }
};

/**
 * Operations whose input the importer refuses take their body as any JSON instead; answers it
 * refuses are any JSON. Both are listed.
 */
const loosen = (defs: Node, operations: Operation[]) => {
  const loosened: string[] = [];
  for (const operation of operations) {
    if (!imports(operation.output, defs)) {
      operation.output = ANY_ANSWER;
      loosened.push(`${operation.name} (answer)`);
    }
    try {
      SchemaRepresentation.fromJsonSchemaDocument(
        JsonSchema.fromSchemaDraft2020_12({ ...operation.input, $defs: defs }),
        { patterns: "ignore" }
      );
    } catch {
      const { properties } = operation.input;
      if (!isNode(properties)) {
        continue;
      }
      for (const [name, schema] of Object.entries(properties)) {
        try {
          SchemaRepresentation.fromJsonSchemaDocument(
            JsonSchema.fromSchemaDraft2020_12({
              ...(isNode(schema) ? schema : {}),
              $defs: defs,
            }),
            { patterns: "ignore" }
          );
        } catch {
          properties[name] = {
            description: "Any JSON, as Atlassian's documentation describes it.",
          };
        }
      }
      loosened.push(operation.name);
    }
  }
  return loosened;
};

/** What each document says now of the operations that go, for the tables on disk. */
const documents = new Map<string, Node>();
const rebuilt = new Map<string, readonly Operation[]>();

for (const source of sources) {
  // oxlint-disable-next-line no-await-in-loop -- one document at a time, each reported as it is checked
  const text = await fetchDocument(source);
  const sha256 = createHash("sha256").update(text).digest("hex");
  const parsed: unknown = JSON.parse(text);
  if (isNode(parsed) && isNode(parsed.paths)) {
    documents.set(source.document, parsed.paths);
  }
  if (sha256 !== source.sha256) {
    console.error(
      `${source.document}: Atlassian changed ${source.url} (sha256 ${sha256}, pinned ${source.sha256}). Read the change, then pin the new hash in openapi/sources.json.`
    );
    process.exitCode = 1;
    continue;
  }
  const { defs, operations } = build(source, text);
  rebuilt.set(source.document, operations);
  const loosened = loosen(defs, operations);
  writeFileSync(
    new URL(`${source.document}.json`, here),
    `${JSON.stringify({ defs, document: source.document, loosened, operations, root: source.root, segment: source.segment, sha256, title: source.title, url: source.url, worker: source.worker })}\n`
  );
  console.log(
    `${source.document}: ${operations.length} operations (${operations.filter((op) => op.effect === "read").length} reads), ${source.excluded.length} left out, ${loosened.length} with a loosened input`
  );
}

/** The tables before the run, for the documents it leaves as they are. */
const before = new Map(
  Object.values(tables).map((table) => [table.document, table.operations])
);
const known = knownIn(
  sources.map((source) => ({
    ...source,
    operations:
      rebuilt.get(source.document) ?? before.get(source.document) ?? [],
  }))
);
const today = new Date().toISOString();

/** The addresses of the table of `source`: every operation's, or the writes' alone. */
const addressesOf = ({ document }: Source, isWrite?: true) =>
  new Set(
    known
      .filter(
        (each) =>
          each.document === document &&
          (isWrite === undefined || each.effect === "write")
      )
      .map(({ address }) => address)
  );
/** What `read` finds of each operation at `addresses`, by its address. */
const ofEach = <Found>(
  { base }: Source,
  paths: Node,
  addresses: ReadonlySet<string>,
  read: (op: Node, address: string, method: string) => Found | undefined
): Record<string, Found> =>
  Object.fromEntries(
    Object.entries(paths).flatMap(([path, item]) =>
      METHODS.flatMap((each): (readonly [string, Found])[] => {
        const op = isNode(item) ? item[each] : undefined;
        const method = each.toUpperCase();
        const address = `${method} ${base}${path}`;
        const found =
          isNode(op) && addresses.has(address)
            ? read(op, address, method)
            : undefined;
        return found === undefined ? [] : [[address, found]];
      })
    )
  );

/** What the document says of each operation that goes. */
const goingIn = (source: Source, paths: Node) =>
  ofEach(source, paths, addressesOf(source), (op, address, method) =>
    deprecationOf(
      op,
      { address, document: source.document, method },
      known,
      today,
      source.notices?.[address]
    )
  );
/** What is said of what each write replaces; a read replaces nothing. */
const replacedIn = (source: Source, paths: Node) => {
  const { aside = {}, document, ours = {} } = source;
  const writes = new Set<string>();
  const replacing = ofEach(
    source,
    paths,
    addressesOf(source, true),
    (op, address) => {
      writes.add(address);
      const said = replacesOf(op, address, {
        aside: aside[address],
        ours: ours[address],
      });
      return said.length === 0 ? undefined : said;
    }
  );
  heldByHand(document, [...Object.keys(aside), ...Object.keys(ours)], writes);
  return replacing;
};

/**
 * The writes that only begin something, which Atlassian answers with 303, by its document: `sometimes`
 * where one can also be done at once. Only where the document has a read for tasks is that a task.
 */
const TASKS = "/rest/api/3/task/{taskId}";
const begunIn = (source: Source, paths: Node) =>
  paths[TASKS] === undefined
    ? {}
    : ofEach(source, paths, addressesOf(source, true), (op) => {
        const codes = isNode(op.responses) ? Object.keys(op.responses) : [];
        if (!codes.includes("303")) {
          return;
        }
        return codes.some((code) => /^2\d\d$/u.test(code))
          ? "sometimes"
          : "always";
      });

/** A document that was not read keeps what it said before. */
const begun = new Map<string, Record<string, string>>(Object.entries(tasks));
for (const source of sources) {
  const paths = documents.get(source.document);
  if (paths !== undefined) {
    const begins = begunIn(source, paths);
    begun.delete(source.document);
    if (Object.keys(begins).length > 0) {
      begun.set(source.document, begins);
      console.log(
        `${source.document}: ${Object.keys(begins).length} writes only begin what they do`
      );
    }
  }
}
writeFileSync(
  new URL("tasks.json", here),
  `${JSON.stringify(Object.fromEntries(begun), null, 2)}\n`
);

const deprecatedFile = new URL("deprecated.json", here);
/** A document that was not read keeps what it said before. */
const said: Said = { ...held };
const replaced = new Map<string, Record<string, readonly string[]>>(
  Object.entries(replaces)
);
for (const source of sources) {
  const paths = documents.get(source.document);
  if (paths !== undefined) {
    const replacing = replacedIn(source, paths);
    said[source.document] = goingIn(source, paths);
    replaced.set(source.document, replacing);
    console.log(
      `${source.document}: ${Object.keys(said[source.document] ?? {}).length} operations go, ${Object.keys(replacing).length} say what they replace`
    );
  }
}
writeFileSync(
  deprecatedFile,
  `${JSON.stringify(toTheEnd(said, known), null, 2)}\n`
);
writeFileSync(
  new URL("replaces.json", here),
  `${JSON.stringify(Object.fromEntries(replaced), null, 2)}\n`
);
