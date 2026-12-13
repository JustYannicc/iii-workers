// reader::web::fetch: the reader behind web::fetch. web asks it about a page-reading request; it
// reads the link within the caller's time and answers with web::fetch's envelope, says it is
// still reading, or passes the link back to web's plain fetch. Callers see web::fetch only.
import { Duration, Effect, Option } from "effect";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import { fetch } from "./contracts.ts";
import type {
  Done,
  Failed,
  FetchRequest,
  Kind,
  Pass,
  Read,
  ReadDetails,
  ReadFailed,
  StillReading,
  Unread,
  Working,
  read,
} from "./contracts.ts";
import { Host } from "./host.ts";
import { readLive } from "./read.ts";

const PASS: Pass = { pass: true };

/** The worker the engine names as the caller of every request it hands over. */
export const WEB = "web";

/** Time kept back from the caller's, for the answer to travel back through web. */
const MARGIN_MS = 3000;

/** What the door gave web for a link: the read it gave windows of, or the note it wrote. */
type Given = { readonly readAt: string } | { readonly note: string };

/**
 * What this process gave web for each link, so a later window comes from the same text as the
 * first: past the first window, a link it gave nothing for was web's own from the first window and
 * is passed; one whose read is gone, or was read again since, is an error, not another text.
 * Bounded, oldest out first; a restart forgets, and then a later window is web's.
 */
const served = new Map<string, Given>();
const MOST_SERVED = 10_000;

const remember = (link: string, given: Given) => {
  served.delete(link);
  served.set(link, given);
  if (served.size > MOST_SERVED) {
    const [oldest] = served.keys();
    if (oldest !== undefined) {
      served.delete(oldest);
    }
  }
};

/** A later window the reader cannot give from the text of the first, as web::fetch's failure. */
const unread = (why: string): Unread => ({
  error: "failed",
  message: `The reader could not read this part of the text now (${why}): call again with the same offset, or read from offset 0.`,
  ok: false,
});

/** The most characters reader::read's contract allows in one answer, which a window keeps to. */
const MOST_CHARS = 2_000_000;

/** The whole call answers this much before the caller's time is out, whatever held it up. */
const DEADLINE_MARGIN_MS = 1000;

const TRUNCATED =
  "\n\n[Content truncated at max_bytes — the page continues beyond this point]";

const KIND_NAMES: Record<Kind, string> = {
  audio: "Audio, its transcript",
  document: "Document",
  page: "Page",
  pdf: "PDF",
  post: "Post",
  text: "Text",
  video: "Video, its transcript",
};

/**
 * Whether the reader takes a request. It answers `markdown` and `text` alike, in Markdown, which is
 * text, and says so in `content_type`: a PDF or a video asked for as text would otherwise come back
 * as bytes or a player page. Raw HTML and web's selection and filtering options are web's to serve,
 * since they are about the page as the site sends it. web forwards none of those; the reader checks
 * again for a caller that is not web.
 */
export const takes = (input: FetchRequest): boolean =>
  input.format !== "html" &&
  (input.content_filter === undefined || input.content_filter === null) &&
  (input.target_elements ?? []).length === 0 &&
  (input.excluded_tags ?? []).length === 0 &&
  input.include_links !== true &&
  input.include_media !== true;

/** How long a read may wait for its text within the caller's `timeout_ms`. */
export const waitSecondsFor = (timeoutMs: number): number =>
  Math.max(0.5, (timeoutMs - Math.min(MARGIN_MS, timeoutMs / 2)) / 1000);

/** The lines above the text: what the link was, and what limits trust in it. */
const heading = (done: Done): string => {
  const lines: string[] = [];
  if (done.title !== null && !done.text.trimStart().startsWith("# ")) {
    lines.push(`# ${done.title}`, "");
  }
  const duration =
    done.duration_seconds === null
      ? null
      : `${Math.round(done.duration_seconds / 60)} min`;
  const about = [
    KIND_NAMES[done.kind],
    done.site,
    done.author === null ? null : `by ${done.author}`,
    done.published,
    duration,
  ].filter((part): part is string => part !== null && part !== "");
  lines.push(`${about.join(" · ")} — ${done.url}`);
  if (done.paywalled) {
    lines.push("> Paywalled: this is only the part shown before the paywall.");
  }
  for (const warning of done.warnings) {
    lines.push(`> ${warning}`);
  }
  return `${lines.join("\n")}\n\n`;
};

