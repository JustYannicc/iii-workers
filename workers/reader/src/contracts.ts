/* oxlint-disable no-redeclare -- a schema and its type share one name, as Effect schemas do */
// What the worker offers. The engine shows the JSON Schemas derived from these, and a worker
// that calls reader::read imports this file. reader::web::fetch is web's: the web worker asks it
// first when its `page_reader` setting names this worker.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

/** What the link turned out to be. */
export const Kind = Schema.Literals([
  "page",
  "pdf",
  "document",
  "video",
  "audio",
  "post",
  "text",
]);
export type Kind = typeof Kind.Type;

/** One thing the reader tried on the way, in order. A failed step is why a later one ran. */
export const Step = Schema.Struct({
  ms: Schema.Int,
  note: Schema.String,
  ok: Schema.Boolean,
  step: Schema.String,
});
export type Step = typeof Step.Type;

/** Why a link could not be read. Callers branch on this, not on the message. */
export const Reason = Schema.Literals([
  "not_a_link",
  "blocked_address",
  "not_found",
  "refused",
  "no_text",
  "too_large",
  "timeout",
  "unavailable",
  "failed",
]);
export type Reason = typeof Reason.Type;

export class ReadFailed extends Schema.TaggedError<ReadFailed>()("ReadFailed", {
  link: Schema.String,
  message: Schema.String,
  reason: Reason,
  steps: Schema.Array(Step),
}) {}

const Input = Schema.Struct({
  fresh: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Read it again even if a kept copy or a remembered failure exists. Leave out unless the page has changed or a failure may have passed.",
    })
  ),
  link: Schema.String.annotate({
    description:
      "The http(s) link to read: an article, a PDF or office file, a video or audio page, a post on X.",
  }),
  max_chars: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ maximum: 2_000_000, minimum: 500 })
    ).annotate({
      description:
        "The most characters of text to return in this answer. The default is a setting.",
    })
  ),
  offset: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "Where in the text to start, in characters. Pass the next_offset of the answer before to read on.",
    })
  ),
  timestamps: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "For video and audio: start every paragraph of the transcript with its time, as [m:ss] or [h:mm:ss].",
    })
  ),
  wait_seconds: Schema.optionalKey(
    Schema.Finite.check(
      Schema.isBetween({ maximum: 3600, minimum: 0 })
    ).annotate({
      description:
        "How long to wait for the text before answering with status working. Keep it under the timeout of your own call. The default is a setting.",
    })
  ),
});

const Done = Schema.Struct({
  author: Schema.NullOr(Schema.String),
  cached: Schema.Boolean.annotate({
    description: "True when this text was kept from an earlier read.",
  }),
  complete: Schema.Boolean.annotate({
    description:
      "False when part of it is known to be missing; the warnings say what. Such a read is not kept.",
  }),
  description: Schema.NullOr(Schema.String).annotate({
    description:
      "The page's or video's own summary of itself, when it gives one.",
  }),
  duration_seconds: Schema.NullOr(Schema.Finite),
  id: Schema.String.annotate({
    description:
      "Random id shared by callers of this read. Reading the link anew gives a new id.",
  }),
  kind: Kind.annotate({
    description:
      "What the link turned out to be: page, pdf, document (office file or e-book), video, audio, post (on X) or text.",
  }),
  language: Schema.NullOr(Schema.String),
  link: Schema.String.annotate({ description: "The link as it was given." }),
  next_offset: Schema.NullOr(Schema.Int).annotate({
    description:
      "Null when the text ends here. Otherwise the text goes on: call again with this as offset.",
  }),
  notes: Schema.Array(Schema.String).annotate({
    description:
      "Facts about the read that do not limit trust: how it was read, how many pages.",
  }),
  offset: Schema.Int,
  paywalled: Schema.Boolean.annotate({
    description:
      "True when the publisher marks it as not free to read: the text is then only the part shown before the paywall.",
  }),
  published: Schema.NullOr(Schema.String),
  read_at: Schema.String.annotate({
    description: "When it was read, ISO 8601.",
  }),
  site: Schema.NullOr(Schema.String),
  status: Schema.Literal("done").annotate({
    description: "done: the text is in this answer.",
  }),
  steps: Schema.Array(Step).annotate({
    description:
      "What the reader tried, in order, each with its time and what it gave. A failed step is why a later one ran.",
  }),
  text: Schema.String.annotate({
    description:
      "What it says, as Markdown. For video and audio, the transcript.",
  }),
  title: Schema.NullOr(Schema.String),
  total_chars: Schema.Int.annotate({
    description:
      "Characters in the whole text, of which this answer holds a part.",
  }),
  url: Schema.String.annotate({
    description: "Where the text came from, after redirects.",
  }),
  redirect_chain: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "The addresses the link led through before url, in order, where the reader followed them.",
    })
  ),
  warnings: Schema.Array(Schema.String).annotate({
    description:
      "Read these before trusting the text: what is missing, what may be wrong (a transcript made by a speech model, a page that may not be whole).",
  }),
});
export type Done = typeof Done.Type;

