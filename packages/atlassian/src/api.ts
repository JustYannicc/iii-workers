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
    readonly in: "path" | "query" | "site";
    readonly required: boolean;
    /** A list sent as the name repeated (`id=1&id=2`) rather than comma-joined. */
    readonly repeat?: boolean;
  }[];
  /** The scope sets any one of which lets an OAuth token call it; empty when none is named. */
  readonly scopes: readonly (readonly string[])[];
  /** Whether a successful answer is a file's bytes. */
  readonly file: boolean;
  /** Whether a person's OAuth sign-in may call it at all, not only an app's credential. */
  readonly oauth: boolean;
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
  /** "site": paths go under the site's prefix; "api": from api.atlassian.com itself. */
  readonly root?: "site" | "api";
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
  /** One download as that account: a file's bytes, for an operation that answers one. */
  readonly download?: (
    request: Omit<ServiceCall, "account">
  ) => Effect.Effect<
    { readonly base64: string; readonly content_type: string | null },
    F,
    R
  >;
}

/** Why an operation is not sent, and what would let it be. */
export interface Refusal {
  readonly reason: string;
  readonly route: string;
}

/**
 * Why `operation` cannot be called with a token granted `scopes`: none of the scope sets
 * Atlassian names for it is within them. Calling it anyway would be refused with 401, and two
 * refusals in a row make connect mark the sign-in broken, so it is refused here, unsent.
 */
export const scopeRefusal = (
  operation: Operation,
  scopes: readonly string[],
  worker: string
): Refusal | undefined => {
  if (!operation.oauth) {
    return {
      reason:
        "Atlassian offers it only to an app's own credential (Connect, Forge) or to basic authentication, not to a person's sign-in.",
      route: `An app credential or an API token account for ${worker} through connect.`,
    };
  }
  if (
    operation.scopes.length === 0 ||
    operation.scopes.some((set) => set.every((scope) => scopes.includes(scope)))
  ) {
    return undefined;
  }
  const cheapest =
    operation.scopes.toSorted((a, b) => a.length - b.length)[0] ?? [];
  const missing = cheapest.filter((scope) => !scopes.includes(scope));
  return {
    reason: `It needs ${missing.join(" and ")}, which the ${worker} service does not ask for.`,
    route: `${missing.join(" and ")} added to the ${worker} service's scopes; every account then signs in again.`,
  };
};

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
const dotSegment = (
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

// An operation that documents no answer (204) answers null, whatever comes back.
const answersNothing = (operation: Operation) =>
  JSON.stringify(operation.output) === JSON.stringify({ type: "null" });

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

/** The request an operation's call becomes: its path filled, its query and its body. */
const requestOf = (
  table: OperationTable,
  operation: Operation,
  given: Readonly<Record<string, unknown>>,
  root: string
): Omit<ServiceCall, "account"> => {
  // The site's cloud id, for a path that names it (the Operations API's).
  const cloudId = decodeURIComponent(root.split("/").at(-1) ?? "");
  let path = `${table.root === "api" ? "" : root}${operation.path}`;
  for (const param of operation.params) {
    if (param.in === "site") {
      path = path.replace(`{${param.name}}`, encodeURIComponent(cloudId));
    } else if (param.in === "path") {
      path = path.replace(
        `{${param.name}}`,
        encodeURIComponent(String(given[param.name]))
      );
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
        (each: unknown) =>
          `${encodeURIComponent(param.name)}=${encodeURIComponent(queryValue(each) ?? "")}`
      );
    });
  if (repeats.length > 0) {
    path = `${path}?${repeats.join("&")}`;
  }
  return {
    method: operation.method,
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
  /**
   * The scopes the product's service asks for. An operation none of whose scope sets is within
   * them fails with `refuse`, unsent; so does one answering a file when `at` gives no download.
   */
  readonly scopes?: readonly string[];
  readonly refuse?: (operation: Operation, refusal: Refusal) => F;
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
        const refusal =
          dotSegment(operation, given) ??
          (options.scopes === undefined
            ? undefined
            : scopeRefusal(operation, options.scopes, table.worker));
        if (refusal !== undefined) {
          log.set({ [table.worker]: { refused: refusal.reason } });
          return yield* options.refuse === undefined
            ? Effect.die(new Error(refusal.reason))
            : Effect.fail(options.refuse(operation, refusal));
        }
        const at = yield* options.at(given, keys);
        const request = requestOf(table, operation, given, at.root);
        if (operation.file) {
          if (at.download === undefined) {
            const noDownload = {
              reason:
                "It answers with a file's bytes, and this worker gives no download.",
              route: "A download through connect's service.download.",
            };
            return yield* options.refuse === undefined
              ? Effect.die(new Error(noDownload.reason))
              : Effect.fail(options.refuse(operation, noDownload));
          }
          return yield* at.download(request);
        }
        const answer = yield* at.send(request);
        return answersNothing(operation) ? null : (answer ?? null);
      })
    );
  });
  return implementations;
};