/**
 * The longest start of `text` of at most `room` bytes, ending at a line end when one is in its
 * last fifth, so a paragraph is not cut in two where it need not be.
 */
export const fitBytes = (text: string, room: number): string => {
  let cut = text.slice(0, Math.max(0, room));
  while (Buffer.byteLength(cut) > room) {
    const over = Buffer.byteLength(cut) - room;
    cut = cut.slice(0, cut.length - Math.max(1, Math.ceil(over / 4)));
  }
  // Never end on half of a surrogate pair.
  if (/[\uD800-\uDBFF]$/u.test(cut)) {
    cut = cut.slice(0, -1);
  }
  const lineEnd = cut.lastIndexOf("\n");
  return lineEnd > cut.length * 0.8 ? cut.slice(0, lineEnd + 1) : cut;
};

/** An address without its fragment, which never leaves the browser. */
const bare = (address: string) =>
  URL.canParse(address) ? new URL(address).href.split("#")[0] : address;

/** A field the read does not know, left out of what web passes on. */
const known = (text: string | null) =>
  text === null || text === "" ? undefined : text;

/** What the read was, as web passes it on under `reader`: the fields reader::read gives. */
const detailsOf = (done: Done): ReadDetails => ({
  author: known(done.author),
  complete: done.complete,
  duration_seconds: done.duration_seconds ?? undefined,
  kind: done.kind,
  paywalled: done.paywalled,
  published: known(done.published),
  site: known(done.site),
  warnings: done.warnings,
});

/** The success envelope's fields that do not depend on the window. */
const envelopeFields = (done: Done) => {
  const fields: Omit<Read, "body" | "bytes_truncated"> = {
    content_type: "text/markdown",
    headers: {},
    ok: true,
    reader: detailsOf(done),
    status: 200,
    status_text: "OK",
    transformed: "markdown",
  };
  // A link that led elsewhere says where its text came from, through every address on the way.
  const chain = [done.link, ...(done.redirect_chain ?? [])].filter(
    (address, at, all) =>
      bare(address) !== bare(done.url) &&
      all.findIndex((other) => bare(other) === bare(address)) === at
  );
  if (chain.length > 0) {
    return { ...fields, final_url: done.url, redirect_chain: chain };
  }
  return fields;
};

/** A finished read as web::fetch's success envelope, its body at most `maxBytes`. */
export const envelopeOf = (done: Done, maxBytes: number): Read => {
  const head = heading(done);
  // The read itself may hold back the rest already (`next_offset`), or the bytes cut it here.
  const whole =
    done.next_offset === null &&
    Buffer.byteLength(head) + Buffer.byteLength(done.text) <= maxBytes;
  const body = whole
    ? `${head}${done.text}`
    : `${head}${fitBytes(done.text, maxBytes - Buffer.byteLength(head) - Buffer.byteLength(TRUNCATED))}${TRUNCATED}`;
  return { ...envelopeFields(done), body, bytes_truncated: !whole };
};

/** A window of a text: its part, and where the text goes on (null at its end). */
export interface ByteWindow {
  readonly part: string;
  readonly next: number | null;
}

/**
 * The window of `text` of at most `length` bytes of UTF-8 that starts `from` bytes in, both ends on
 * character boundaries, as web cuts its own windows; `next` is where the text goes on, null at its
 * end (`more` says the text goes on beyond `text`). A window shorter than the character at its
 * start holds that character whole, so a caller following `next` always moves on; web keeps a
 * body of one character as it is.
 */
