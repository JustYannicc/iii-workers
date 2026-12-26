/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The lines the worker and the program inside a tool's container (container/inside.ts) say to each
// other over that program's input and output, one JSON object each.
import { Schema } from "effect";

/** One request a tool makes of its service. */
export const Ask = Schema.Struct({
  accept: Schema.String,
  /** Base64; empty when it has none. */
  body: Schema.String,
  content_type: Schema.String,
  id: Schema.Int,
  // Node reads no longer one from a tool: a line with one was not written by container/inside.ts.
  method: Schema.String.check(Schema.isMaxLength(20)),
  url: Schema.String,
});
export type Ask = typeof Ask.Type;

/** How the tool ended, and what it printed. */
export const Done = Schema.Struct({
  code: Schema.Int,
  cut: Schema.Boolean,
  stderr: Schema.String,
  stdout: Schema.String,
});
export type Done = typeof Done.Type;

const Said = Schema.fromJsonString(
  Schema.Union([Schema.Struct({ ask: Ask }), Schema.Struct({ done: Done })])
);
export type Said = typeof Said.Type;
export const readSaid = Schema.decodeUnknownOption(Said);

export interface Reply {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly status: number;
}

/** A frame as one line: a reader of lines ends one at these two characters as well. */
export const lineOf = (told: Told) =>
  JSON.stringify(told)
    .replaceAll("\u2028", String.raw`\u2028`)
    .replaceAll("\u2029", String.raw`\u2029`);

export type Told =
  | { readonly answer: Reply & { readonly id: number } }
  | {
      readonly start: {
        readonly args: readonly string[];
        readonly env: Readonly<Record<string, string>>;
        readonly files: Readonly<Record<string, string>>;
        readonly most: number;
        readonly program: string;
      };
    };
