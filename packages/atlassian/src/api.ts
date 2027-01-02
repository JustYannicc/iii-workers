// Atlassian's REST APIs as typed functions, from the operation tables scripts/openapi.ts writes
// out of Atlassian's own OpenAPI documents: one function per operation, `<worker>::<segment>::
// <operation>` (`jira::api::get-issue`), its input the operation's path and query parameters and
// body as Atlassian documents them, plus `account` and `site`. Reads are marked readOnly; every
// other operation is a write. The answer is Atlassian's JSON as it comes: Atlassian's documents
// describe it, and its documented shapes are too loose for this worker to stand behind field by
// field, so a function that read them strictly would refuse real answers. One in another form than
// documented is passed on as it came, and the wide event says that it was.
import type { ReadingPost, ServiceCall } from "connect/service";
import { Schema } from "effect";
import type { Effect, JsonSchema } from "effect";
import { defineFunction, implement } from "iii-effect";

import { callOperation } from "./call.ts";
import type { Calling } from "./call.ts";
import { deprecationOf, deprecationSaid } from "./deprecated.ts";
import { replacesSaid } from "./replaces.ts";
import { schemasOf } from "./schemas.ts";
import { beginsTask, begunSaid, TaskFailed } from "./tasks.ts";
import type { Begun } from "./tasks.ts";

export { multipart } from "./request.ts";

/** An input's JSON Schema: its fields by name. */
export type InputSchema = JsonSchema.JsonSchema & {
  readonly properties?: Readonly<Record<string, JsonSchema.JsonSchema>>;
};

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
  /** Flagged as deprecated in the document the table is made from. */
  readonly deprecated?: true;
  readonly input: InputSchema;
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
  /** The account the site was chosen for, by its name on connect: `send` and `download` act as it. */
  readonly account?: string | undefined;
  /** One request as the account the site was chosen for. */
  readonly send: (
    request: Omit<ServiceCall, "account"> | Omit<ReadingPost, "account">
  ) => Effect.Effect<unknown, F, R>;
  /** One download as that account: a file's bytes, for an operation that answers one. */
  readonly download?: (request: Omit<ServiceCall, "account">) => Effect.Effect<
    {
      readonly base64: string;
      readonly blanked?: true;
      readonly content_type: string | null;
    },
    F,
    R
  >;
  /** One write that may begin a task (`begins`), for a table with such operations. */
  readonly begin?: (
    request: Omit<ServiceCall, "account">
  ) => Effect.Effect<Begun, F, R>;
}

/** Why an operation is not sent, and what would let it be. */
export interface Refusal {
  readonly reason: string;
  readonly route: string;
}

/** An operation's function id. */
export const idOf = (table: OperationTable, operation: Operation) =>
  `${table.worker}::${table.segment}::${operation.name}`;

/** Atlassian's own words for an operation that goes, which our sentence says in full. */
const GOING =
  /^Currently being removed\. |(?:This endpoint is )?Deprecated(?: and will be removed on| from)?(?: <b>[^<]*<\/b>)?\.(?: Please)?(?: Use (?:POST )?`?\/[\w/]+`? instead\.)?/giu;

/** The most characters iii-effect takes in a title. */
const TITLE_LENGTH = 40;

/** A title, or none when it is longer than a title may be: the id stands there then. */
export const titled = (title: string) =>
  title.length <= TITLE_LENGTH ? title : undefined;

/**
 * What a person calls an operation: Atlassian's summary where that is one short line, else its name
 * in words.
 */
export const titleOf = ({ name, summary }: Operation) => {
  const said = summary.replaceAll(GOING, "").trim().replace(/\.$/u, "");
  return said !== "" && said.length <= TITLE_LENGTH && !/[.<`]/u.test(said)
    ? said
    : `${name.slice(0, 1).toUpperCase()}${name.slice(1).replaceAll("-", " ")}`;
};

/**
 * What an operation does, in Atlassian's words, and where it is documented; first, for one that
 * goes, until when it works and what to use instead, and after the summary what a call replaces.
 */
export const describedBy = (table: OperationTable, operation: Operation) => {
  const deprecation = deprecationOf(table, operation);
  const about =
    deprecation === undefined
      ? operation.summary
      : [
          deprecationSaid(deprecation),
          operation.summary.replaceAll(GOING, "").trim(),
        ]
          .filter((each) => each !== "")
          .join(" ");
  const replaces = replacesSaid(table, operation);
  const says =
    replaces.length === 0
      ? about
      : `${about.replace(/[^.!?]$/u, "$&.")} ${replaces.join(" ")}`;
  return `${says} Atlassian's ${operation.method} ${operation.path}, from ${table.title}.`;
};

/** What a function of `operation` can fail with: one that begins a task, with a task that failed too. */
export const failingAs = <F>(
  failure: Schema.Codec<F, unknown>,
  table: OperationTable,
  operation: Operation
): Schema.Codec<F | TaskFailed, unknown> =>
  beginsTask(table, operation) === undefined
    ? failure
    : Schema.Union([failure, TaskFailed]);

/**
 * The functions of `table`: their contracts, and their implementations on `at`, which resolves
 * the call's account and site. `failure` is the product's failure schema.
 */
export const apiFunctions = <F, R>(
  options: Calling<Sender<F, R>, F, R> & { readonly table: OperationTable }
) => {
  const { table } = options;
  if (table.operations.length === 0) {
    return [];
  }
  return schemasOf(table, options).map(({ input, operation, output }) =>
    implement(
      defineFunction({
        description: `${describedBy(table, operation)}${begunSaid(table, operation)}`,
        error: failingAs(options.failure, table, operation),
        id: idOf(table, operation),
        title: titled(titleOf(operation)),
        input,
        output,
        ...(operation.effect === "read" ? { readOnly: true } : {}),
      }),
      (given) => callOperation(options, table, operation, given)
    )
  );
};