export const byteWindow = (
  text: string,
  from: number,
  length: number,
  more: boolean
): ByteWindow => {
  const bytes = Buffer.from(text);
  // A byte of UTF-8 that continues a character is 0x80 to 0xbf; any other starts one.
  const boundary = (at: number) => {
    const byte = bytes[at] ?? 0;
    return at >= bytes.length || byte < 0x80 || byte > 0xbf;
  };
  let start = Math.min(Math.max(0, from), bytes.length);
  while (!boundary(start)) {
    start += 1;
  }
  let end = Math.min(start + Math.max(0, length), bytes.length);
  while (!boundary(end)) {
    end -= 1;
  }
  if (end === start && start < bytes.length) {
    end += 1;
    while (!boundary(end)) {
      end += 1;
    }
  }
  return {
    next: end < bytes.length || more ? end : null,
    part: bytes.subarray(start, end).toString(),
  };
};

/** A window of a text the door answers with, as web::fetch's envelope. */
const windowEnvelope = (
  fields: Omit<Read, "body" | "bytes_truncated">,
  window: ByteWindow
): Read => ({
  ...fields,
  body: window.part,
  bytes_truncated: window.next !== null,
  next_offset: window.next,
});

/** What the door says of a video or audio link the media worker cannot read on this engine. */
export const mediaUnread = (link: string, why: string): string =>
  `# Video or audio — ${link}\n\nThis link is a video or audio. Its words are read by the media worker (media::transcript), which could not read it on this engine: ${why}\n`;

const CALL_AGAIN =
  "Call web::fetch again with the same url, format and offset: it picks up the same read and returns the text when it is there.";

/** The fields of an envelope of a text the door wrote itself. */
const ownFields: Omit<Read, "body" | "bytes_truncated"> = {
  content_type: "text/markdown",
  headers: {},
  ok: true,
  status: 200,
  status_text: "OK",
  transformed: "markdown",
};

/** The caller's time ran out before the read could even be looked up. */
const lateStart: StillReading = {
  error: "timeout",
  message: `The reader could not answer in time. ${CALL_AGAIN}`,
  ok: false,
};

/** A read still under way when the caller's time ran out. */
export const stillReading = (working: Working): StillReading => {
  const left =
    working.expected_seconds === null
      ? ""
      : `, about ${working.expected_seconds} s left`;
  return {
    error: "timeout",
    message: `Still reading this ${working.kind ?? "link"} (${working.stage}${left}). ${CALL_AGAIN}`,
    ok: false,
  };
};