const Working = Schema.Struct({
  elapsed_seconds: Schema.Finite,
  expected_seconds: Schema.NullOr(Schema.Finite).annotate({
    description:
      "A rough guess of the seconds the current stage still needs, when the reader can tell.",
  }),
  hint: Schema.String.annotate({ description: "What to do next." }),
  id: Schema.String.annotate({
    description:
      "Random id shared by callers of this read. Match input.id on reader::on-read-finished.",
  }),
  kind: Schema.NullOr(Kind),
  link: Schema.String,
  stage: Schema.String.annotate({
    description: "What the reader is doing right now.",
  }),
  status: Schema.Literal("working").annotate({
    description:
      "working: wait for reader::on-read-finished with this id or call again with the same link.",
  }),
  steps: Schema.Array(Step),
});
export type Working = typeof Working.Type;

export const read = defineFunction({
  title: "Read a link",
  description:
    "Read a link with web::fetch (format markdown, offset 0) first, and call this when an answer with text is not marked page_reader: true, carries no reader_error (which says why the reader could not read it), and is not a whole plain article: a video or audio page, a PDF or office file, a post on X, a thin or cut text, or a refusal (a sign-in, bot check or consent page, an HTTP 401, 403 or 429). Reads one http(s) link and returns what it says as Markdown: a web page (in a real browser when it needs one), a PDF or office file, a video or audio page (its captions, or a transcript made from the audio), or a post on X. It answers status done with the text, its title, url and kind, or status working when the read takes longer than wait_seconds. Then call again with the same link as often as needed, each call joining the same read; or, if you can observe, observe reader::on-read-finished filtered on input.id = the id of the working answer, call once more when the observer is active, and if it still says working call again when the event comes. A long text comes in parts: while next_offset is not null, call again with offset set to it. Check complete, paywalled and warnings before relying on the text. It fails with ReadFailed and a reason: not_a_link (it does not search), blocked_address, not_found, refused (a short page it recognises as a sign-in page, a bot check or a consent wall, or an HTTP 4xx refusal; a short page it cannot place is read, and under minWords words carries a warning that it may need a sign-in or is likely not whole), no_text (a scan, a live stream), too_large, timeout, unavailable (a worker or tool is missing: call reader::status) or failed. A failure is remembered for a short while; pass fresh: true to try again, which a failure younger than the retryFailedSeconds setting (30 by default) ignores.",
  error: ReadFailed,
  id: "reader::read",
  // It keeps what it read as a cache on the worker's own disk, and reaches nobody else.
  onBehalf: "nobody_else",
  input: takesOnly(Input),
  output: Schema.Union([Done, Working]),
});

const ReadFinished = Schema.Struct({
  at: Schema.String.annotate({ description: "When the read ended, ISO 8601." }),
  event_id: Schema.String.annotate({
    description: "Stable across deliveries of this read's one event.",
  }),
  id: Schema.String.annotate({
    description: "The random id in the working answer.",
  }),
  kind: Schema.NullOr(Kind),
  reason: Schema.NullOr(Reason).annotate({
    description: "The failure's name, or null on success.",
  }),
  status: Schema.Literals(["done", "failed"]),
});

export const onReadFinished = defineFunction({
  description:
    "Raised once when a read that answered working ends, including failure or timeout. Observe it after a working answer, filtered on input.id = that answer's id. Nothing is replayed, so call once more when the observer is active, in case the read ended meanwhile, and then wait for the event. Call web::fetch or reader::read again with the same link without fresh for the result. If the worker stops mid-read no event comes, then read once more.",
  id: "reader::on-read-finished",
  input: ReadFinished,
  output: ReadFinished,
  private: true,
});

/**
 * The part of a web::fetch request the reader looks at. web sends the link, the format, the
 * method, the caller's content-negotiation headers, `offset` when the caller pages, the resolved
 * `max_bytes` and the reader's share of the caller's time; a caller that is not web may send more,
 * and often null for an option it leaves out.
 */
