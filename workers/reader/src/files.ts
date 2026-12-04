// A fetched link as the kind of thing its bytes are, and a PDF or office file read through
// its worker.
import path from "node:path";

import { Effect } from "effect";

import { setKind, stage, step } from "./progress.ts";
import { plainReading } from "./reading.ts";
import type { Reading } from "./reading.ts";
import { Trouble } from "./trouble.ts";
import { Upstream } from "./upstream.ts";
import type { Converted, Fetched } from "./upstream.ts";

type Sniffed = "html" | "pdf" | "document" | "media" | "text" | "unknown";

const OFFICE = new Set([
  "doc",
  "docx",
  "ppt",
  "pptx",
  "xls",
  "xlsx",
  "xlsb",
  "odt",
  "ods",
  "odp",
  "rtf",
  "epub",
]);

const extensionOf = (url: string) =>
  path.extname(new URL(url).pathname).slice(1).toLowerCase();

/** What the bytes are, from their first bytes, then their content type, then the address. */
export const sniff = (fetched: Fetched): Sniffed => {
  const type = fetched.contentType.toLowerCase();
  const head = fetched.bytes.subarray(0, 8);
  const start = head.toString("latin1");
  // Markup starts after an optional byte-order mark and blank lines, and `<!doctype` is longer
  // than the eight bytes the file signatures need.
  const opening = fetched.bytes
    .subarray(0, 512)
    .toString("latin1")
    .replace(/^(?:\u00EF\u00BB\u00BF)?\s*/u, "");
  if (start.startsWith("%PDF")) {
    return "pdf";
  }
  if (/^(?:audio|video)\//u.test(type) || /mpegurl|dash\+xml/u.test(type)) {
    return "media";
  }
  const ole = head.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
  const zip = start.startsWith("PK");
  const office =
    /officedocument|opendocument|msword|ms-excel|ms-powerpoint|epub|rtf/u.test(
      type
    ) || OFFICE.has(extensionOf(fetched.url));
  if (ole || start.startsWith("{\\rtf") || (zip && office)) {
    return "document";
  }
  if (
    /html|xhtml/u.test(type) ||
    /^<(?:!doctype html|html|head|body)\b/iu.test(opening)
  ) {
    return "html";
  }
  if (/^text\/|json|xml|yaml|javascript/u.test(type)) {
    return "text";
  }
  return type === "" && !fetched.bytes.subarray(0, 512).includes(0)
    ? "text"
    : "unknown";
};

export const megabytes = (bytes: number) =>
  `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const firstHeading = (markdown: string): string | null =>
  /^#{1,3}\s+(?<title>.{3,200})$/mu
    .exec(markdown.slice(0, 4000))
    ?.groups?.title?.trim() ?? null;

export const fileName = (url: string, fallback: string): string => {
  const raw = path.basename(new URL(url).pathname);
  // A name with a broken percent-escape is used as it is written.
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch {
    name = raw;
  }
  return name.includes(".") ? name : fallback;
};

/** The text a worker took out of a file, as a reading; a file with no text fails with `no_text`. */
const fromFile = (
  kind: "pdf" | "document",
  fetched: Fetched,
  converted: Converted
): Effect.Effect<Reading, Trouble> => {
  const what = kind === "pdf" ? "PDF" : "document";
  const text = converted.text.trim();
  const scans = converted.pagesWithoutText;
  if (text === "") {
    return Effect.fail(
      new Trouble({
        message:
          scans.length > 0
            ? `This ${what} is a scan: its ${converted.pages ?? scans.length} pages are pictures with no text in them. The reader does not recognise text in pictures.`
            : `This ${what} holds no text.`,
        reason: "no_text",
      })
    );
  }
  return Effect.succeed({
    ...plainReading(kind, fetched.url, text),
    complete: scans.length === 0,
    notes: converted.pages === null ? [] : [`${converted.pages} pages.`],
    warnings:
      scans.length > 0
        ? [
            `Pages ${scans.slice(0, 30).join(", ")} are pictures with no text in them: what they say is missing here.`,
          ]
        : [],
    site: new URL(fetched.url).hostname,
    title: firstHeading(text) ?? fileName(fetched.url, what),
  });
};

/** A fetched PDF or office file, read through its worker. */
export const readFile = (what: "pdf" | "document", fetched: Fetched) =>
  Effect.gen(function* readFetchedFile() {
    const upstream = yield* Upstream;
    if (fetched.truncated) {
      return yield* new Trouble({
        message: `The file is larger than ${megabytes(fetched.bytes.length)}, the most the reader was given of it (setting maxDownloadMb, and the web worker's max_response_bytes).`,
        reason: "too_large",
      });
    }
    yield* setKind(what);
    yield* stage(
      `taking the text out of the ${what === "pdf" ? "PDF" : "document"}`
    );
    const converted =
      what === "pdf"
        ? yield* step(
            "pdf::to-markdown",
            upstream.pdf(fetched.bytes),
            (got) =>
              `${got.text.length} characters from ${got.pages ?? "?"} pages`
          )
        : yield* step(
            "document::to-markdown",
            upstream.document(fetched.bytes, fileName(fetched.url, "document")),
            (got) => `${got.text.length} characters`
          );
    return yield* fromFile(what, fetched, converted);
  });