export const fetchLive = implement(fetch, (input) =>
  Effect.gen(function* readForWeb() {
    const log = yield* EvlogLogger;
    // Only web, which checked the link against its own address guard, hands links over here.
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    if (caller !== WEB) {
      log.set({
        door: { caller: caller ?? "none", outcome: "pass", reason: "not web" },
      });
      return PASS;
    }
    // Never looser than web: a reader whose host may open private addresses reads nothing here.
    if ((yield* Host).allowPrivateAddresses) {
      log.set({
        door: {
          outcome: "pass",
          reason: "READER_ALLOW_PRIVATE_ADDRESSES is on",
        },
      });
      return PASS;
    }
    if (!takes(input)) {
      log.set({
        door: { outcome: "pass", reason: "options web serves itself" },
      });
      return PASS;
    }
    // With `offset`, a window of the body one answer gives (the heading and the reader's text),
    // counted in bytes of UTF-8 as web counts its own.
    const offset = input.offset ?? null;
    const later = offset !== null && offset > 0;
    const given = served.get(input.url);
    if (later && given === undefined) {
      log.set({
        door: { outcome: "pass", reason: "web's from the first window" },
      });
      return PASS;
    }
    if (later && given !== undefined && "note" in given) {
      log.set({ door: { outcome: "media unread" } });
      return windowEnvelope(
        ownFields,
        byteWindow(given.note, offset, input.max_bytes, false)
      );
    }
    const asked: typeof read.input.Type = {
      // Read again only for a first window: a later one keeps to the text the first came from.
      fresh: input.fresh === true && !later,
      link: input.url,
      // Characters never take fewer bytes, so this is enough text; the envelope holds the bytes.
      max_chars: offset === null ? Math.max(500, input.max_bytes) : MOST_CHARS,
      // A transcript comes with the time of each paragraph, so a caller can cite it.
      timestamps: true,
      wait_seconds: waitSecondsFor(input.timeout_ms),
    };
    // The reader's text from its start up to the window's end, in parts of the most one answer
    // holds; the parts after the first are kept, and come at once.
    const textUpTo = (first: Done, end: number) =>
      Effect.gen(function* readOn() {
        let text = `${heading(first)}${first.text}`;
        let next = first.next_offset;
        while (next !== null && Buffer.byteLength(text) < end + 4) {
          const part = yield* readLive.handler({
            ...asked,
            fresh: false,
            offset: next,
          });
          if (part.status === "working") {
            return Option.none<{ text: string; more: boolean }>();
          }
          text += part.text;
          next = part.next_offset;
        }
        return Option.some({ more: next !== null, text });
      });
    const answered = (answer: Done) =>
      offset === null
        ? Effect.succeed<Read | StillReading>(
            envelopeOf(answer, input.max_bytes)
          )
        : textUpTo(answer, offset + input.max_bytes).pipe(
            Effect.map((whole): Read | StillReading =>
              Option.isNone(whole)
                ? lateStart
                : windowEnvelope(
                    envelopeFields(answer),
                    byteWindow(
                      whole.value.text,
                      offset,
                      input.max_bytes,
                      whole.value.more
                    )
                  )
            )
          );
    return yield* readLive.handler(asked).pipe(
      Effect.flatMap((answer) => {
        if (answer.status === "working") {
          // A later window of a read web was given is never a new read's: that is another text.
          return Effect.succeed<Read | StillReading | Unread>(
            later ? unread("it is being read again") : stillReading(answer)
          );
        }
        if (
          later &&
          given !== undefined &&
          "readAt" in given &&
          answer.read_at !== given.readAt
        ) {
          return Effect.succeed<Read | StillReading | Unread>(
            unread("it was read again since")
          );
        }
        return answered(answer).pipe(
          Effect.tap((envelope) =>
            Effect.sync(() => {
              if (envelope.ok) {
                remember(input.url, { readAt: answer.read_at });
              }
            })
          )
        );
      }),
      // Looking the read up and joining its session talk to other workers before the wait: the
      // whole call still answers within the caller's time.
      Effect.timeoutOption(
        Duration.millis(Math.max(500, input.timeout_ms - DEADLINE_MARGIN_MS))
      ),
      Effect.map((waited): Read | StillReading | Unread => {
        if (Option.isNone(waited)) {
          log.set({ door: { outcome: "working", stage: "late start" } });
          return lateStart;
        }
        const envelope = waited.value;
        if (!envelope.ok) {
          log.set({ door: { outcome: envelope.error } });
          return envelope;
        }
        log.set({
          door: {
            bytes: Buffer.byteLength(envelope.body),
            outcome: "read",
            truncated: envelope.bytes_truncated,
          },
        });
        return envelope;
      }),
      Effect.catchTag("ReadFailed", (failed: ReadFailed) =>
        Effect.sync((): Read | Unread | Failed => {
          // A later window of a read web was given: the failure is said, not passed, since web's
          // plain fetch would answer with a window of another text.
          if (later) {
            log.set({ door: { outcome: "unread", reason: failed.reason } });
            return unread(failed.reason);
          }
          // A video or audio the media worker cannot read here is answered with what it is and
          // what reads it, not left to a plain fetch of its player page: when the step that
          // failed is the media worker's, whatever the link looked like.
          const media =
            failed.steps
              .findLast((each) => !each.ok)
              ?.step.startsWith("media::") === true;
          if (failed.reason === "unavailable" && media) {
            const note = mediaUnread(input.url, failed.message);
            remember(input.url, { note });
            log.set({
              door: { outcome: "media unread", reason: failed.reason },
            });
            return windowEnvelope(
              ownFields,
              byteWindow(note, 0, input.max_bytes, false)
            );
          }
          // What the reader cannot read is said, and web answers with its plain fetch and this
          // beside it, as it would without a reader. Its later windows are web's too, unless this
          // was a fresh read again: then another caller may still page the read it was given,
          // whose later windows must not turn into web's windows of another text.
          if (input.fresh !== true) {
            served.delete(input.url);
          }
          log.set({ door: { outcome: "failed", reason: failed.reason } });
          return {
            error: failed.reason === "timeout" ? "timed_out" : failed.reason,
            message: failed.message,
            ok: false,
          };
        })
      )
    );
  })
);
