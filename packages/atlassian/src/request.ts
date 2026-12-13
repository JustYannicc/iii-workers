// The request an operation's call becomes: its path filled from the input (and the site's cloud
// id), its query as Atlassian reads it, and its body as JSON, multipart files or bytes.
import type { ServiceCall } from "connect/service";
import { Schema } from "effect";

import type { Operation, OperationTable, Refusal } from "./api.ts";

/** A query value as Atlassian reads it: lists comma-joined, objects as JSON. */
const queryValue = (value: unknown): string | undefined => {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.map((each) => queryValue(each) ?? "").join(",");
  }
  if (typeof value === "string") {
    return value;
  }
  return typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : JSON.stringify(value);
};

const File = Schema.Struct({
  base64: Schema.String,
  content_type: Schema.String,
  name: Schema.String,
});
type Upload = typeof File.Type;

// The input's files, already checked against the contract; anything else is none.
const filesOf = (files: unknown): readonly Upload[] =>
  Schema.decodeUnknownOption(Schema.Array(File))(files).pipe((decoded) =>
    decoded._tag === "Some" ? decoded.value : []
  );

// The input's form fields, already checked against the contract.
const formOf = (form: unknown): Readonly<Record<string, unknown>> =>
  typeof form === "object" && form !== null && !Array.isArray(form)
    ? Object.fromEntries(Object.entries(form))
    : {};

/** Whether a query parameter's value goes as the name repeated: a list of several. */
const repeated = (
  param: Operation["params"][number],
  given: Readonly<Record<string, unknown>>
) => {
  const value = given[param.name];
  return param.repeat === true && Array.isArray(value) && value.length > 1;
};

/**
 * A path value that is empty, `.` or `..` would move the request to another address (URL
 * parsing removes dot segments, encoded or not), past the checks made for this operation.
 */
export const dotSegment = (
  operation: Operation,
  given: Readonly<Record<string, unknown>>
): Refusal | undefined => {
  const bad = operation.params.find((param) => {
    if (param.in !== "path") {
      return false;
    }
    const value = (queryValue(given[param.name]) ?? "").toLowerCase();
    return ["", ".", "..", "%2e", "%2e%2e", ".%2e", "%2e."].includes(value);
  });
  return bad === undefined
    ? undefined
    : {
        reason: `${bad.name} may not be empty, "." or "..": it would send the request to another address.`,
        route: `The real ${bad.name}.`,
      };
};

// The input's file, already checked against the contract.
const fileOf = (file: unknown) =>
  Schema.decodeUnknownOption(
    Schema.Struct({ base64: Schema.String, content_type: Schema.String })
  )(file).pipe((decoded) =>
    decoded._tag === "Some" ? decoded.value : { base64: "", content_type: "" }
  );

/** A multipart/form-data body holding `files` under the field `file`, as Atlassian takes uploads. */
export const multipart = (
  files: readonly Upload[],
  form: Readonly<Record<string, unknown>> = {}
) => {
  const boundary = `atlassian-${crypto.randomUUID()}`;
  // Form fields are text parts; a list is one part per item.
  const fields = Object.entries(form).flatMap(([name, value]) =>
    (Array.isArray(value) ? value : [value]).map((each) =>
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name.replaceAll(/["\r\n]/gu, "_")}"\r\n\r\n${queryValue(each) ?? ""}\r\n`
      )
    )
  );
  const parts = files.map((file) =>
    Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name.replaceAll(/["\r\n]/gu, "_")}"\r\nContent-Type: ${file.content_type.replaceAll(/[\r\n]/gu, "")}\r\n\r\n`
      ),
      Buffer.from(file.base64, "base64"),
      Buffer.from("\r\n"),
    ])
  );
  return {
    base64: Buffer.concat([
      ...fields,
      ...parts,
      Buffer.from(`--${boundary}--\r\n`),
    ]).toString("base64"),
    content_type: `multipart/form-data; boundary=${boundary}`,
  };
};

/** Values connect refuses as a param, since in a path they name no segment. */
const NOT_A_PARAM = new Set(["", ".", ".."]);

/** A path parameter's name as a placeholder takes it: letters, digits and `_`. */
const placeholderOf = (name: string) => {
  const plain = name.replaceAll(/\W/gu, "_");
  return /^\d/u.test(plain) ? `_${plain}` : plain;
};

/**
 * The request an operation's call becomes: its path a template of the operation's own, its path
 * parameters and the values of a repeated query in `params` for connect to fill in, so none of
 * them reaches a span; the site's cloud id is `{cloudId}`, which the site's `send` fills; its query
 * and its body.
 */
export const requestOf = (
  table: OperationTable,
  operation: Operation,
  given: Readonly<Record<string, unknown>>,
  root: string
): Omit<ServiceCall, "account"> => {
  let path = `${table.root === "api" ? "" : root}${operation.path}`;
  const params: Record<string, string> = {};
  for (const param of operation.params) {
    if (param.in === "site") {
      path = path.replace(`{${param.name}}`, "{cloudId}");
    } else if (param.in === "path") {
      const name = placeholderOf(param.name);
      path = path.replace(`{${param.name}}`, `{${name}}`);
      params[name] = String(given[param.name]);
    }
  }
  const query = Object.fromEntries(
    operation.params
      .filter((param) => param.in === "query" && !repeated(param, given))
      .flatMap((param) => {
        const value = queryValue(given[param.name]);
        return value === undefined ? [] : [[param.name, value]];
      })
  );
  // A list Atlassian takes as the name repeated goes in the path's own query, which
  // connect keeps: its query map holds one value per name.
  const repeats = operation.params
    .filter((param) => repeated(param, given))
    .flatMap((param) => {
      const values = given[param.name];
      return (Array.isArray(values) ? values : []).map(
        (each: unknown, index) => {
          const value = queryValue(each) ?? "";
          // Connect refuses a param that is empty, `.` or `..`, though in a query such an item is
          // a value Atlassian reads; it holds nothing of anyone's, so it goes in the template.
          if (NOT_A_PARAM.has(value)) {
            return `${encodeURIComponent(param.name)}=${value}`;
          }
          const name = `${placeholderOf(param.name)}_${index}`;
          params[name] = value;
          return `${encodeURIComponent(param.name)}={${name}}`;
        }
      );
    });
  if (repeats.length > 0) {
    path = `${path}?${repeats.join("&")}`;
  }
  return {
    method: operation.method,
    params: Object.keys(params).length === 0 ? undefined : params,
    path,
    ...(Object.keys(query).length === 0 ? {} : { query }),
    ...(operation.body === "json" && given.body !== undefined
      ? { body: given.body }
      : {}),
    ...(operation.body === "multipart"
      ? { bytes: multipart(filesOf(given.files), formOf(given.form)) }
      : {}),
    ...(operation.body === "bytes" ? { bytes: fileOf(given.file) } : {}),
  };
};