export const FetchRequest = Schema.Struct({
  url: Schema.String.annotate({ description: "The link to read." }),
  format: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["markdown", "text", "html"])).annotate({
      description: "The page-reading format the caller asked web::fetch for.",
    })
  ),
  headers: Schema.optionalKey(
    Schema.NullOr(Schema.Record(Schema.String, Schema.String)).annotate({
      description:
        "The caller's content-negotiation headers, as web forwards them. Ignored: a link is read the same way whatever they say.",
    })
  ),
  timeout_ms: Schema.Int.annotate({
    description:
      "The caller's time, resolved by web: the reader answers within it.",
  }),
  max_bytes: Schema.Int.annotate({
    description: "The most bytes of text to return, resolved by web.",
  }),
  offset: Schema.optionalKey(
    Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
      description:
        "Where in the reader's body to start (its heading and text), in bytes of UTF-8: the next_offset of the answer before. With it, the answer is that window of at most max_bytes and its next_offset.",
    })
  ),
  content_filter: Schema.optionalKey(Schema.Unknown),
  target_elements: Schema.optionalKey(
    Schema.NullOr(Schema.Array(Schema.String))
  ),
  excluded_tags: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  include_links: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  include_media: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  fresh: Schema.optionalKey(
    Schema.NullOr(Schema.Boolean).annotate({
      description:
        "Read the link again rather than answer from a kept copy or a remembered failure (web::fetch's fresh, on the first window).",
    })
  ),
});
export type FetchRequest = typeof FetchRequest.Type;

/** What the read was, which web passes on under `reader`: what reader::read gives as fields. */
export const ReadDetails = Schema.Struct({
  kind: Kind,
  // Left out where the read does not know them.
  site: Schema.optional(Schema.String),
  author: Schema.optional(Schema.String),
  published: Schema.optional(Schema.String),
  duration_seconds: Schema.optional(Schema.Finite),
  complete: Schema.Boolean,
  paywalled: Schema.Boolean,
  warnings: Schema.Array(Schema.String),
});
export type ReadDetails = typeof ReadDetails.Type;

/** The link read: a web::fetch success envelope whose body is the text. */
export const Read = Schema.Struct({
  ok: Schema.Literal(true),
  status: Schema.Int,
  status_text: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  body: Schema.String.annotate({
    description:
      "What the link says, as Markdown, under a short heading with its title, source and what limits trust in it.",
  }),
  content_type: Schema.String.annotate({
    description: "What the link turned out to be, as a media type.",
  }),
  transformed: Schema.Literal("markdown"),
  bytes_truncated: Schema.Boolean,
  redirect_chain: Schema.optionalKey(Schema.Array(Schema.String)),
  next_offset: Schema.optionalKey(
    Schema.NullOr(Schema.Int).annotate({
      description:
        "With offset: where the reader's body goes on, in bytes of UTF-8, or null at its end.",
    })
  ),
  final_url: Schema.optionalKey(
    Schema.String.annotate({
      description: "Where the text came from, when that is not the link asked.",
    })
  ),
  reader: Schema.optionalKey(
    ReadDetails.annotate({
      description:
        "What the read was: its kind, site, author, date and length, whether it is complete or paywalled, and its warnings.",
    })
  ),
});
export type Read = typeof Read.Type;

/** Still reading when the caller's time ran out: a web::fetch timeout that says to call again. */
export const StillReading = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.Literal("timeout"),
  message: Schema.String,
});
export type StillReading = typeof StillReading.Type;

/**
 * A later window the reader could not read this time, though it may next time: web returns an error
 * rather than its plain fetch, whose offsets count another text.
 */
export const Unread = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.Literal("failed"),
  message: Schema.String,
});
export type Unread = typeof Unread.Type;

/**
 * The first window of a link the reader could not read: why, as its reason (`timed_out` for a read
 * that ran out of time, since web takes `timeout` for still reading). web answers with its plain
 * fetch and this beside it, as `reader_error`.
 */
export const Failed = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.Literals([
    "not_a_link",
    "blocked_address",
    "not_found",
    "refused",
    "no_text",
    "too_large",
    "timed_out",
    "unavailable",
    "failed",
  ]),
  message: Schema.String,
});
export type Failed = typeof Failed.Type;

/** Left to web: a link that is not the reader's to read (another caller, web's own options). */
export const Pass = Schema.Struct({ pass: Schema.Literal(true) });
export type Pass = typeof Pass.Type;

export const fetch = defineFunction({
  callerBound: true,
  description:
    "The web worker's page reader. web::fetch asks it in page-reading mode when web's page_reader setting names this worker; it answers with web::fetch's envelope (what the read was under reader), says why it could not read the link, or passes. Call web::fetch, not this.",
  id: "reader::web::fetch",
  // It keeps what it read as a cache on the worker's own disk, and reaches nobody else.
  onBehalf: "nobody_else",
  input: FetchRequest,
  internal: true,
  output: Schema.Union([Read, StillReading, Unread, Failed, Pass]),
});

const Ability = Schema.Struct({
  note: Schema.String,
  ready: Schema.Boolean,
  reads: Schema.String,
});

export const status = defineFunction({
  title: "Check what can be read",
  description:
    "Says what reader::read can read on this engine right now: pages, pages that need a browser, PDFs, office files, video and audio, posts. Each entry says what it depends on and, when it is not ready, what is missing. Call it when a read fails with reason unavailable.",
  id: "reader::status",
  input: Schema.Struct({}),
  output: Schema.Struct({ abilities: Schema.Array(Ability) }),
  readOnly: true,
});
