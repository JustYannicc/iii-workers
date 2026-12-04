// Captions as text: which of a video's tracks to take, the two formats yt-dlp hands back, and
// the transcript as paragraphs. Nothing here runs a program.
import { isRecord, parseObject } from "./json.ts";

export interface Segment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface Line {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const tidy = (text: string) => text.replaceAll(/\s+/gu, " ").trim();

/**
 * Caption lines as segments. A line's end is cut at the next line's start: a caption's own end
 * says how long it stays on screen, which runs into the next.
 */
const toSegments = (lines: readonly Line[]): Segment[] => {
  const timed = lines
    .filter((line) => line.text !== "" && Number.isFinite(line.start))
    .toSorted((a, b) => a.start - b.start);
  return timed.map((line, at) => {
    const next = timed[at + 1]?.start;
    const end = Number.isFinite(line.end) ? line.end : (next ?? line.start);
    return {
      end: Math.max(line.start, next === undefined ? end : Math.min(end, next)),
      start: line.start,
      text: line.text,
    };
  });
};

/** YouTube's own timed format: each event is one caption, in pieces. */
export const fromJson3 = (text: string): Segment[] => {
  const parsed = parseObject(text);
  const events = Array.isArray(parsed?.events) ? parsed.events : [];
  return toSegments(
    events.flatMap((event: unknown) => {
      if (!isRecord(event) || !Array.isArray(event.segs)) {
        return [];
      }
      const start =
        typeof event.tStartMs === "number" ? event.tStartMs / 1000 : Number.NaN;
      const length =
        typeof event.dDurationMs === "number" ? event.dDurationMs / 1000 : 0;
      const said = event.segs
        .map((piece: unknown) =>
          isRecord(piece) && typeof piece.utf8 === "string" ? piece.utf8 : ""
        )
        .join("");
      return [{ end: start + length, start, text: tidy(said) }];
    })
  );
};

const seconds = (stamp: string) =>
  stamp
    .split(":")
    .reduce((sum, part) => sum * 60 + Number(part.replace(",", ".")), 0);

const unescape = (text: string) =>
  text
    .replaceAll(/<[^>]*>/gu, "")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** A WebVTT file. A line that only repeats the one before, as rolling captions do, is dropped. */
export const fromVtt = (text: string): Segment[] => {
  const lines: Line[] = [];
  for (const block of text.replaceAll("\r", "").split(/\n{2,}/u)) {
    const rows = block.split("\n");
    const at = rows.findIndex((row) => row.includes("-->"));
    const times =
      at === -1
        ? null
        : /(?<from>[\d:.,]+)\s+-->\s+(?<to>[\d:.,]+)/u.exec(rows[at] ?? "");
    if (times?.groups === undefined) {
      continue;
    }
    const said = tidy(unescape(rows.slice(at + 1).join(" ")));
    if (said !== "" && said !== lines.at(-1)?.text) {
      lines.push({
        end: seconds(times.groups.to ?? ""),
        start: seconds(times.groups.from ?? ""),
        text: said,
      });
    }
  }
  return toSegments(lines);
};

/** whisper.cpp's JSON output. */
export const fromWhisper = (
  text: string
): { readonly segments: Segment[]; readonly language: string | null } => {
  const parsed = parseObject(text);
  if (parsed === undefined) {
    return { language: null, segments: [] };
  }
  const lines = Array.isArray(parsed.transcription) ? parsed.transcription : [];
  const language =
    isRecord(parsed.result) && typeof parsed.result.language === "string"
      ? parsed.result.language
      : null;
  return {
    language,
    segments: toSegments(
      lines.flatMap((line: unknown) => {
        if (!isRecord(line) || !isRecord(line.offsets)) {
          return [];
        }
        const { from, to } = line.offsets;
        return typeof from === "number" && typeof to === "number"
          ? [
              {
                end: to / 1000,
                start: from / 1000,
                text: tidy(typeof line.text === "string" ? line.text : ""),
              },
            ]
          : [];
      })
    ),
  };
};

const NOT_CAPTIONS = new Set(["live_chat", "rechat", "comments", "danmaku"]);

export interface Tracks {
  /** Tracks someone wrote. */
  readonly written: readonly string[];
  /** Tracks the site made by itself. */
  readonly automatic: readonly string[];
  /** The language spoken, when the site says. */
  readonly spoken: string | null;
}

export const tracksOf = (details: Record<string, unknown>): Tracks => ({
  automatic: isRecord(details.automatic_captions)
    ? Object.keys(details.automatic_captions)
    : [],
  spoken:
    typeof details.language === "string" && details.language !== ""
      ? details.language
      : null,
  written: isRecord(details.subtitles)
    ? Object.keys(details.subtitles).filter((code) => !NOT_CAPTIONS.has(code))
    : [],
});

const baseOf = (code: string) => code.split("-")[0] ?? code;

export interface Track {
  readonly code: string;
  readonly origin: "written" | "automatic";
}

/**
 * The track to read. One somebody wrote before one a machine made; among the written ones the
 * language spoken, then English, then whichever is there. The automatic track is taken only in
 * the language spoken: YouTube names it "<language>-orig", and every other automatic track is a
 * machine translation of it, which YouTube also refuses to serve in bulk.
 */
export const chooseTrack = (tracks: Tracks): Track | undefined => {
  const { automatic, spoken, written } = tracks;
  const spokenBase = spoken === null ? undefined : baseOf(spoken);
  const wrote =
    written.find((code) => code === spoken) ??
    written.find((code) => baseOf(code) === spokenBase) ??
    written.find((code) => baseOf(code) === "en") ??
    written[0];
  if (wrote !== undefined) {
    return { code: wrote, origin: "written" };
  }
  const own =
    spokenBase === undefined
      ? (automatic.find((code) => code.endsWith("-orig")) ??
        (automatic.length === 1 ? automatic[0] : undefined))
      : [`${spokenBase}-orig`, spoken ?? "", spokenBase].find((code) =>
          automatic.includes(code)
        );
  return own === undefined ? undefined : { code: own, origin: "automatic" };
};

const pad = (value: number) => String(value).padStart(2, "0");

/** A time as m:ss, or h:mm:ss from an hour on. */
export const clock = (at: number): string => {
  const whole = Math.max(0, Math.floor(at));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(whole % 60)}`
    : `${minutes}:${pad(whole % 60)}`;
};

interface Paragraph {
  readonly start: number;
  readonly text: string;
}

/**
 * Segments as paragraphs: a new one after a pause, or at a sentence end once it is long enough,
 * so an hour of captions is not one block.
 */
export const paragraphs = (segments: readonly Segment[]): Paragraph[] => {
  const made: Paragraph[] = [];
  let open: { start: number; parts: string[]; length: number } | undefined;
  let lastEnd = 0;
  for (const segment of segments) {
    const pause = segment.start - lastEnd;
    const sentenceEnd = /[.!?…]["')\]]?$/u.test(open?.parts.at(-1) ?? "");
    if (
      open !== undefined &&
      (pause >= 2.5 || (open.length > 500 && sentenceEnd) || open.length > 1000)
    ) {
      made.push({ start: open.start, text: open.parts.join(" ") });
      open = undefined;
    }
    open ??= { length: 0, parts: [], start: segment.start };
    open.parts.push(segment.text);
    open.length += segment.text.length + 1;
    lastEnd = segment.end;
  }
  if (open !== undefined) {
    made.push({ start: open.start, text: open.parts.join(" ") });
  }
  return made;
};

/** The transcript as plain text and with the time at the start of each paragraph. */
export const transcript = (
  segments: readonly Segment[]
): { readonly text: string; readonly timedText: string } => {
  const parts = paragraphs(segments);
  return {
    text: parts.map((part) => part.text).join("\n\n"),
    timedText: parts
      .map((part) => `[${clock(part.start)}] ${part.text}`)
      .join("\n\n"),
  };
};
