// Atlassian's REST APIs as typed functions, from the operation tables scripts/openapi.ts writes
// out of Atlassian's own OpenAPI documents: one function per operation, `<worker>::<segment>::
// <operation>` (`jira::api::get-issue`), its input the operation's path and query parameters and
// body as Atlassian documents them, plus `account` and `site`. Reads are marked readOnly; every
// other operation is a write. The answer is Atlassian's JSON as it comes: Atlassian's documents
// describe it, and its documented shapes are too loose for this worker to stand behind field by
// field, so a function that read them strictly would refuse real answers.
import type { JsonSchema } from "effect";
import { Effect, Schema, SchemaRepresentation } from "effect";
import { defineFunction, EvlogLogger, implement } from "iii-effect";
import type { ServiceCall } from "signalbox-connect/service";

/** One operation, as scripts/openapi.ts writes it. */
export interface Operation {
  readonly name: string;
  readonly operationId: string;
  readonly method: ServiceCall["method"];
  readonly path: string;
  readonly summary: string;
  readonly effect: "read" | "write";
  readonly body: "json" | "multipart" | "bytes" | "none";
  /** The area of the API it belongs to, as Atlassian tags it (Issues, Sprint). */
  readonly tag: string;
  readonly params: readonly {
    readonly name: string;
    readonly in: "path" | "query";
    readonly required: boolean;
  }[];
  readonly scopes: readonly string[];
  readonly experimental: boolean;
  readonly input: JsonSchema.JsonSchema & {
    readonly properties?: Record<string, JsonSchema.JsonSchema>;
  };
  /** The answer as documented, read leniently: nothing required, nulls allowed. */
  readonly output: JsonSchema.JsonSchema;
}

/** One document's operations, with the definitions their inputs share. */
export interface OperationTable {
  readonly document: string;
  readonly title: string;
  readonly url: string;
  readonly sha256: string;
  readonly worker: string;
  readonly segment: string;
  readonly defs: JsonSchema.Definitions;
  readonly operations: readonly Operation[];
  readonly loosened: readonly string[];
}

/** Where a call goes, as each product's site lookup answers it. */
export interface Sender<F, R> {
  /** The site's prefix every document's paths go under, `/ex/jira/<cloud id>`. */
  readonly root: string;
  /** One request as the account the site was chosen for. */
  readonly send: (
    request: Omit<ServiceCall, "account">
  ) => Effect.Effect<unknown, F, R>;
}

const ROOT_FIELDS = {
  account: {
    description:
      "Which connected Atlassian account to use, such as work. Leave out for the default account.",
    type: "string",
  },
  site: {
    description:
      "Which site to use: its name (example), its address (example.atlassian.net) or its cloud id. Leave out when the account reaches one site.",
    type: "string",
  },
};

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

// The input's file, already checked against the contract.
const fileOf = (file: unknown) =>
  Schema.decodeUnknownOption(
    Schema.Struct({ base64: Schema.String, content_type: Schema.String })
  )(file).pipe((decoded) =>
    decoded._tag === "Some" ? decoded.value : { base64: "", content_type: "" }
  );

// An operation that documents no answer (204) answers null, whatever comes back.
const answersNothing = (operation: Operation) =>
  JSON.stringify(operation.output) === JSON.stringify({ type: "null" });

/** A multipart/form-data body holding `files` under the field `file`, as Atlassian takes uploads. */
export const multipart = (files: readonly Upload[]) => {
  const boundary = `atlassian-${crypto.randomUUID()}`;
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
      ...parts,
      Buffer.from(`--${boundary}--\r\n`),
    ]).toString("base64"),
    content_type: `multipart/form-data; boundary=${boundary}`,
  };
};

/**
 * The functions of `table`: their contracts, and their implementations on `at`, which resolves
 * the call's account and site. `failure` is the product's failure schema.
 */
export const apiFunctions = <F, R>(options: {
  readonly table: OperationTable;
  readonly failure: Schema.Codec<F, unknown>;
  readonly at: (
    input: { readonly account?: string; readonly site?: string },
    keys: Readonly<Record<string, string>>
  ) => Effect.Effect<Sender<F, R>, F, R>;
}) => {
  const { table } = options;
  const [first] = table.operations;
  if (first === undefined) {
    return [];
  }
  const roots: JsonSchema.JsonSchema[] = table.operations.map((operation) => ({
    ...operation.input,
    properties: { ...ROOT_FIELDS, ...operation.input.properties },
  }));
  // Inputs and answers in one import, so the definitions they share are read once.
  const imported = SchemaRepresentation.fromJsonSchemaMultiDocument(
    {
      definitions: table.defs,
      dialect: "draft-2020-12",
      schemas: [
        roots[0] ?? {},
        ...roots.slice(1),
        ...table.operations.map((operation) => operation.output),
      ],
    },
    { patterns: "ignore" }
  );
  const count = table.operations.length;
  const implementations = table.operations.map((operation, index) => {
    const input = imported[index] ?? Schema.Record(Schema.String, Schema.Json);
    const output = imported[count + index] ?? Schema.Json;
    const contract = defineFunction({
      description: `${operation.summary} Atlassian's ${operation.method} ${operation.path}, from ${table.title}.`,
      error: options.failure,
      id: `${table.worker}::${table.segment}::${operation.name}`,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- imported from the operation's documented parameters, an object of them; the handler reads it as one
      input: input as Schema.Codec<Record<string, unknown>, unknown>,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- imported from the operation's documented answer, read leniently; JSON either way
      output: output.annotate({
        description: `Atlassian's answer to ${operation.operationId}, as its documentation describes it: nothing in it is promised, and any value may be null.`,
      }) as Schema.Codec<unknown, unknown>,
      ...(operation.effect === "read" ? { readOnly: true } : {}),
    });
    return implement(contract, (given) =>
      Effect.gen(function* callOperation() {
        const log = yield* EvlogLogger;
        // The ids in the path are what the call is about; they go on the wide event.
        const keys = Object.fromEntries(
          operation.params
            .filter((param) => param.in === "path")
            .map((param) => [param.name, String(given[param.name])])
        );
        log.set({ [table.worker]: { operation: operation.name } });
        const at = yield* options.at(given, keys);
        let path = `${at.root}${operation.path}`;
        for (const param of operation.params) {
          if (param.in === "path") {
            path = path.replace(
              `{${param.name}}`,
              encodeURIComponent(String(given[param.name]))
            );
          }
        }
        const query = Object.fromEntries(
          operation.params
            .filter((param) => param.in === "query")
            .flatMap((param) => {
              const value = queryValue(given[param.name]);
              return value === undefined ? [] : [[param.name, value]];
            })
        );
        const request: Omit<ServiceCall, "account"> = {
          method: operation.method,
          path,
          ...(Object.keys(query).length === 0 ? {} : { query }),
          ...(operation.body === "json" && given.body !== undefined
            ? { body: given.body }
            : {}),
          ...(operation.body === "multipart"
            ? { bytes: multipart(filesOf(given.files)) }
            : {}),
          ...(operation.body === "bytes" ? { bytes: fileOf(given.file) } : {}),
        };
        const answer = yield* at.send(request);
        return answersNothing(operation) ? null : (answer ?? null);
      })
    );
  });
  return implementations;
};
