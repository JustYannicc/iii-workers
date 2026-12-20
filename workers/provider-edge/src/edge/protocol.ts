// The messages of one read-aloud turn: two text frames out (the audio configuration, then the
// SSML), then text frames (`turn.start`, `response`, `audio.metadata`, `turn.end`) and binary
// audio frames back. Pure, so the stand-in service in the tests speaks the same format.
import { randomUUID } from "node:crypto";

import { Option, Schema } from "effect";

/** What the free service answers with: two MP3 qualities and Opus in WebM. Nothing else. */
export const OUTPUT_FORMATS = {
  mp3: "audio-24khz-48kbitrate-mono-mp3",
  mp3High: "audio-24khz-96kbitrate-mono-mp3",
  webmOpus: "webm-24khz-16bit-mono-opus",
} as const;

export type OutputFormat = (typeof OUTPUT_FORMATS)[keyof typeof OUTPUT_FORMATS];

/** The most bytes of escaped text one turn takes, as edge-tts sends it. */
export const TURN_TEXT_BYTES = 4096;

export const connectionId = () => randomUUID().replaceAll("-", "");

const two = (value: number) => String(value).padStart(2, "0");

/** A JavaScript `Date.toString()` in UTC, which is what Edge sends. */
const timestamp = (now: Date) => {
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${days[now.getUTCDay()]} ${months[now.getUTCMonth()]} ${two(now.getUTCDate())} ${now.getUTCFullYear()} ${two(now.getUTCHours())}:${two(now.getUTCMinutes())}:${two(now.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`;
};

export const configMessage = (format: OutputFormat, now: Date) =>
  `X-Timestamp:${timestamp(now)}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
  `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"true"},"outputFormat":"${format}"}}}}\r\n`;

const VOICE_ID =
  /^(?<language>[a-z]{2,})-(?<region>[A-Z]{2,})-(?<rest>.+Neural)$/u;

/** `en-US-AndrewNeural` as Edge itself names it in SSML. */
export const longVoiceName = (voice: string) => {
  const groups = VOICE_ID.exec(voice)?.groups;
  const language = groups?.language;
  const region = groups?.region;
  const rest = groups?.rest;
  if (language === undefined || region === undefined || rest === undefined) {
    return voice;
  }
  const dash = rest.indexOf("-");
  return dash === -1
    ? `Microsoft Server Speech Text to Speech Voice (${language}-${region}, ${rest})`
    : `Microsoft Server Speech Text to Speech Voice (${language}-${region}-${rest.slice(0, dash)}, ${rest.slice(dash + 1)})`;
};

/** SSML's rate for a speed multiplier: 1.25 is `+25%`. */
export const rateOf = (speed: number) => {
  const percent = Math.round((speed - 1) * 100);
  return percent < 0 ? `${percent}%` : `+${percent}%`;
};

const escapeXml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("'", "&apos;")
    .replaceAll('"', "&quot;");

export const ssmlMessage = (
  voice: string,
  rate: string,
  escapedText: string,
  now: Date
) =>
  `X-RequestId:${connectionId()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${timestamp(now)}Z\r\nPath:ssml\r\n\r\n` +
  `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
  `<voice name='${escapeXml(longVoiceName(voice))}'><prosody pitch='+0Hz' rate='${rate}' volume='+0%'>${escapedText}</prosody></voice></speak>`;

// Control characters the service refuses (vertical tab, common in text taken from PDFs).
// oxlint-disable-next-line no-control-regex -- these are exactly the characters it refuses.
const REFUSED = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu;

export const unescapeXml = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");

/** Splits at whitespace and keeps it, so a turn keeps the text's own spacing. */
const WHITESPACE_KEPT = /(?<space>\s+)/u;

// On purpose by code point: the fallback for one grapheme that does not fit a turn.
const CODE_POINT = /[\s\S]/gu;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** A word's graphemes; one too long for a turn by itself (a run of combining marks) by code point. */
const unitsOf = (word: string, limit: number) =>
  [...GRAPHEMES.segment(word)].flatMap(({ segment }) =>
    Buffer.byteLength(escapeXml(segment), "utf-8") > limit
      ? (segment.match(CODE_POINT) ?? [])
      : [segment]
  );

const bytes = (text: string) => Buffer.byteLength(text, "utf-8");

/**
 * The text as turns: control characters made spaces, escaped for SSML, cut at whitespace so no
 * turn passes `limit` bytes. A word longer than a turn is cut between characters.
 */
export const turnsOf = (text: string, limit = TURN_TEXT_BYTES): string[] => {
  const turns: string[] = [];
  let current = "";
  const push = () => {
    if (current.trim() !== "") {
      turns.push(current.trim());
    }
    current = "";
  };
  for (const piece of text.replaceAll(REFUSED, " ").split(WHITESPACE_KEPT)) {
    const escaped = escapeXml(piece);
    if (bytes(current) + bytes(escaped) <= limit) {
      current += escaped;
      continue;
    }
    push();
    if (bytes(escaped) <= limit) {
      current = /^\s+$/u.test(escaped) ? "" : escaped;
      continue;
    }
    // One word longer than a turn: whole characters as a reader sees them (an emoji of several
    // code points stays whole), never half of an entity.
    for (const char of unitsOf(piece, limit)) {
      const one = escapeXml(char);
      if (bytes(current) + bytes(one) > limit) {
        push();
      }
      current += one;
    }
  }
  push();
  return turns;
};

/** A text frame's headers and body. */
export const parseText = (frame: string) => {
  const split = frame.indexOf("\r\n\r\n");
  const head = split === -1 ? frame : frame.slice(0, split);
  const body = split === -1 ? "" : frame.slice(split + 4);
  const headers = new Map<string, string>();
  for (const line of head.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      headers.set(line.slice(0, colon), line.slice(colon + 1));
    }
  }
  return { body, headers };
};

/** A binary frame: two bytes of header length, the headers, then the audio. */
export const parseBinary = (frame: Uint8Array) => {
  if (frame.length < 2) {
    return;
  }
  const length = (frame[0] ?? 0) * 256 + (frame[1] ?? 0);
  if (length + 2 > frame.length) {
    return;
  }
  const { headers } = parseText(
    Buffer.from(frame.subarray(2, 2 + length)).toString("utf-8")
  );
  return { audio: frame.subarray(2 + length), headers };
};

export interface Boundary {
  readonly text: string;
  /** Seconds from the start of the turn's audio. */
  readonly start: number;
  readonly end: number;
}

const TICKS = 10_000_000;

const Metadata = Schema.fromJsonString(
  Schema.Struct({
    Metadata: Schema.Array(
      Schema.Struct({
        Data: Schema.optionalKey(
          Schema.Struct({
            Duration: Schema.optionalKey(Schema.Finite),
            Offset: Schema.optionalKey(Schema.Finite),
            text: Schema.optionalKey(
              Schema.Struct({ Text: Schema.optionalKey(Schema.String) })
            ),
          })
        ),
        Type: Schema.String,
      })
    ),
  })
);
const decodeMetadata = Schema.decodeUnknownOption(Metadata);

/** 2^32 ticks in seconds: where Edge's 32-bit offsets would wrap, past 429 s of one turn. */
const WRAP_SECONDS = 2 ** 32 / TICKS;
/** A drop larger than this is a wrapped offset, not Edge going back a word. */
const WRAP_DROP_SECONDS = 60;

/**
 * Boundaries with any 32-bit wrap undone: each one that falls far behind the one before it is
 * moved on by 2^32 ticks. Offsets past 2^31 ticks were seen not to wrap (one turn of 367 s);
 * past 2^32 has not been seen, and edge-tts speaks of Microsoft's offsets overflowing.
 */
export const unwrapped = (boundaries: readonly Boundary[]): Boundary[] => {
  let shift = 0;
  let previous = 0;
  return boundaries.map((boundary) => {
    if (boundary.start + shift < previous - WRAP_DROP_SECONDS) {
      shift += WRAP_SECONDS;
    }
    previous = boundary.start + shift;
    return {
      ...boundary,
      end: boundary.end + shift,
      start: boundary.start + shift,
    };
  });
};

/** The word boundaries an `audio.metadata` body carries; undefined when it is not one. */
export const boundariesOf = (body: string): Boundary[] | undefined =>
  Option.getOrUndefined(
    Option.map(decodeMetadata(body), ({ Metadata: items }) =>
      items.flatMap(({ Data: data, Type: type }) => {
        const offset = data?.Offset;
        const duration = data?.Duration;
        const text = data?.text?.Text;
        if (
          type !== "WordBoundary" ||
          offset === undefined ||
          duration === undefined ||
          text === undefined
        ) {
          return [];
        }
        return [
          {
            end: (offset + duration) / TICKS,
            start: offset / TICKS,
            text: unescapeXml(text),
          },
        ];
      })
    )
  );

/** Frames the stand-in service sends: a text frame with headers, a binary frame with audio. */
export const textFrame = (
  path: string,
  body: string,
  requestId = connectionId()
) =>
  `X-RequestId:${requestId}\r\nContent-Type:application/json; charset=utf-8\r\nPath:${path}\r\n\r\n${body}`;

export const binaryFrame = (
  audio: Uint8Array,
  contentType: string | undefined,
  requestId = connectionId()
) => {
  const head = Buffer.from(
    `X-RequestId:${requestId}\r\n${contentType === undefined ? "" : `Content-Type:${contentType}\r\n`}Path:audio\r\n`,
    "utf-8"
  );
  const frame = new Uint8Array(2 + head.length + audio.length);
  frame[0] = Math.floor(head.length / 256);
  frame[1] = head.length % 256;
  frame.set(head, 2);
  frame.set(audio, 2 + head.length);
  return frame;
};
