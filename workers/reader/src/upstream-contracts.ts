// The functions of other iii workers the reader calls, as contracts. Only the fields the reader
// uses are declared; the workers' own pages have the rest.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const Headers = Schema.Record(Schema.String, Schema.Unknown);

export const webFetch = defineFunction({
  description: "Outbound HTTP with an SSRF guard (iii's web worker).",
  id: "web::fetch",
  input: Schema.Struct({
    follow_redirects: Schema.Literal(false),
    headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    max_bytes: Schema.Int,
    response_format: Schema.Literal("base64"),
    timeout_ms: Schema.Int,
    url: Schema.String,
  }),
  // The worker leaves absent fields out; null is accepted as well, at no cost.
  output: Schema.Struct({
    body: Schema.optionalKey(Schema.NullOr(Schema.String)),
    bytes_truncated: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    headers: Schema.optionalKey(Schema.NullOr(Headers)),
    message: Schema.optionalKey(Schema.NullOr(Schema.String)),
    ok: Schema.Boolean,
    status: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
});

// `block_ads` is left out on purpose: with it, browser 0.3.10 never answers (docs/upstream.md).
// So is `format`: the browser pays for that rendering first, out of the 64 KiB it gives the HTML.
const browserInput = Schema.Struct({
  include_html: Schema.Boolean,
  network_idle: Schema.Boolean,
  timeout: Schema.Int,
  url: Schema.String,
  wait: Schema.Int,
});
const browserOutput = Schema.Struct({
  error: Schema.optionalKey(Schema.NullOr(Schema.String)),
  html: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export const dynamicFetch = defineFunction({
  description: "Render a page in Chrome (iii's browser worker).",
  id: "browser::dynamic-fetch",
  input: browserInput,
  output: browserOutput,
});
export const stealthyFetch = defineFunction({
  description:
    "Render a page in Chrome, hiding the automation (iii's browser worker).",
  id: "browser::stealthy-fetch",
  input: browserInput,
  output: browserOutput,
});

export const Body = Schema.Struct({
  text: Schema.String,
  total_chars: Schema.optionalKey(Schema.Int),
  truncated: Schema.optionalKey(Schema.Boolean),
});
export const pdfToMarkdown = defineFunction({
  description: "A PDF's text as Markdown (iii's pdf worker).",
  id: "pdf::to-markdown",
  input: Schema.Struct({
    bytes_base64: Schema.String,
    max_chars: Schema.Int,
    profile: Schema.Literal("compact"),
  }),
  output: Schema.Struct({
    body: Body,
    page_count: Schema.optionalKey(Schema.Int),
    pages_needing_ocr: Schema.optionalKey(Schema.Array(Schema.Int)),
  }),
});
export const documentToMarkdown = defineFunction({
  description: "An office document's text as Markdown (iii's document worker).",
  id: "document::to-markdown",
  input: Schema.Struct({
    bytes_base64: Schema.String,
    file_name: Schema.String,
    max_chars: Schema.Int,
  }),
  output: Schema.Struct({
    body: Body,
    format: Schema.optionalKey(Schema.String),
  }),
});
